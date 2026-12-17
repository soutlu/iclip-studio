from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime
from typing import Literal, Protocol

from iclip.domains.tasks.models import (
    DeliveryVideo,
    Task,
    TaskBrand,
    TaskCt,
    TaskDraft,
    TaskProduct,
    TaskStatus,
)
from iclip.domains.tasks.schemas import TaskScope, TaskSort

ListScope = TaskScope | Literal["own"]
"""``own`` 是本人建的全部需求单（含草稿），只在服务内部用，HTTP 不开放。"""


@dataclass(frozen=True, slots=True)
class TaskCursor:
    sort: TaskSort
    deadline: date | None
    number: int


@dataclass(frozen=True, slots=True)
class TaskFilter:
    scope: ListScope = "all"
    brand_id: int | None = None
    ct_code: str | None = None
    requester: uuid.UUID | None = None
    status: TaskStatus | None = None
    q: str | None = None


@dataclass(frozen=True, slots=True)
class TaskCounts:
    all: int
    mine: int
    claimed: int
    queue: int
    drafts: int
    deliveries: int


@dataclass(frozen=True, slots=True)
class TaskFilterValues:
    brands: tuple[TaskBrand, ...]
    cts: tuple[TaskCt, ...]
    requester_ids: tuple[uuid.UUID, ...]


class TaskRepository(Protocol):
    """状态流转都是带前置条件的更新：条件不成立时返回 ``None``（或 ``False``），由服务重读后判定原因。"""

    async def create_if_absent(
        self, task_id: uuid.UUID, *, creator: uuid.UUID, draft: TaskDraft, now: datetime
    ) -> tuple[Task, bool]: ...

    async def get(self, task_id: uuid.UUID) -> Task | None: ...

    async def get_by_number(self, number: int) -> Task | None: ...

    async def get_many(self, task_ids: Sequence[uuid.UUID]) -> tuple[Task, ...]: ...

    async def get_by_delivery_video(self, video_id: uuid.UUID) -> Task | None:
        """交付视频所属的需求单；没有这个交付视频为 ``None``。"""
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

    async def counts(self, viewer: uuid.UUID) -> TaskCounts: ...

    async def filter_values(self, viewer: uuid.UUID, scope: ListScope) -> TaskFilterValues: ...

    async def save_draft(
        self, task_id: uuid.UUID, *, creator: uuid.UUID, draft: TaskDraft, now: datetime
    ) -> Task | None: ...

    async def delete_draft(self, task_id: uuid.UUID, *, creator: uuid.UUID) -> bool: ...

    async def submit(
        self,
        task_id: uuid.UUID,
        *,
        creator: uuid.UUID,
        expect_updated_at: datetime,
        title: str,
        products: Sequence[TaskProduct],
        now: datetime,
    ) -> Task | None:
        """只在仍是草稿、且自 ``expect_updated_at`` 起没被改过时提交，并写入各款带出的品牌、CT 与封面。"""
        ...

    async def claim(
        self, task_id: uuid.UUID, *, producer: uuid.UUID, now: datetime
    ) -> Task | None: ...

    async def unclaim(
        self, task_id: uuid.UUID, *, producer: uuid.UUID, now: datetime
    ) -> Task | None: ...

    async def deliver(
        self,
        task_id: uuid.UUID,
        *,
        producer: uuid.UUID,
        videos: Sequence[DeliveryVideo],
        delivery_url: str | None,
        now: datetime,
    ) -> Task | None:
        """状态变更与交付视频在同一个事务里写入，视频按给出的先后排。"""
        ...

    async def withdraw(
        self, task_id: uuid.UUID, *, creator: uuid.UUID, now: datetime
    ) -> Task | None: ...

    async def withdraw_delivery(
        self, task_id: uuid.UUID, *, producer: uuid.UUID, now: datetime
    ) -> Task | None:
        """回到进行中，同一个事务里删掉交付视频、清空交付链接。"""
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


__all__ = [
    "ListScope",
    "TaskCounts",
    "TaskCursor",
    "TaskFilter",
    "TaskFilterValues",
    "TaskRepository",
]
