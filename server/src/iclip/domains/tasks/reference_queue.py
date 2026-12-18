from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Final

import procrastinate
import structlog

from iclip.domains.tasks.models import (
    MAX_REFERENCE_VIDEO_BYTES,
    REFERENCE_FAILURES,
    ReferenceTransferFailed,
)
from iclip.domains.tasks.reference_videos import ReferenceVideoSource, ReferenceVideoStore
from iclip.domains.tasks.repository import ReferenceClaim, TaskReferenceRepository

_logger = structlog.stdlib.get_logger(__name__)

QUEUE: Final = "task_references"

TIME_OUT_CRON: Final = "* * * * *"

_STOP_MARGIN_SECONDS: Final = 5


@dataclass(frozen=True, slots=True)
class TaskReferenceQueueSettings:
    # 存储接口只收整块字节，一个视频最多 100 MB 要整个读进内存，所以一次只转存一条
    concurrency: int = 1

    shutdown_grace_seconds: int = 15
    heartbeat_interval_seconds: int = 10
    stalled_worker_timeout_seconds: int = 30


class TaskReferenceQueue:
    """需求单参考视频的后台转存：取视频、存进对象存储、把参考项写成 ``ready``。

    外部服务按次计费，任务从不自动重试：领取时先记下「已请求」时刻再调外部服务；失败就标 ``failed``，中途进程
    中断的由每分钟的巡检按超时标 ``failed``，只有用户点重试才会再调一次。写回都带条件，参考项已删除或已有变化
    时丢弃结果。
    """

    def __init__(
        self,
        repo: TaskReferenceRepository,
        *,
        source: ReferenceVideoSource,
        store: ReferenceVideoStore,
        connector: procrastinate.BaseConnector,
        settings: TaskReferenceQueueSettings | None = None,
    ) -> None:
        self._repo = repo
        self._source = source
        self._store = store
        self._settings = settings or TaskReferenceQueueSettings()
        self._app = procrastinate.App(connector=connector)
        self._worker: asyncio.Task[None] | None = None

        self._transfer = self._app.task(name="task_references.transfer", queue=QUEUE)(
            self.run_transfer
        )
        time_out = self._app.task(name="task_references.time_out", queue=QUEUE, pass_context=True)(
            self._time_out_periodic
        )
        self._app.periodic(cron=TIME_OUT_CRON, periodic_id="task-references-time-out")(time_out)

    @property
    def app(self) -> procrastinate.App:
        return self._app

    async def enqueue(self, reference_id: uuid.UUID) -> None:
        await self._transfer.defer_async(reference_id=str(reference_id))

    async def run_transfer(self, reference_id: str) -> None:
        """转存一条：领取（记下「已请求」时刻）、取视频、存进对象存储、写成 ``ready``。

        不在待转存状态或已经发出过请求的参考项不处理。失败落到参考项上；意外异常同样落到参考项上后原样抛出。
        """

        claim = await self._repo.claim_reference(uuid.UUID(reference_id), now=datetime.now(UTC))
        if claim is None:
            _logger.info("参考项不在待转存状态，不再转存", reference_id=reference_id)
            return
        try:
            async with self._source.fetched(
                claim.source_url, max_bytes=MAX_REFERENCE_VIDEO_BYTES
            ) as video:
                url = await self._store.put(claim.id, video.path)
        except ReferenceTransferFailed as exc:
            await self._fail(claim, REFERENCE_FAILURES[exc.kind], kind=exc.kind)
            return
        except Exception:
            _logger.exception("参考视频转存出现意外错误", reference_id=reference_id)
            await self._fail(claim, REFERENCE_FAILURES["download"], kind="unexpected")
            raise
        written = await self._repo.finish_reference(
            claim,
            url=url,
            size_bytes=video.size_bytes,
            duration_ms=video.duration_ms,
            now=datetime.now(UTC),
        )
        if written:
            _logger.info("参考视频已转存", reference_id=reference_id, size_bytes=video.size_bytes)
        else:
            _logger.info("参考项已删除或已有变化，丢弃这次转存的结果", reference_id=reference_id)

    async def time_out_stalled(self) -> int:
        timed_out = await self._repo.time_out_references(now=datetime.now(UTC))
        if timed_out:
            _logger.warning(
                "参考视频转存中断，已按超时标为失败",
                reference_ids=[str(reference_id) for reference_id in timed_out],
            )
        return len(timed_out)

    async def _fail(self, claim: ReferenceClaim, error: str, *, kind: str) -> None:
        written = await self._repo.fail_reference(
            claim.id, requested_at=claim.requested_at, error=error, now=datetime.now(UTC)
        )
        _logger.warning("参考视频转存失败", reference_id=str(claim.id), kind=kind, written=written)

    async def _time_out_periodic(self, context: procrastinate.JobContext, timestamp: int) -> None:
        await self.time_out_stalled()

    def start(self) -> None:
        if self._worker is not None:
            return
        settings = self._settings
        self._worker = asyncio.create_task(
            self._app.run_worker_async(
                queues=[QUEUE],
                name=QUEUE,
                concurrency=settings.concurrency,
                shutdown_graceful_timeout=settings.shutdown_grace_seconds,
                update_heartbeat_interval=settings.heartbeat_interval_seconds,
                stalled_worker_timeout=settings.stalled_worker_timeout_seconds,
                install_signal_handlers=False,
                delete_jobs="successful",
            ),
            name="task-references-worker",
        )

    async def stop(self) -> None:
        if self._worker is None:
            return
        worker, self._worker = self._worker, None
        worker.cancel()
        _, pending = await asyncio.wait(
            {worker}, timeout=self._settings.shutdown_grace_seconds + _STOP_MARGIN_SECONDS
        )
        if pending:
            _logger.warning("参考视频转存 worker 没在关停宽限期内收干净，不再等它")


__all__ = ["QUEUE", "TaskReferenceQueue", "TaskReferenceQueueSettings"]
