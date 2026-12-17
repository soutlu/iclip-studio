from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import Final

import procrastinate
import structlog

from iclip.common.errors import ValidationFailed
from iclip.domains.publishing.buffer import (
    BufferClient,
    BufferNoAnswer,
    BufferPost,
    BufferPostMissing,
    BufferRejected,
    BufferUnavailable,
    snapshot_metrics,
)
from iclip.domains.publishing.models import (
    FAILED_DOWNLOAD,
    FAILED_INTERRUPTED,
    FAILED_NO_VIDEO,
    FAILED_POST_MISSING,
    FAILED_SCHEDULE_DELETED,
    FAILED_UNKNOWN,
    FAILED_UNREACHABLE,
    FAILED_UPLOAD,
    METRICS_REFRESH_DAYS,
    SENDING_TIMEOUT,
    STATUS_FAILED,
    STATUS_PUBLISHED,
    STATUS_PUBLISHING,
    STATUS_SCHEDULED,
    STRANDED_AFTER,
    Publication,
    failed_post_error,
    failed_rejected,
)
from iclip.domains.publishing.repository import PublicationRepository
from iclip.domains.publishing.service import DeliveryTaskOf, PublicationService
from iclip.domains.publishing.videos import DeliveryVideoFiles, VideoUnreadable
from iclip.domains.tasks.public import TIKTOK_MAX_VIDEO_BYTES

_logger = structlog.stdlib.get_logger(__name__)

QUEUE: Final = "publishing"

# procrastinate 错过超过 10 分钟的周期任务不补，所以每小时都跑；没有新数据的帖子不写，多跑几次结果一样。
REFRESH_CRON: Final = "0 * * * *"

TRACK_CRON: Final = "* * * * *"

_POST_SENT: Final = "sent"
_POST_ERROR: Final = "error"
_POST_SCHEDULED: Final = "scheduled"

_STOP_MARGIN_SECONDS: Final = 5


@dataclass(frozen=True, slots=True)
class PublishingQueueSettings:
    # 一次上传可能要好几分钟，多留几个并发，免得每分钟的跟踪排在上传后面
    concurrency: int = 4

    shutdown_grace_seconds: int = 15
    heartbeat_interval_seconds: int = 10
    stalled_worker_timeout_seconds: int = 30


def _whole_second(moment: datetime | None) -> datetime | None:
    return None if moment is None else moment.astimezone(UTC).replace(microsecond=0)


