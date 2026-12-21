from __future__ import annotations

import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Final, Literal

from iclip.common.time import business_date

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

BusinessLine = Literal["mkt", "amz", "jf"]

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

TIKTOK_MAX_VIDEO_BYTES: Final = 100 * 1024 * 1024
"""投放平台为 TikTok 的需求单，交付视频的大小上限；发布到 TikTok 也按这个上限。"""

ReferenceStatus = Literal["link", "pending", "ready", "failed"]
"""参考项的状态：``link`` 普通链接，不下载；``pending`` 等待或正在转存；``ready`` 已在我们的存储里；
``failed`` 转存失败，留着原链接与失败原因。"""

REFERENCE_LINK: Final = "link"
REFERENCE_PENDING: Final = "pending"
REFERENCE_READY: Final = "ready"
REFERENCE_FAILED: Final = "failed"

MAX_REFERENCE_VIDEO_BYTES: Final = 100 * 1024 * 1024
"""单个参考视频转存的大小上限。"""

REFERENCE_STALLED_AFTER: Final = timedelta(minutes=30)
"""已向外部服务发出请求、却这么久还没收尾的参考项按中断处理；比一次解析、下载与存储的最长耗时宽裕。"""

REFERENCE_QUEUED_TIMEOUT: Final = timedelta(hours=1)
"""排进队列后这么久还没开始的参考项按中断处理（入队后任务丢失时不至于一直转存中）。"""

ReferenceFailure = Literal[
    "dead_link", "not_video", "unparsed", "too_large", "download", "balance", "store"
]
"""转存失败的类别，对应 ``REFERENCE_FAILURES`` 里给用户看的原因。"""

REFERENCE_FAILURES: Final[Mapping[ReferenceFailure, str]] = {
    "dead_link": "链接已失效或不是视频",
    "not_video": "这条帖子不是视频",
    "unparsed": "暂时无法解析这条视频",
    "too_large": f"视频超过 {MAX_REFERENCE_VIDEO_BYTES // (1024 * 1024)} MB，无法转存",
    "download": "下载失败，请稍后重试",
    "balance": "转存服务余额不足",
    "store": "保存视频失败，请稍后重试",
}

REFERENCE_INTERRUPTED: Final = "下载中断，请重试"
REFERENCE_QUEUE_FAILED: Final = "没能排进下载队列，请重试"


class ReferenceTransferFailed(Exception):
    """转存一条参考视频没有成功；消息是给用户看的一句话，不带地址与原始报错。"""

    def __init__(self, kind: ReferenceFailure) -> None:
        super().__init__(REFERENCE_FAILURES[kind])
        self.kind: ReferenceFailure = kind


@dataclass(frozen=True, slots=True)
class FetchedVideo:
    """下载到本地临时文件的参考视频；``duration_ms`` 取平台报的时长，没报为空。"""

    path: Path
    size_bytes: int
    duration_ms: int | None


@dataclass(frozen=True, slots=True)
class TaskReference:
    """需求单上的一条参考项。

    ``source_url`` 是下单人给的原链接，直接上传的视频没有；``url`` 是转存后我们存储里的地址，只在 ``ready``
    时有。``requested_at`` 是这一轮向外部服务发出请求的时刻，没发出为空；收尾的写回都以它为条件。
    """

    id: uuid.UUID
    source_url: str | None
    status: ReferenceStatus
    url: str | None
    size_bytes: int | None
    duration_ms: int | None
    error: str | None
    requested_at: datetime | None

    @property
    def shown_url(self) -> str:
        """对外的地址：``ready`` 时是我们存储里的地址，其余是原链接。"""

        shown = self.url if self.status == REFERENCE_READY else self.source_url
        # ready 的行都有 url，其余状态的行都有原链接
        assert shown is not None
        return shown


@dataclass(frozen=True, slots=True)
class ReferenceArrangement:
    """保存时参考项的去留。``order`` 是保存后的全部参考项，按位置排，保留下来的行原样不动；``added`` 是其中
    新建的行的 id；``dropped`` 是要删除的行的 id。"""

    order: tuple[TaskReference, ...]
    added: frozenset[uuid.UUID]
    dropped: tuple[uuid.UUID, ...]


