from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import replace
from datetime import UTC, datetime
from typing import Final

import structlog

from iclip.common.errors import Conflict, NotFound, ValidationFailed
from iclip.domains.identity.public import Principal
from iclip.domains.publishing.buffer import BufferChannel, BufferClient, BufferPostMissing
from iclip.domains.publishing.models import (
    FAILED_QUEUE,
    MAX_CAPTION_CHARS,
    MIN_SCHEDULE_LEAD,
    PLATFORM_TIKTOK,
    STATUS_FAILED,
    STATUS_PUBLISHING,
    STATUS_SCHEDULED,
    Publication,
)
from iclip.domains.publishing.repository import PublicationRepository
from iclip.domains.publishing.service import DeliveryTaskOf
from iclip.domains.tasks.public import TIKTOK_MAX_VIDEO_BYTES

_logger = structlog.stdlib.get_logger(__name__)

_MIB: Final = 1024 * 1024

UNCONFIGURED: Final = "未配置发布到 TikTok"
ALREADY_LIVE: Final = "该版本正在发布、已排期或已发布，不能再次发布"
CANNOT_CANCEL: Final = "帖子已开始发布，不能取消"

EnqueuePublish = Callable[[uuid.UUID], Awaitable[None]]
"""把一条发布记录的发布任务排进队列。"""


class PublishingUnconfigured(Conflict):
    """没有配置 Buffer 或对象存储，不能经 Buffer 发布；读发布记录不受影响。"""

    code = "publishing_unconfigured"


def tiktok_channels(channels: tuple[BufferChannel, ...]) -> tuple[BufferChannel, ...]:
    """可以发布的频道：TikTok 且没有断开连接。"""

    return tuple(
        channel
        for channel in channels
        if channel.service == PLATFORM_TIKTOK and not channel.is_disconnected
    )


