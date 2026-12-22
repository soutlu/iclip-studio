from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Final, Literal

AutoFill = Literal["ai"]

AUTO_FILL_AI: Final = "ai"

TagStatus = Literal["pending", "running", "completed", "failed"]

STATUS_PENDING: Final = "pending"
STATUS_RUNNING: Final = "running"
STATUS_COMPLETED: Final = "completed"
STATUS_FAILED: Final = "failed"
BUSY_STATUSES: Final = frozenset({STATUS_PENDING, STATUS_RUNNING})

TagErrorCode = Literal[
    "no_source_text", "model_call_failed", "model_failed", "model_unavailable", "timeout"
]

ERROR_NO_SOURCE_TEXT: Final = "no_source_text"
ERROR_MODEL_CALL_FAILED: Final = "model_call_failed"
ERROR_MODEL_FAILED: Final = "model_failed"
ERROR_MODEL_UNAVAILABLE: Final = "model_unavailable"
ERROR_TIMEOUT: Final = "timeout"

TAGGING_TIMEOUT_SECONDS: Final = 10 * 60

AI_VALUE_LIMIT: Final = 500

MAX_TAG_NAME_CHARS: Final = 50
MAX_TAG_GUIDE_CHARS: Final = 1000


@dataclass(frozen=True, slots=True)
class TagNode:
    id: uuid.UUID
    parent_id: uuid.UUID | None
    name: str
    auto_fill: AutoFill | None
    guide: str | None
    position: int
    children: tuple[TagNode, ...] = ()

    def descendants(self) -> tuple[TagNode, ...]:
        found: list[TagNode] = []
        for child in self.children:
            found.append(child)
            found.extend(child.descendants())
        return tuple(found)


@dataclass(frozen=True, slots=True)
class TagUsage:
    """灵感库里带某个标签或它任一下级的条数，与其中最新一条的视频地址。"""

    count: int = 0
    latest_video_url: str | None = None


@dataclass(frozen=True, slots=True)
class Claim:
    """认领下来要打标的一条；``created_by`` 是条目的创建人，打标按他的配置组调模型，为空即默认组。"""

    entry_id: uuid.UUID
    reference_id: uuid.UUID
    created_by: uuid.UUID | None
    started_at: datetime


class TaggingFailed(Exception):
    def __init__(self, message: str, *, code: TagErrorCode) -> None:
        super().__init__(message)
        self.code: TagErrorCode = code


__all__ = [
    "AI_VALUE_LIMIT",
    "AUTO_FILL_AI",
    "BUSY_STATUSES",
    "ERROR_MODEL_CALL_FAILED",
    "ERROR_MODEL_FAILED",
    "ERROR_MODEL_UNAVAILABLE",
    "ERROR_NO_SOURCE_TEXT",
    "ERROR_TIMEOUT",
    "MAX_TAG_GUIDE_CHARS",
    "MAX_TAG_NAME_CHARS",
    "STATUS_COMPLETED",
    "STATUS_FAILED",
    "STATUS_PENDING",
    "STATUS_RUNNING",
    "TAGGING_TIMEOUT_SECONDS",
    "AutoFill",
    "Claim",
    "TagErrorCode",
    "TagNode",
    "TagStatus",
    "TagUsage",
    "TaggingFailed",
]
