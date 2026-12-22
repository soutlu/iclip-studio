from __future__ import annotations

import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from typing import Protocol

from iclip.domains.tasks.models import (
    BusinessLine,
    Task,
    TaskBrand,
    TaskCt,
    TaskDelivery,
    TaskDraft,
    TaskProduct,
    TaskReference,
    TaskStatus,
)
from iclip.domains.tasks.schemas import ListedStage, TaskScope, TaskSort


@dataclass(frozen=True, slots=True)
class TaskCursor:
    sort: TaskSort
    deadline: date | None
    number: int


@dataclass(frozen=True, slots=True)
class TaskPosition:
    """一个游标在列表里的位置：``offset`` 是不在它之后的条数；``previous`` 是往前翻一页所用的游标，即第
    ``offset − limit − 1`` 条（从 0 数），下标小于 0（上一页是第一页或没有上一页）时为 ``None``。"""

    offset: int
    previous: TaskCursor | None


@dataclass(frozen=True, slots=True)
class TaskFilter:
    """列表与筛选项共用的条件。业务线、品牌、CT、用户、细分状态各自为多选：同一项内任一命中即可，不同项之间须
    同时满足；为空即不按该项筛。``user_ids`` 命中的是由这些人下单、制作或交付过的单。``accepted_from`` 与
    ``accepted_to`` 是验收日（UTC+8）的起止，都含当天，给了任一项就只剩验收过的单。"""

    scope: TaskScope = "all"
    business_lines: tuple[BusinessLine, ...] = ()
    brand_ids: tuple[int, ...] = ()
    ct_codes: tuple[str, ...] = ()
    user_ids: tuple[uuid.UUID, ...] = ()
    stages: tuple[ListedStage, ...] = ()
    status: TaskStatus | None = None
    accepted_from: date | None = None
    accepted_to: date | None = None
    q: str | None = None


@dataclass(frozen=True, slots=True)
class TaskCounts:
    all: int
    mine: int
    claimed: int
    queue: int
    drafts: int
    deliveries: int
    todo: int
    accepted: int
    published: int


@dataclass(frozen=True, slots=True)
class BrandOption:
    brand: TaskBrand
    count: int


@dataclass(frozen=True, slots=True)
class CtOption:
    ct: TaskCt
    count: int


@dataclass(frozen=True, slots=True)
class UserOption:
    user_id: uuid.UUID
    count: int


@dataclass(frozen=True, slots=True)
class StageOption:
    stage: ListedStage
    count: int


@dataclass(frozen=True, slots=True)
class TaskFilterValues:
    """筛选项与分面计数：某一类的计数不套用这一类自己的已选条件，其余条件都生效。

    品牌按名称、CT 按编码排，``users`` 是这些单的下单人、制作人与交付人、不定序，这三类只含计数大于 0 的；
    ``stages`` 按 ``LISTED_STAGES`` 的顺序列全八种；``total`` 是全部条件都生效时的条数。
    """

    brands: tuple[BrandOption, ...]
    cts: tuple[CtOption, ...]
    users: tuple[UserOption, ...]
    stages: tuple[StageOption, ...]
    total: int


NewReference = Callable[[str], TaskReference]
"""为一个没对应上已有参考项的地址新建一条参考项（定下 id 与状态）；只在确实要写入时调用。"""


@dataclass(frozen=True, slots=True)
class TaskSubmission:
    """提交一张草稿时要写入的内容：标题与带出品牌、CT、封面后的各款商品；``expect_updated_at`` 是校验时读到的
    更新时间。"""

    task_id: uuid.UUID
    expect_updated_at: datetime
    title: str
    products: tuple[TaskProduct, ...]


@dataclass(frozen=True, slots=True)
class ReferenceClaim:
    """领取到的一条待转存参考项；``requested_at`` 是领取时记下的「已请求」时刻，收尾的写回以它为条件。"""

    id: uuid.UUID
    source_url: str
    requested_at: datetime


