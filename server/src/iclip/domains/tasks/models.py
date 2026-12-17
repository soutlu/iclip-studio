from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date, datetime
from typing import Final, Literal
from zoneinfo import ZoneInfo

TaskStatus = Literal["draft", "submitted", "producing", "delivered", "accepted", "withdrawn"]

TaskStage = Literal[
    "draft",
    "submitted",
    "producing",
    "changes_requested",
    "delivery_withdrawn",
    "delivered",
    "accepted",
    "published",
    "withdrawn",
]
"""细分状态：进行中按最新一版的结论再分待修改、待重交，已验收按是否已发布再分；见 ``Task.stage``。"""

DeliveryType = Literal["finished_video", "raw_footage", "remix", "re_edit"]

ProductionMethod = Literal["ai", "live"]

DeliveryOutcome = Literal["accepted", "changes_requested", "withdrawn"]
"""一版交付的结论：验收通过、提了修改意见、制作人撤回；还没有结论时为空。"""

TaskEventKind = Literal[
    "saved",
    "submitted",
    "claimed",
    "delivered",
    "accepted",
    "changes_requested",
    "delivery_withdrawn",
    "withdrawn",
]

STATUS_DRAFT: Final = "draft"
STATUS_SUBMITTED: Final = "submitted"
STATUS_PRODUCING: Final = "producing"
STATUS_DELIVERED: Final = "delivered"
STATUS_ACCEPTED: Final = "accepted"
STATUS_WITHDRAWN: Final = "withdrawn"

OUTCOME_ACCEPTED: Final = "accepted"
OUTCOME_CHANGES_REQUESTED: Final = "changes_requested"
OUTCOME_WITHDRAWN: Final = "withdrawn"

BUSINESS_TIMEZONE: Final = ZoneInfo("Asia/Shanghai")
"""标题里的日期与「期望交付日不早于今天」都按这个时区算。"""

TIKTOK_MAX_VIDEO_BYTES: Final = 100 * 1024 * 1024
"""投放平台为 TikTok 的需求单，交付视频的大小上限；发布到 TikTok 也按这个上限。"""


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
    """交付时报上来的视频。``file_name`` 是所选文件的原名，只取扩展名；时长由前端报，量不出来为空。"""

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
    """一版交付里的视频。"""

    upload_id: uuid.UUID
    url: str
    file_name: str
    size_bytes: int
    duration_ms: int | None


@dataclass(frozen=True, slots=True)
class TaskDelivery:
    """一次交付即一版，只增不删；发布与成片都按 ``id`` 认它。

    ``version`` 从 1 起逐次加 1，撤回的版本也占号。``producer_user_id`` 是交这一版的人。``url`` 是交付链接，
    ``video`` 没带视频时为空。``outcome`` 为空表示还没有结论；``feedback`` 只在提修改意见时有。
    """

    id: uuid.UUID
    version: int
    producer_user_id: uuid.UUID
    delivered_at: datetime
    url: str | None
    video: DeliveryVideo | None
    outcome: DeliveryOutcome | None
    feedback: str | None
    resolved_by: uuid.UUID | None
    resolved_at: datetime | None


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
    deliveries: tuple[TaskDelivery, ...]
    """各版交付，按版本号升序。"""
    created_at: datetime
    updated_at: datetime
    submitted_at: datetime | None
    claimed_at: datetime | None
    withdrawn_at: datetime | None
    published: bool
    """有一版交付的发布记录已发布；事实源是发布记录，读取时现查。"""

    def visible_to(self, user_id: uuid.UUID) -> bool:
        """草稿只有下单人看得到，其余状态人人可看。"""

        return self.status != STATUS_DRAFT or self.creator_user_id == user_id

    @property
    def targets_tiktok(self) -> bool:
        """投放平台是不是 TikTok；平台是自由填写的，去掉首尾空白后不区分大小写比较。"""

        return self.platform is not None and self.platform.strip().casefold() == "tiktok"

    @property
    def pending_delivery(self) -> TaskDelivery | None:
        """待验收的那一版：需求单已交付时版本号最大的一版，其余状态为空。"""

        if self.status != STATUS_DELIVERED or not self.deliveries:
            return None
        return self.deliveries[-1]

    @property
    def stage(self) -> TaskStage:
        """细分状态。进行中：最新一版被提修改意见为待修改，被撤回为待重交，其余（含没交付过）为进行中；
        已验收：有一版已发布为已发布；其余与 ``status`` 同名。

        列表筛选用的 SQL 写法是 ``infra_sql._stage_condition``，两处是同一规则，改一处须同改另一处。
        """

        if self.status == STATUS_PRODUCING:
            latest = self.deliveries[-1].outcome if self.deliveries else None
            if latest == OUTCOME_CHANGES_REQUESTED:
                return "changes_requested"
            if latest == OUTCOME_WITHDRAWN:
                return "delivery_withdrawn"
            return "producing"
        if self.status == STATUS_ACCEPTED and self.published:
            return "published"
        return self.status

    @property
    def handler_user_id(self) -> uuid.UUID | None:
        """当前处理人：草稿与已交付是下单人，进行中（含待修改、待重交）是制作人，其余没有。

        「待处理」范围的 SQL 写法在 ``infra_sql._scope``，与这里是同一规则。
        """

        if self.status in (STATUS_DRAFT, STATUS_DELIVERED):
            return self.creator_user_id
        if self.status == STATUS_PRODUCING:
            return self.producer_user_id
        return None


