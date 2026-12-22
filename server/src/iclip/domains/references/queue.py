from __future__ import annotations

import uuid
from typing import Final

import procrastinate
import structlog

from iclip.domains.identity.public import ModelGroupOf
from iclip.domains.references.models import BREAKDOWN_TIMEOUT_SECONDS, BreakdownFailed
from iclip.domains.references.repository import ReferenceStore, VideoBreakdowns
from iclip.domains.tagging.public import KIND_REFERENCE, EntryKey, TaggingService
from iclip.platform.queue_workers import QueueWorkers

_logger = structlog.stdlib.get_logger(__name__)

QUEUE: Final = "references"


class ReferenceQueue:
    def __init__(
        self,
        store: ReferenceStore,
        *,
        breakdowns: VideoBreakdowns,
        tagging: TaggingService,
        model_group_of: ModelGroupOf,
        connector: procrastinate.BaseConnector,
        concurrency: int = 2,
    ) -> None:
        self._store = store
        self._breakdowns = breakdowns
        self._tagging = tagging
        self._model_group_of = model_group_of
        self._app = procrastinate.App(connector=connector)
        self._workers = QueueWorkers(self._app, {QUEUE: concurrency})

        self._run = self._app.task(name="references.run_breakdown", queue=QUEUE)(self.run_breakdown)
        heal = self._app.task(name="references.time_out_stalled", queue=QUEUE, pass_context=True)(
            self._heal_periodic
        )
        self._app.periodic(cron="* * * * *", periodic_id="references-time-out")(heal)

    @property
    def app(self) -> procrastinate.App:
        return self._app

    async def enqueue_breakdown(self, reference_id: uuid.UUID) -> None:
        await self._run.defer_async(reference_id=str(reference_id))

    async def run_breakdown(self, reference_id: str) -> None:
        claim = await self._store.claim(uuid.UUID(reference_id))
        if claim is None:
            _logger.info("参考视频不在排队中，不再拆", reference_id=reference_id)
            return
        # 按排上这次拆解的人定组；没记下是谁时就是默认组，不退回属主。
        model_group = (
            None if claim.requested_by is None else await self._model_group_of(claim.requested_by)
        )
        try:
            document = await self._breakdowns.breakdown(claim.video_url, model_group=model_group)
        except BreakdownFailed as exc:
            written = await self._store.fail(claim, error_code=exc.code)
            _logger.warning(
                "参考视频拆解失败",
                reference_id=claim.id,
                code=exc.code,
                error=str(exc),
                written=written,
            )
            return
        if not await self._store.finish(claim, document=document):
            _logger.info("参考视频在写回之前已被收尾，这次的结果不写", reference_id=claim.id)
            return
        await self._tagging.enqueue(
            EntryKey(kind=KIND_REFERENCE, subject_id=claim.id), created_by=claim.owner_user_id
        )

    async def time_out_stalled(self) -> int:
        count = await self._store.time_out_stalled(older_than_seconds=BREAKDOWN_TIMEOUT_SECONDS)
        if count:
            _logger.warning("参考视频拆解超时，已按超时收尾", count=count)
        return count

    async def _heal_periodic(self, context: procrastinate.JobContext, timestamp: int) -> None:
        await self.time_out_stalled()

    def start(self) -> None:
        self._workers.start()

    async def stop(self) -> None:
        await self._workers.stop()


__all__ = ["QUEUE", "ReferenceQueue"]