class TaskRepository(Protocol):
    """状态流转都是带前置条件的更新：条件不成立时返回 ``None``（或 ``False``），由服务重读后判定原因。"""

    async def create_if_absent(
        self,
        task_id: uuid.UUID,
        *,
        creator: uuid.UUID,
        draft: TaskDraft,
        now: datetime,
        fresh: NewReference,
    ) -> tuple[Task, bool]:
        """新建时参考项全部用 ``fresh`` 建；id 已存在时不写，返回已有的单。"""
        ...

    async def create_drafts(
        self,
        drafts: Sequence[tuple[uuid.UUID, TaskDraft]],
        *,
        creator: uuid.UUID,
        now: datetime,
        fresh: NewReference,
    ) -> tuple[Task, ...]:
        """在一个事务里建好全部草稿 ``(id, 内容)``，参考项全部用 ``fresh`` 建；按传入顺序返回。"""
        ...

    async def get(self, task_id: uuid.UUID) -> Task | None: ...

    async def get_by_number(self, number: int) -> Task | None: ...

    async def get_by_numbers(self, numbers: Sequence[int]) -> tuple[Task, ...]:
        """按编号批量取，不存在的略过，顺序不定；编号须在 bigint 范围内。"""
        ...

    async def get_many(self, task_ids: Sequence[uuid.UUID]) -> tuple[Task, ...]: ...

    async def get_by_delivery(self, delivery_id: uuid.UUID) -> Task | None:
        """这一版交付所属的需求单；没有这一版为 ``None``。"""
        ...

    async def list(
        self,
        viewer: uuid.UUID,
        where: TaskFilter,
        *,
        sort: TaskSort,
        after: TaskCursor | None,
        limit: int,
    ) -> tuple[Task, ...]: ...

    async def position(
        self, viewer: uuid.UUID, where: TaskFilter, *, at: TaskCursor, limit: int
    ) -> TaskPosition:
        """``at`` 在同一筛选、按它的排序方式排的列表里的位置，每页 ``limit`` 条；口径见 ``TaskPosition``。
        游标之后没有行时照样给出。"""
        ...

    async def counts(self, viewer: uuid.UUID) -> TaskCounts: ...

    async def filter_values(self, viewer: uuid.UUID, where: TaskFilter) -> TaskFilterValues:
        """条件与列表相同；各类的计数口径见 ``TaskFilterValues``。"""
        ...

    async def save_draft(
        self,
        task_id: uuid.UUID,
        *,
        creator: uuid.UUID,
        expect_updated_at: datetime,
        draft: TaskDraft,
        now: datetime,
        fresh: NewReference,
    ) -> tuple[Task, frozenset[uuid.UUID]] | None:
        """仍是 ``creator`` 的草稿、且自 ``expect_updated_at`` 起没被改过时整体替换内容；参考项先锁住需求单
        再按 ``arrange_references`` 对应。

        返回 ``(需求单, 新建的参考项 id)``。
        """
        ...

    async def delete(self, task_ids: Sequence[uuid.UUID], *, creator: uuid.UUID) -> bool:
        """在一个事务里删掉这些单；有一张不是 ``creator`` 的或已开始制作时一张都不删。"""
        ...

    async def submit(
        self, submissions: Sequence[TaskSubmission], *, creator: uuid.UUID, now: datetime
    ) -> tuple[Task, ...] | None:
        """在一个事务里逐张提交并写入各款带出的品牌、CT 与封面，按传入顺序返回。

        每张都须仍是 ``creator`` 的草稿、且自 ``expect_updated_at`` 起没被改过；任何一张不满足时整个事务回滚，
        返回 ``None``。
        """
        ...

    async def claim(
        self, task_id: uuid.UUID, *, producer: uuid.UUID, now: datetime
    ) -> Task | None: ...

    async def unclaim(
        self, task_id: uuid.UUID, *, producer: uuid.UUID, now: datetime
    ) -> Task | None: ...

    async def deliver(self, task_id: uuid.UUID, *, delivery: TaskDelivery) -> Task | None:
        """进行中 → 待验收，同一个事务里插入这一版；还没记过开始制作的，以交付时刻记下。

        仅当需求单在进行中、``delivery.producer_user_id`` 是制作人、且还没有不小于 ``delivery.version``
        的版本时写入。
        """
        ...

    async def start(self, task_id: uuid.UUID, *, producer: uuid.UUID, now: datetime) -> bool:
        """进行中、``producer`` 是制作人且还没开始制作时，记下开始制作的时刻。"""
        ...

    async def withdraw(
        self, task_ids: Sequence[uuid.UUID], *, creator: uuid.UUID, now: datetime
    ) -> tuple[Task, ...] | None:
        """在一个事务里把这些单撤回为草稿，清空标题、制作人、提交与认领时间，按传入顺序返回。

        有一张不是 ``creator`` 的、不在待认领或进行中，或已开始制作时一张都不动，返回 ``None``。
        """
        ...

    async def accept(
        self, task_id: uuid.UUID, *, delivery_id: uuid.UUID, creator: uuid.UUID, now: datetime
    ) -> Task | None:
        """待验收 → 已验收，``delivery_id`` 那一版记为验收通过。"""
        ...

    async def request_changes(
        self,
        task_id: uuid.UUID,
        *,
        delivery_id: uuid.UUID,
        creator: uuid.UUID,
        feedback: str,
        now: datetime,
    ) -> Task | None:
        """待验收 → 进行中，``delivery_id`` 那一版记为提了修改意见。"""
        ...

    async def withdraw_delivery(
        self, task_id: uuid.UUID, *, delivery_id: uuid.UUID, producer: uuid.UUID, now: datetime
    ) -> Task | None:
        """待验收 → 进行中，``delivery_id`` 那一版记为已撤回，不删除。"""
        ...

    async def replace_images(
        self,
        task_id: uuid.UUID,
        *,
        position: int,
        producer: uuid.UUID,
        image_urls: Sequence[str],
        now: datetime,
    ) -> tuple[Task | None, bool]:
        """锁住需求单行，仅当它在进行中、``producer`` 是制作人且有这一款时整组替换产品图。

        返回 ``(需求单, 是否已写入)``：写入后是更新后的需求单；没写入时是锁住时读到的需求单，不存在为 ``None``。
        """
        ...

    async def replace_references(
        self,
        task_id: uuid.UUID,
        *,
        producer: uuid.UUID,
        urls: Sequence[str],
        now: datetime,
        fresh: NewReference,
    ) -> tuple[Task | None, frozenset[uuid.UUID] | None]:
        """锁住需求单行，仅当它在进行中且 ``producer`` 是制作人时按 ``arrange_references`` 整组替换参考项。

        返回 ``(需求单, 新建的参考项 id)``：写入后是更新后的需求单；没写入时后者为 ``None``，前者是锁住时
        读到的需求单，不存在为 ``None``。
        """
        ...

    async def requeue_reference(
        self, task_id: uuid.UUID, reference_id: uuid.UUID, *, now: datetime
    ) -> bool:
        """这张单上的这条参考项仍是 ``failed`` 时改回 ``pending``，清掉失败原因与「已请求」时刻。"""
        ...

    async def fail_reference(
        self,
        reference_id: uuid.UUID,
        *,
        requested_at: datetime | None,
        error: str,
        now: datetime,
    ) -> bool:
        """仍是 ``pending`` 且「已请求」时刻仍是 ``requested_at``（为空即还没发出请求）时记为 ``failed``。"""
        ...