_OUTCOME_EVENTS: Final[dict[DeliveryOutcome, TaskEventKind]] = {
    "accepted": "accepted",
    "changes_requested": "changes_requested",
    "withdrawn": "delivery_withdrawn",
}


@dataclass(frozen=True, slots=True)
class TaskEvent:
    kind: TaskEventKind
    at: datetime
    user_id: uuid.UUID
    version: int | None = None
    """交付、验收、提修改意见、撤回交付这几类事件所属的版本号，其余为空。"""


def task_events(task: Task) -> tuple[TaskEvent, ...]:
    """现算的处理记录，按时间最新的在前。草稿只有一条「保存」，时间取最近一次保存。

    提交、认领、撤回需求单取需求单上的时间列；每一版交付出一条「交付」，有结论的再出一条结论事件。
    """

    if task.status == STATUS_DRAFT:
        return (TaskEvent("saved", task.updated_at, task.creator_user_id),)
    # 先按大致的时间倒序排好，时间相同时保持这个先后（排序是稳定的）。
    events: list[TaskEvent] = []
    if task.withdrawn_at is not None:
        events.append(TaskEvent("withdrawn", task.withdrawn_at, task.creator_user_id))
    for delivery in reversed(task.deliveries):
        if (
            delivery.outcome is not None
            and delivery.resolved_at is not None
            and delivery.resolved_by is not None
        ):
            events.append(
                TaskEvent(
                    _OUTCOME_EVENTS[delivery.outcome],
                    delivery.resolved_at,
                    delivery.resolved_by,
                    delivery.version,
                )
            )
        events.append(
            TaskEvent(
                "delivered", delivery.delivered_at, delivery.producer_user_id, delivery.version
            )
        )
    if task.claimed_at is not None and task.producer_user_id is not None:
        events.append(TaskEvent("claimed", task.claimed_at, task.producer_user_id))
    if task.submitted_at is not None:
        events.append(TaskEvent("submitted", task.submitted_at, task.creator_user_id))
    return tuple(sorted(events, key=lambda event: event.at, reverse=True))


def task_title(
    *, submitted_at: datetime, number: int, first: TaskProduct, platform: str | None, country: str
) -> str:
    """``提交日YYYYMMDD_品牌全名_款号_平台_编号_国家``，日期按北京时间，空的段跳过。

    只用第一款商品的品牌与款号。
    """

    parts = [
        submitted_at.astimezone(BUSINESS_TIMEZONE).strftime("%Y%m%d"),
        first.brand.name if first.brand is not None else "",
        first.style_no,
        platform or "",
        str(number),
        country,
    ]
    return "_".join(part for part in parts if part)


def delivery_file_name(title: str, version: int, original: str) -> str:
    """一版交付视频的文件名：``{标题}_V{版本号}`` 加原文件的扩展名（转小写）。

    扩展名取最后一个点之后的部分；原名没有点、只以点开头或以点结尾时没有扩展名。
    """

    stem, _, ext = original.rpartition(".")
    suffix = f".{ext.lower()}" if stem and ext else ""
    return f"{title}_V{version}{suffix}"


__all__ = [
    "BUSINESS_TIMEZONE",
    "OUTCOME_ACCEPTED",
    "OUTCOME_CHANGES_REQUESTED",
    "OUTCOME_WITHDRAWN",
    "STATUS_ACCEPTED",
    "STATUS_DELIVERED",
    "STATUS_DRAFT",
    "STATUS_PRODUCING",
    "STATUS_SUBMITTED",
    "STATUS_WITHDRAWN",
    "TIKTOK_MAX_VIDEO_BYTES",
    "DeliveryOutcome",
    "DeliveryType",
    "DeliveryVideo",
    "DeliveryVideoChoice",
    "ProductDraft",
    "ProductFacts",
    "ProductionMethod",
    "Task",
    "TaskBrand",
    "TaskCt",
    "TaskDelivery",
    "TaskDraft",
    "TaskEvent",
    "TaskEventKind",
    "TaskProduct",
    "TaskStage",
    "TaskStatus",
    "UploadedVideo",
    "delivery_file_name",
    "task_events",
    "task_title",
]