def arrange_references(
    existing: Sequence[TaskReference],
    incoming: Sequence[str],
    *,
    fresh: Callable[[str], TaskReference],
) -> ReferenceArrangement:
    """把传入的地址逐条对应到已有的参考项上。

    地址等于某行的原链接或转存后的地址，就保留那一行（状态与文件信息不动，只按传入的顺序排）；同一行被
    对应上两次（原链接与转存后的地址都传了）时只排在第一次出现的位置，不再新建。没对应上的地址用 ``fresh``
    新建一行；没有被对应上的已有行删除。
    """

    by_address: dict[str, TaskReference] = {}
    for reference in existing:
        for address in (reference.source_url, reference.url):
            if address is not None:
                by_address.setdefault(address, reference)
    order: list[TaskReference] = []
    placed: set[uuid.UUID] = set()
    added: set[uuid.UUID] = set()
    for address in incoming:
        found = by_address.get(address)
        if found is None:
            found = fresh(address)
            added.add(found.id)
        elif found.id in placed:
            continue
        placed.add(found.id)
        order.append(found)
    return ReferenceArrangement(
        order=tuple(order),
        added=frozenset(added),
        dropped=tuple(reference.id for reference in existing if reference.id not in placed),
    )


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
    business_line: BusinessLine | None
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
    """一个款号在商品库里的品牌、CT 与转存的封面；来源未配置或商品库里没有对应资料时字段为空，封面
    转存失败时 ``cover_url`` 为空。"""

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
    business_line: BusinessLine | None
    """业务线；草稿可以先空着，提交时须已选。"""
    deadline: date | None
    description: str
    country: str
    platform: str | None
    duration_seconds: int | None
    references: tuple[TaskReference, ...]
    """参考项，按位置排。"""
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
    def reference_urls(self) -> tuple[str, ...]:
        """各参考项对外的地址，按位置排；转存完成的是我们存储里的地址。"""

        return tuple(reference.shown_url for reference in self.references)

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
    """``提交日YYYYMMDD_品牌全名_款号_平台_编号_国家``，日期按 UTC+8，空的段跳过。

    只用第一款商品的品牌与款号。
    """

    parts = [
        business_date(submitted_at).strftime("%Y%m%d"),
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
    "MAX_REFERENCE_VIDEO_BYTES",
    "OUTCOME_ACCEPTED",
    "OUTCOME_CHANGES_REQUESTED",
    "OUTCOME_WITHDRAWN",
    "REFERENCE_FAILED",
    "REFERENCE_FAILURES",
    "REFERENCE_INTERRUPTED",
    "REFERENCE_LINK",
    "REFERENCE_PENDING",
    "REFERENCE_QUEUED_TIMEOUT",
    "REFERENCE_QUEUE_FAILED",
    "REFERENCE_READY",
    "REFERENCE_STALLED_AFTER",
    "STATUS_ACCEPTED",
    "STATUS_DELIVERED",
    "STATUS_DRAFT",
    "STATUS_PRODUCING",
    "STATUS_SUBMITTED",
    "STATUS_WITHDRAWN",
    "TIKTOK_MAX_VIDEO_BYTES",
    "BusinessLine",
    "DeliveryOutcome",
    "DeliveryType",
    "DeliveryVideo",
    "DeliveryVideoChoice",
    "FetchedVideo",
    "ProductDraft",
    "ProductFacts",
    "ProductionMethod",
    "ReferenceArrangement",
    "ReferenceFailure",
    "ReferenceStatus",
    "ReferenceTransferFailed",
    "Task",
    "TaskBrand",
    "TaskCt",
    "TaskDelivery",
    "TaskDraft",
    "TaskEvent",
    "TaskEventKind",
    "TaskProduct",
    "TaskReference",
    "TaskStage",
    "TaskStatus",
    "UploadedVideo",
    "arrange_references",
    "delivery_file_name",
    "task_events",
    "task_title",
]
