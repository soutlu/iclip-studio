from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date, datetime
from typing import Final, Literal
from zoneinfo import ZoneInfo

TaskStatus = Literal["draft", "submitted", "producing", "delivered", "withdrawn"]

DeliveryType = Literal["finished_video", "raw_footage", "remix", "re_edit"]

ProductionMethod = Literal["ai", "live"]

TaskEventKind = Literal["saved", "submitted", "claimed", "delivered", "withdrawn"]

STATUS_DRAFT: Final = "draft"
STATUS_SUBMITTED: Final = "submitted"
STATUS_PRODUCING: Final = "producing"
STATUS_DELIVERED: Final = "delivered"
STATUS_WITHDRAWN: Final = "withdrawn"

BUSINESS_TIMEZONE: Final = ZoneInfo("Asia/Shanghai")
"""标题里的日期、季度与「期望交付日不早于今天」都按这个时区算。"""


@dataclass(frozen=True, slots=True)
class TaskBrand:
    id: int
    name: str


@dataclass(frozen=True, slots=True)
class TaskCt:
    code: str
    name: str


@dataclass(frozen=True, slots=True)
class ProductDraft:
    style_no: str
    color: str
    image_urls: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class TaskDraft:
    """下单人填写的全部内容；建单与整体保存用同一个形状，校验已在入参层做完。"""

    products: tuple[ProductDraft, ...]
    delivery_type: DeliveryType
    production_method: ProductionMethod
    deadline: date | None
    description: str
    country: str
    platform: str | None
    duration_seconds: int | None
    reference_urls: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class TaskProduct:
    position: int
    style_no: str
    color: str
    image_urls: tuple[str, ...]
    brand: TaskBrand | None
    ct: TaskCt | None
    cover_url: str | None
    """提交时为没有产品图的款从商品图库转存的封面。"""

    @property
    def shown_cover(self) -> str | None:
        """展示用封面：第一张产品图，没有产品图时用提交时转存的封面。"""

        return self.image_urls[0] if self.image_urls else self.cover_url


@dataclass(frozen=True, slots=True)
class ProductFacts:
    """提交时为一个款号带出的资料；查不到或来源不可用的字段为空。"""

    brand: TaskBrand | None
    ct: TaskCt | None
    cover_url: str | None


@dataclass(frozen=True, slots=True)
class DeliveryVideoChoice:
    """交付时报上来的一个视频。文件名与时长只用于展示，由前端报；时长量不出来为空。"""

    upload_id: uuid.UUID
    file_name: str
    duration_ms: int | None


@dataclass(frozen=True, slots=True)
class UploadedVideo:
    """上传台账里记的一条视频：地址与大小以台账为准。"""

    url: str
    size_bytes: int


@dataclass(frozen=True, slots=True)
class DeliveryVideo:
    """交付的一个视频，发布与成片都按 ``id`` 认它。"""

    id: uuid.UUID
    upload_id: uuid.UUID
    url: str
    file_name: str
    size_bytes: int
    duration_ms: int | None


@dataclass(frozen=True, slots=True)
class Task:
    id: uuid.UUID
    number: int
    status: TaskStatus
    title: str | None
    creator_user_id: uuid.UUID
    producer_user_id: uuid.UUID | None
    products: tuple[TaskProduct, ...]
    delivery_type: DeliveryType
    production_method: ProductionMethod
    deadline: date | None
    description: str
    country: str
    platform: str | None
    duration_seconds: int | None
    reference_urls: tuple[str, ...]
    delivery_url: str | None
    delivery_videos: tuple[DeliveryVideo, ...]
    created_at: datetime
    updated_at: datetime
    submitted_at: datetime | None
    claimed_at: datetime | None
    delivered_at: datetime | None
    withdrawn_at: datetime | None

    def visible_to(self, user_id: uuid.UUID) -> bool:
        """草稿只有下单人看得到，其余状态人人可看。"""

        return self.status != STATUS_DRAFT or self.creator_user_id == user_id


@dataclass(frozen=True, slots=True)
class TaskEvent:
    kind: TaskEventKind
    at: datetime
    user_id: uuid.UUID


def task_events(task: Task) -> tuple[TaskEvent, ...]:
    """由时间列现算的处理记录，最新的在前。草稿只有一条「保存」，时间取最近一次保存。"""

    if task.status == STATUS_DRAFT:
        return (TaskEvent("saved", task.updated_at, task.creator_user_id),)
    candidates: list[tuple[TaskEventKind, datetime | None, uuid.UUID | None]] = [
        ("withdrawn", task.withdrawn_at, task.creator_user_id),
        ("delivered", task.delivered_at, task.producer_user_id),
        ("claimed", task.claimed_at, task.producer_user_id),
        ("submitted", task.submitted_at, task.creator_user_id),
    ]
    return tuple(
        TaskEvent(kind, at, user_id)
        for kind, at, user_id in candidates
        if at is not None and user_id is not None
    )


def task_title(
    *, submitted_at: datetime, number: int, first: TaskProduct, platform: str | None, country: str
) -> str:
    """``提交日YYYYMMDD-Q季度-品牌全名-款号-平台-编号-国家``，日期与季度按北京时间，空的段跳过。

    只用第一款商品的品牌与款号。
    """

    local = submitted_at.astimezone(BUSINESS_TIMEZONE)
    parts = [
        local.strftime("%Y%m%d"),
        f"Q{(local.month - 1) // 3 + 1}",
        first.brand.name if first.brand is not None else "",
        first.style_no,
        platform or "",
        str(number),
        country,
    ]
    return "-".join(part for part in parts if part)


__all__ = [
    "BUSINESS_TIMEZONE",
    "STATUS_DELIVERED",
    "STATUS_DRAFT",
    "STATUS_PRODUCING",
    "STATUS_SUBMITTED",
    "STATUS_WITHDRAWN",
    "DeliveryType",
    "DeliveryVideo",
    "DeliveryVideoChoice",
    "ProductDraft",
    "ProductFacts",
    "ProductionMethod",
    "Task",
    "TaskBrand",
    "TaskCt",
    "TaskDraft",
    "TaskEvent",
    "TaskEventKind",
    "TaskProduct",
    "TaskStatus",
    "UploadedVideo",
    "task_events",
    "task_title",
]
