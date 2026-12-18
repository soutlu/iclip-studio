from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Protocol

import structlog

from iclip.domains.feedback.models import Feedback
from iclip.domains.feedback.repository import FeedbackRepository
from iclip.domains.feedback.schemas import FeedbackIn
from iclip.domains.identity.public import Principal

_logger = structlog.stdlib.get_logger(__name__)


class ConversationWritable(Protocol):
    async def __call__(self, principal: Principal, conversation_id: uuid.UUID, /) -> object:
        """对话对调用者不可见抛 ``NotFound``；看得见但不是属主或已删除抛 ``PermissionDenied``。"""
        ...


class EnqueueNotify(Protocol):
    async def __call__(self, feedback_id: uuid.UUID, /) -> None: ...


class FeedbackService:
    """``enqueue`` 为 None（没有配置推送）时只入库。"""

    def __init__(
        self,
        repository: FeedbackRepository,
        *,
        conversation_writable: ConversationWritable,
        enqueue: EnqueueNotify | None,
    ) -> None:
        self._repository = repository
        self._conversation_writable = conversation_writable
        self._enqueue = enqueue

    async def submit(
        self, principal: Principal, conversation_id: uuid.UUID, prompt_id: str, body: FeedbackIn
    ) -> None:
        """保存对一轮回复的反馈，同一轮再提交覆盖原来的内容；有新的问题内容时排进推送队列。

        排队失败只记 error 日志：反馈已保存，只是没推送。
        """

        await self._conversation_writable(principal, conversation_id)
        now = datetime.now(UTC)
        saved, notify = await self._repository.put(
            Feedback(
                id=uuid.uuid4(),
                conversation_id=conversation_id,
                prompt_id=prompt_id,
                turn=body.turn,
                user_id=principal.user_id,
                content=body.content,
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


__all__ = ["ConversationWritable", "EnqueueNotify", "FeedbackService"]
