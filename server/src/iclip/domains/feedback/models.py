from __future__ import annotations

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Final, Literal, get_args

FeedbackTag = Literal["good", "misunderstood", "storyboard", "error", "suggestion"]

FEEDBACK_TAGS: Final[tuple[str, ...]] = get_args(FeedbackTag)
"""全部标签，按界面上的顺序。"""

TAG_GOOD: Final = "good"

TAG_LABELS: Final[Mapping[str, str]] = {
    "good": "效果很好",
    "misunderstood": "理解有偏差",
    "storyboard": "分镜不满意",
    "error": "报错/卡顿",
    "suggestion": "提建议",
}

MAX_PROMPT_ID_CHARS: Final = 128
MAX_COMMENT_CHARS: Final = 500
MAX_ERROR_CHARS: Final = 2000
MAX_IMAGES: Final = 4


@dataclass(frozen=True, slots=True)
class FeedbackContent:
    """用户对一轮回复给的内容：``tags`` 按 ``FEEDBACK_TAGS`` 的顺序排列，不重复；``comment`` 不带首尾空白，
    没写为 None；``images`` 是图片地址，按添加的先后排列。"""

    tags: tuple[FeedbackTag, ...]
    comment: str | None
    images: tuple[str, ...] = ()

    @property
    def has_issue(self) -> bool:
        """有问题内容：除「效果很好」以外的任一标签，或写了说明，或附了图片。"""

        return (
            self.comment is not None
            or bool(self.images)
            or any(tag != TAG_GOOD for tag in self.tags)
        )


@dataclass(frozen=True, slots=True)
class Feedback:
    """对一轮回复的反馈，同一对话的同一触发消息只有一条。``prompt_id`` 是这轮回复的触发消息编号，重新生成会换新
    编号；``turn`` 是第几轮，只用于展示；``error`` 是失败轮次的错误信息。"""

    id: uuid.UUID
    conversation_id: uuid.UUID
    prompt_id: str
    turn: int
    user_id: uuid.UUID
    content: FeedbackContent
    error: str | None
    created_at: datetime
    updated_at: datetime


def should_notify(before: FeedbackContent | None, after: FeedbackContent) -> bool:
    """这次提交要不要推送：新内容有问题内容，并且之前没有记录、之前没有问题内容、新写的说明与之前不同，或添了
    之前没有的图片。

    只调整问题标签、只移除图片、或原样重复提交都不推送。
    """

    if not after.has_issue:
        return False
    if before is None or not before.has_issue:
        return True
    if not set(after.images) <= set(before.images):
        return True
    return after.comment is not None and after.comment != before.comment


__all__ = [
    "FEEDBACK_TAGS",
    "MAX_COMMENT_CHARS",
    "MAX_ERROR_CHARS",
    "MAX_IMAGES",
    "MAX_PROMPT_ID_CHARS",
    "TAG_GOOD",
    "TAG_LABELS",
    "Feedback",
    "FeedbackContent",
    "FeedbackTag",
    "should_notify",
]
