from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Final

import procrastinate
import structlog

from iclip.common.errors import ValidationFailed
from iclip.domains.publishing.buffer import BufferClient, BufferUnavailable, snapshot_metrics
from iclip.domains.publishing.models import METRICS_REFRESH_DAYS, Publication
from iclip.domains.publishing.repository import PublicationRepository
from iclip.domains.publishing.service import PublicationService

_logger = structlog.stdlib.get_logger(__name__)

QUEUE: Final = "publishing"

# procrastinate 错过超过 10 分钟的周期任务不补，所以每小时都跑；没有新数据的帖子不写，多跑几次结果一样。
REFRESH_CRON: Final = "0 * * * *"

_STOP_MARGIN_SECONDS: Final = 5


@dataclass(frozen=True, slots=True)
class MetricsQueueSettings:
    concurrency: int = 1

    shutdown_grace_seconds: int = 15
    heartbeat_interval_seconds: int = 10
    stalled_worker_timeout_seconds: int = 30


class MetricsQueue:
    """定时从 Buffer 读取近期已发布帖子的数据，存为每日快照；不改发布记录，不调用 Buffer 的写接口。"""

    def __init__(
        self,
        repo: PublicationRepository,
        service: PublicationService,
        *,
        buffer: BufferClient,
        connector: procrastinate.BaseConnector,
        settings: MetricsQueueSettings | None = None,
    ) -> None:
        self._repo = repo
        self._service = service
        self._buffer = buffer
        self._settings = settings or MetricsQueueSettings()
        self._app = procrastinate.App(connector=connector)
        self._worker: asyncio.Task[None] | None = None

        refresh = self._app.task(name="publishing.refresh_metrics", queue=QUEUE, pass_context=True)(
            self._refresh_periodic
        )
        self._app.periodic(cron=REFRESH_CRON, periodic_id="publishing-metrics")(refresh)

    @property
    def app(self) -> procrastinate.App:
        return self._app

    async def refresh_metrics(self) -> int:
        """跑一轮：逐条读取发布不满 ``METRICS_REFRESH_DAYS`` 天的帖子，有新数据就记快照，返回记下的条数。

        一条失败只记一条 warning，接着处理其余的；下一轮自然重试。
        """

        since = datetime.now(UTC) - timedelta(days=METRICS_REFRESH_DAYS)
        publications = await self._repo.list_published_since(since)
        snapshots = await self._repo.snapshots([publication.id for publication in publications])
        written = 0
        for publication in publications:
            found = snapshots.get(publication.id, ())
            try:
                if await self._refresh_one(publication, found[-1].captured_at if found else None):
                    written += 1
            except BufferUnavailable as exc:
                _logger.warning(
                    "读取帖子数据失败",
                    publication_id=str(publication.id),
                    error=exc.error,
                    status=exc.status,
                )
            except ValidationFailed as exc:
                _logger.warning(
                    "帖子数据不合要求，未记快照", publication_id=str(publication.id), error=str(exc)
                )
        return written

    async def _refresh_one(self, publication: Publication, latest: datetime | None) -> bool:
        post_id = publication.provider_post_id
        assert post_id is not None
        post = await self._buffer.post(post_id)
        updated = post.metrics_updated_at
        # Buffer 发出后约一天才第一次刷新数据，此前 metricsUpdatedAt 停在发出时刻、各项全是 0；
        # 两个时刻缺一个也不记。
        if updated is None or post.sent_at is None or updated <= post.sent_at:
            return False
        if latest is not None and updated <= latest:
            return False
        await self._service.record_snapshot(publication.id, snapshot_metrics(post.metrics), updated)
        return True

    async def _refresh_periodic(self, context: procrastinate.JobContext, timestamp: int) -> None:
        await self.refresh_metrics()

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
            name="publishing-metrics-worker",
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
            _logger.warning("帖子数据 worker 没在关停宽限期内收干净，不再等它")


__all__ = ["QUEUE", "REFRESH_CRON", "MetricsQueue", "MetricsQueueSettings"]