class TaskReferenceRepository(Protocol):
    """参考视频转存队列用的读写；写回都带条件，行已删除或已有变化时不写并返回 ``False``。"""

    async def claim_reference(
        self, reference_id: uuid.UUID, *, now: datetime
    ) -> ReferenceClaim | None:
        """仍是 ``pending`` 且还没发出过请求时记下「已请求」时刻 ``now`` 并返回；否则 ``None``。"""
        ...

    async def finish_reference(
        self,
        claim: ReferenceClaim,
        *,
        url: str,
        size_bytes: int,
        duration_ms: int | None,
        now: datetime,
    ) -> bool:
        """仍是 ``pending`` 且「已请求」时刻仍是领取时那个时记为 ``ready``。"""
        ...

    async def fail_reference(
        self,
        reference_id: uuid.UUID,
        *,
        requested_at: datetime | None,
        error: str,
        now: datetime,
    ) -> bool:
        """同 ``TaskRepository.fail_reference``。"""
        ...

    async def time_out_references(self, *, now: datetime) -> tuple[uuid.UUID, ...]:
        """把已请求超过 ``REFERENCE_STALLED_AFTER``、或排队超过 ``REFERENCE_QUEUED_TIMEOUT`` 还没开始的
        ``pending`` 参考项记为中断，返回它们的 id。"""
        ...


__all__ = [
    "BrandOption",
    "CtOption",
    "NewReference",
    "ReferenceClaim",
    "StageOption",
    "TaskCounts",
    "TaskCursor",
    "TaskFilter",
    "TaskFilterValues",
    "TaskPosition",
    "TaskReferenceRepository",
    "TaskRepository",
    "TaskSubmission",
    "UserOption",
]