class PublishService:
    """经 Buffer 把验收通过的交付视频发布到 TikTok：列出可选账号、发起发布、取消排期。

    Buffer 不通时原样抛 ``BufferFailure`` 的子类，由接口层答 502。
    """

    def __init__(
        self,
        repo: PublicationRepository,
        *,
        buffer: BufferClient,
        organization_id: str,
        delivery_task_of: DeliveryTaskOf,
        enqueue: EnqueuePublish,
    ) -> None:
        self._repo = repo
        self._buffer = buffer
        self._organization_id = organization_id
        self._delivery_task_of = delivery_task_of
        self._enqueue = enqueue

    async def channels(self) -> tuple[BufferChannel, ...]:
        return tiktok_channels(await self._buffer.channels(self._organization_id))

    async def publish(
        self,
        principal: Principal,
        *,
        delivery_id: uuid.UUID,
        channel_id: str,
        caption: str,
        ai_generated: bool,
        scheduled_at: datetime | None,
    ) -> Publication:
        """把一版交付发到 ``channel_id`` 这个 TikTok 账号，记为发布中并排进发布队列，返回发布记录。

        ``scheduled_at`` 为空立即发布，否则交给 Buffer 到点发布（取到秒）。文案超过 ``MAX_CAPTION_CHARS`` 个字、
        定时时间不带时区或早于当前加 ``MIN_SCHEDULE_LEAD``、账号不在可选列表里时 ``ValidationFailed``；这一版
        不存在 ``NotFound``；需求单投放平台不是 TikTok、没有视频、没验收通过、视频超过 TikTok 上限，或这一版已在
        发布中、已排期、已发布时 ``Conflict``。这一版发布失败过时复用那条记录，换上这次的内容。
        """

        now = datetime.now(UTC)
        if len(caption) > MAX_CAPTION_CHARS:
            raise ValidationFailed(f"文案最长 {MAX_CAPTION_CHARS} 个字")
        due = _due(scheduled_at, now)
        task = await self._delivery_task_of(delivery_id)
        delivery = (
            None
            if task is None
            else next((item for item in task.deliveries if item.id == delivery_id), None)
        )
        if task is None or delivery is None:
            raise NotFound("交付版本不存在")
        if not task.targets_tiktok:
            raise Conflict("只有投放平台为 TikTok 的需求单可以发布到 TikTok")
        if delivery.video is None:
            raise Conflict("该版本没有视频，不能发布")
        if delivery.outcome != "accepted":
            raise Conflict("只有验收通过的版本可以发布")
        if delivery.video.size_bytes > TIKTOK_MAX_VIDEO_BYTES:
            raise Conflict(f"视频超过 {TIKTOK_MAX_VIDEO_BYTES // _MIB} MB，不能发布到 TikTok")
        existing = await self._repo.get_by_delivery(delivery_id)
        if existing is not None and existing.status != STATUS_FAILED:
            raise Conflict(ALREADY_LIVE)
        channel = next((item for item in await self.channels() if item.id == channel_id), None)
        if channel is None:
            raise ValidationFailed("所选 TikTok 账号不可用，请重新选择")

        publication = Publication(
            id=uuid.uuid4() if existing is None else existing.id,
            delivery_id=delivery_id,
            task_id=task.id,
            platform=PLATFORM_TIKTOK,
            account=channel.shown_name,
            caption=caption,
            ai_generated=ai_generated,
            status=STATUS_PUBLISHING,
            channel_id=channel.id,
            provider_post_id=None,
            external_url=None,
            published_at=None,
            scheduled_at=due,
            post_requested_at=None,
            error=None,
            created_by=principal.user_id,
            created_at=now if existing is None else existing.created_at,
            updated_at=now,
        )
        # 重新发布只在记录仍是失败时写得进去，连点两次也只有一次写成，只会排一个发布任务
        written = (
            await self._repo.insert(publication)
            if existing is None
            else await self._repo.swap(existing, publication)
        )
        if not written:
            raise Conflict(ALREADY_LIVE)
        try:
            await self._enqueue(publication.id)
        except Exception:
            await self._repo.swap(
                publication,
                replace(
                    publication,
                    status=STATUS_FAILED,
                    error=FAILED_QUEUE,
                    updated_at=datetime.now(UTC),
                ),
            )
            _logger.exception("发布任务没能排进队列", publication_id=str(publication.id))
            raise
        _logger.info(
            "已发起发布",
            publication_id=str(publication.id),
            delivery_id=str(delivery_id),
            scheduled=due is not None,
        )
        return publication

    async def cancel(self, principal: Principal, publication_id: uuid.UUID) -> None:
        """取消一条已排期的发布：在 Buffer 删掉帖子，再删掉发布记录，这一版回到没发布过的状态。

        记录不存在 ``NotFound``；不是已排期，或帖子在 Buffer 已开始发送或已发出时 ``Conflict``，此时不删帖。
        帖子在 Buffer 已不存在时直接删记录。
        """

        publication = await self._repo.get(publication_id)
        if publication is None:
            raise NotFound("发布记录不存在")
        post_id = publication.provider_post_id
        if publication.status != STATUS_SCHEDULED or post_id is None:
            raise Conflict("只有已排期的发布可以取消")
        try:
            post = await self._buffer.post(post_id)
        except BufferPostMissing:
            post = None
        if post is not None:
            if post.status != STATUS_SCHEDULED:
                raise Conflict(CANNOT_CANCEL)
            with suppress(BufferPostMissing):
                await self._buffer.delete_post(post_id)
        if not await self._repo.delete_scheduled(publication_id):
            raise Conflict("发布状态已变化，请刷新后重试")
        _logger.info(
            "已取消排期",
            publication_id=str(publication_id),
            by=str(principal.user_id),
            post_found=post is not None,
        )


def _due(scheduled_at: datetime | None, now: datetime) -> datetime | None:
    if scheduled_at is None:
        return None
    if scheduled_at.tzinfo is None:
        raise ValidationFailed("定时发布时间须带时区")
    due = scheduled_at.astimezone(UTC).replace(microsecond=0)
    if due < now + MIN_SCHEDULE_LEAD:
        minutes = int(MIN_SCHEDULE_LEAD.total_seconds() // 60)
        raise ValidationFailed(f"定时发布时间须晚于当前至少 {minutes} 分钟")
    return due


__all__ = [
    "ALREADY_LIVE",
    "CANNOT_CANCEL",
    "UNCONFIGURED",
    "EnqueuePublish",
    "PublishService",
    "PublishingUnconfigured",
    "tiktok_channels",
]
