from __future__ import annotations

import uuid
from typing import Protocol

from iclip.domains.feedback.models import Feedback


class FeedbackRepository(Protocol):
    async def put(self, feedback: Feedback) -> tuple[Feedback, bool]:
        """按对话与触发消息写入一条反馈，返回存下的记录与这次要不要推送。

        还没有记录时插入；已有记录时锁住旧行，覆盖标签、说明、图片、报错、轮次与 ``updated_at``，
        ``id``、``created_at`` 不变，内容完全相同时不写。是否推送按 ``should_notify`` 对锁住的旧行判定，与写入在同一个
        事务里；并发的两次首次提交只有一次算首次。
        """
        ...

    async def get(self, feedback_id: uuid.UUID) -> Feedback | None: ...


__all__ = ["FeedbackRepository"]
