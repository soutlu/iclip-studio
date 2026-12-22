from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Path

from iclip.domains.feedback.models import MAX_PROMPT_ID_CHARS
from iclip.domains.feedback.schemas import FeedbackIn
from iclip.domains.feedback.service import FeedbackService
from iclip.domains.identity.public import Principal, require_permission

PromptId = Annotated[str, Path(min_length=1, max_length=MAX_PROMPT_ID_CHARS)]


def create_feedback_router(service: FeedbackService) -> APIRouter:
    router = APIRouter(prefix="/conversations", tags=["feedback"])

    @router.put("/{conversation_id}/feedback/{prompt_id}", status_code=204)
    async def put_feedback(
        principal: Annotated[Principal, require_permission("agent:run")],
        conversation_id: uuid.UUID,
        prompt_id: PromptId,
        body: FeedbackIn,
    ) -> None:
        """对一轮回复提交反馈。``prompt_id`` 是这轮回复的触发消息编号；同一轮再提交覆盖原来的标签、说明、图片、
        报错与轮次。

        只有对话属主可以提交：对话不存在或无权查看是 ``404``，看得见但不是属主是 ``403``；已删除的对话属主看不到，
        是 ``404``。图片不是本人上传的是 ``422``。
        """

        await service.submit(principal, conversation_id, prompt_id, body)

    return router


__all__ = ["create_feedback_router"]
