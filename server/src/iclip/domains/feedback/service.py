from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Protocol

import structlog

from iclip.common.errors import ValidationFailed
from iclip.domains.feedback.models import Feedback
from iclip.domains.feedback.repository import FeedbackRepository
from iclip.domains.feedback.schemas import FeedbackIn
from iclip.domains.identity.public import Principal

_logger = structlog.stdlib.get_logger(__name__)


class ConversationWritable(Protocol):
    async def __call__(self, principal: Principal, conversation_id: uuid.UUID, /) -> object:
        """对话对调用者不可见抛 ``NotFound``；看得见但不是属主或已删除抛 ``PermissionDenied``。"""
        ...


class OwnImages(Protocol):
    """按上传 id 取调用者本人上传的图片地址；不是本人的、不是图片或没有这条的不在答复里。"""

    async def __call__(
        self, principal: Principal, upload_ids: Sequence[uuid.UUID], /
    ) -> Mapping[uuid.UUID, str]: ...


class EnqueueNotify(Protocol):
    async def __call__(self, feedback_id: uuid.UUID, /) -> None: ...


class FeedbackService:
    """``enqueue`` 为 None（没有配置推送）时只入库。"""

    def __init__(
        self,
        repository: FeedbackRepository,
        *,
        conversation_writable: ConversationWritable,
        own_images: OwnImages,
        enqueue: EnqueueNotify | None,
    ) -> None:
        self._repository = repository
        self._conversation_writable = conversation_writable
        self._own_images = own_images
        self._enqueue = enqueue

    async def submit(
        self, principal: Principal, conversation_id: uuid.UUID, prompt_id: str, body: FeedbackIn
    ) -> None:
        """保存对一轮回复的反馈，同一轮再提交覆盖原来的内容；有新的问题内容时排进推送队列。

        图片须是调用者本人上传的，否则 ``ValidationFailed``。排队失败只记 error 日志：反馈已保存，只是没推送。
        """

        await self._conversation_writable(principal, conversation_id)
        images = await self._image_urls(principal, body.image_upload_ids)
        now = datetime.now(UTC)
        saved, notify = await self._repository.put(
            Feedback(
                id=uuid.uuid4(),
                conversation_id=conversation_id,
                prompt_id=prompt_id,
                turn=body.turn,
                user_id=principal.user_id,
                content=body.content(images),
                error=body.error,
                created_at=now,
                updated_at=now,
            )
        )
        if not notify or self._enqueue is None:
            return
        try:
            await self._enqueue(saved.id)
        except Exception as exc:
            _logger.error(
                "反馈推送没能排进队列，反馈已保存",
                feedback_id=str(saved.id),
                error=type(exc).__name__,
            )

    async def _image_urls(
        self, principal: Principal, upload_ids: Sequence[uuid.UUID]
    ) -> tuple[str, ...]:
        if not upload_ids:
            return ()
        found = await self._own_images(principal, upload_ids)
        if any(upload_id not in found for upload_id in upload_ids):
            raise ValidationFailed("图片须为本人上传的图片")
        return tuple(found[upload_id] for upload_id in upload_ids)


__all__ = ["ConversationWritable", "EnqueueNotify", "FeedbackService", "OwnImages"]