class PublishingQueue:
    """经 Buffer 发布与跟踪。

    发布任务把交付视频传给 Buffer 再建帖；每分钟跟踪发布中与已到点的排期，收尾为已发布或失败；每小时读取已发布
    帖子的数据存为每日快照，并核对未到点的排期。任务都不自动重试；建帖请求可能已经发出的记录绝不再建帖，结果
    不明时标为失败，由人确认后重新发布。所有写回都带条件，记录已被别人改过就不写。
    """

    def __init__(
        self,
        repo: PublicationRepository,
        service: PublicationService,
        *,
        buffer: BufferClient,
        organization_id: str,
        delivery_task_of: DeliveryTaskOf,
        videos: DeliveryVideoFiles | None,
        connector: procrastinate.BaseConnector,
        settings: PublishingQueueSettings | None = None,
    ) -> None:
        self._repo = repo
        self._service = service
        self._buffer = buffer
        self._organization_id = organization_id
        self._delivery_task_of = delivery_task_of
        self._videos = videos
        self._settings = settings or PublishingQueueSettings()
        self._app = procrastinate.App(connector=connector)
        self._worker: asyncio.Task[None] | None = None

        self._publish = self._app.task(name="publishing.publish", queue=QUEUE)(self.run_publish)
        track = self._app.task(name="publishing.track", queue=QUEUE, pass_context=True)(
            self._track_periodic
        )
        self._app.periodic(cron=TRACK_CRON, periodic_id="publishing-track")(track)
        refresh = self._app.task(name="publishing.refresh_metrics", queue=QUEUE, pass_context=True)(
            self._refresh_periodic
        )
        self._app.periodic(cron=REFRESH_CRON, periodic_id="publishing-metrics")(refresh)

    @property
    def app(self) -> procrastinate.App:
        return self._app

    async def enqueue_publish(self, publication_id: uuid.UUID) -> None:
        await self._publish.defer_async(publication_id=str(publication_id))

    async def run_publish(self, publication_id: str) -> None:
        """发一条：下载视频、上传给 Buffer、记下建帖时刻、建帖、写回帖子 id。

        只处理发布中、还没有帖子 id 也没有建帖时刻的记录；中途进程中断的由每分钟的跟踪收尾。
        """

        seen = await self._repo.get(uuid.UUID(publication_id))
        if (
            seen is None
            or seen.status != STATUS_PUBLISHING
            or seen.channel_id is None
            or seen.provider_post_id is not None
            or seen.post_requested_at is not None
        ):
            _logger.info("发布记录不在待发状态，不再发布", publication_id=publication_id)
            return
        channel_id = seen.channel_id
        task = await self._delivery_task_of(seen.delivery_id)
        delivery = (
            None
            if task is None
            else next((item for item in task.deliveries if item.id == seen.delivery_id), None)
        )
        video = None if delivery is None else delivery.video
        if video is None:
            await self._fail(seen, FAILED_NO_VIDEO, cause="missing_video")
            return
        if self._videos is None:
            await self._fail(seen, FAILED_DOWNLOAD, cause="object_store_unconfigured")
            return
        try:
            async with self._videos.fetched(video.url, max_bytes=TIKTOK_MAX_VIDEO_BYTES) as path:
                asset_id = await self._buffer.upload_video(
                    path, file_name=video.file_name, organization_id=self._organization_id
                )
        except VideoUnreadable:
            await self._fail(seen, FAILED_DOWNLOAD, cause="download")
            return
        except BufferUnavailable as exc:
            await self._fail(
                seen, FAILED_UPLOAD, cause="upload", error=exc.error, status=exc.status
            )
            return

        # 先记下建帖时刻再发建帖请求：之后无论怎样中断，都知道请求可能已经发出，不会再建一次
        now = datetime.now(UTC)
        requested = replace(seen, post_requested_at=now, updated_at=now)
        if not await self._repo.swap(seen, requested):
            _logger.info("发布记录在建帖之前已有变化，不再建帖", publication_id=publication_id)
            return
        try:
            created = await self._buffer.create_post(
                channel_id=channel_id,
                text=requested.caption,
                asset_id=asset_id,
                ai_generated=requested.ai_generated,
                due_at=requested.scheduled_at,
            )
        except BufferUnavailable as exc:
            await self._fail(
                requested, FAILED_UNREACHABLE, cause="create", error=exc.error, status=exc.status
            )
            return
        except BufferNoAnswer as exc:
            await self._fail(
                requested, FAILED_UNKNOWN, cause="create", error=exc.error, status=exc.status
            )
            return
        except BufferRejected as exc:
            await self._fail(
                requested,
                failed_rejected(exc.reason),
                cause="create",
                error=exc.error,
                status=exc.status,
            )
            return

        scheduled = requested.scheduled_at is not None
        posted = replace(
            requested,
            status=STATUS_SCHEDULED if scheduled else STATUS_PUBLISHING,
            provider_post_id=created.id,
            # 以 Buffer 答复的排期时间为准
            scheduled_at=(_whole_second(created.due_at) or requested.scheduled_at)
            if scheduled
            else None,
            updated_at=datetime.now(UTC),
        )
        if not await self._repo.swap(requested, posted):
            _logger.error(
                "帖子已建好，但发布记录已被改过，帖子 id 没有写回",
                publication_id=publication_id,
                post_id=created.id,
            )
            return
        _logger.info(
            "帖子已建好", publication_id=publication_id, post_id=created.id, scheduled=scheduled
        )

    async def track(self) -> None:
        """跟踪一轮：发布中与已到点的排期向 Buffer 查结果；没有帖子 id 又久未更新的发布中记录按中断收尾。

        Buffer 不通只记 warning，下一轮再查。
        """

        now = datetime.now(UTC)
        for seen in await self._repo.list_unsettled(now):
            if seen.provider_post_id is None:
                if seen.updated_at <= now - STRANDED_AFTER:
                    if seen.post_requested_at is not None:
                        await self._fail(seen, FAILED_UNKNOWN, cause="stranded_after_request")
                    else:
                        await self._fail(seen, FAILED_INTERRUPTED, cause="stranded_before_request")
                continue
            await self._check(seen, seen.provider_post_id, now)

    async def review_scheduled(self) -> None:
        """核对未到点的排期：帖子在 Buffer 被删、时间被改或已经发出时跟着改记录。"""

        now = datetime.now(UTC)
        for seen in await self._repo.list_scheduled_after(now):
            if seen.provider_post_id is not None:
                await self._check(seen, seen.provider_post_id, now)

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
            except (BufferUnavailable, BufferPostMissing) as exc:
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

    async def _check(self, seen: Publication, post_id: str, now: datetime) -> None:
        try:
            post = await self._buffer.post(post_id)
        except BufferPostMissing:
            scheduled = seen.status == STATUS_SCHEDULED
            await self._fail(
                seen,
                FAILED_SCHEDULE_DELETED if scheduled else FAILED_POST_MISSING,
                cause="post_missing",
            )
            return
        except BufferUnavailable as exc:
            _logger.warning(
                "查询帖子状态失败，下一轮再查",
                publication_id=str(seen.id),
                error=exc.error,
                status=exc.status,
            )
            return
        await self._settle(seen, post, now)

    async def _settle(self, seen: Publication, post: BufferPost, now: datetime) -> None:
        if post.status == _POST_SENT:
            await self._write(
                seen,
                replace(
                    seen,
                    status=STATUS_PUBLISHED,
                    published_at=post.sent_at or now,
                    external_url=post.external_link,
                    error=None,
                    updated_at=now,
                ),
            )
            return
        if post.status == _POST_ERROR:
            await self._fail(seen, failed_post_error(post.error), cause="post_error")
            return
        if seen.status == STATUS_SCHEDULED:
            due = _whole_second(post.due_at)
            if post.status == _POST_SCHEDULED and due is not None and due != seen.scheduled_at:
                await self._write(seen, replace(seen, scheduled_at=due, updated_at=now))
            return
        requested = seen.post_requested_at
        if requested is not None and requested <= now - SENDING_TIMEOUT:
            await self._fail(seen, FAILED_UNKNOWN, cause="sending_timeout", post_status=post.status)

    async def _fail(self, seen: Publication, reason: str, **context: object) -> None:
        failed = replace(seen, status=STATUS_FAILED, error=reason, updated_at=datetime.now(UTC))
        if await self._repo.swap(seen, failed):
            _logger.warning("发布失败", publication_id=str(seen.id), reason=reason, **context)
        else:
            _logger.info("发布记录已有变化，不改它", publication_id=str(seen.id))

    async def _write(self, seen: Publication, new: Publication) -> None:
        if await self._repo.swap(seen, new):
            _logger.info(
                "发布记录已按 Buffer 更新",
                publication_id=str(seen.id),
                status=new.status,
                scheduled_at=None if new.scheduled_at is None else new.scheduled_at.isoformat(),
            )
        else:
            _logger.info("发布记录已有变化，不改它", publication_id=str(seen.id))

    async def _track_periodic(self, context: procrastinate.JobContext, timestamp: int) -> None:
        await self.track()

    async def _refresh_periodic(self, context: procrastinate.JobContext, timestamp: int) -> None:
        await self.refresh_metrics()
        await self.review_scheduled()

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
            name="publishing-worker",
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
            _logger.warning("发布 worker 没在关停宽限期内收干净，不再等它")


__all__ = [
    "QUEUE",
    "REFRESH_CRON",
    "TRACK_CRON",
    "PublishingQueue",
    "PublishingQueueSettings",
]
