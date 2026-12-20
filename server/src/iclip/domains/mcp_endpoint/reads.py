"""业务工具与卡片视图工具共用的取数：同样的可见性、同样的报错，视图出自 ``views`` 的同一组函数。"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Awaitable, Callable, Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

from iclip.domains.identity.public import Principal
from iclip.domains.mcp_endpoint.calls import TaskIsDraft
from iclip.domains.mcp_endpoint.tool_schemas import StatusFilter
from iclip.domains.mcp_endpoint.tool_views import draft_style_nos
from iclip.domains.mcp_endpoint.views import (
    DraftsView,
    TaskDetailView,
    TaskListView,
    drafts_view,
    task_detail_view,
    task_list_view,
)
from iclip.domains.tasks.public import MAX_BATCH, ProductFacts, Task, TaskFilter, TaskService

DisplayNames = Callable[[Collection[uuid.UUID]], Awaitable[Mapping[uuid.UUID, str]]]


@dataclass(frozen=True, slots=True)
class TaskListing:
    """一页已提交的单；``names`` 含调用者与各单制作人的显示名。"""

    account: str
    tasks: tuple[Task, ...]
    next_cursor: str | None
    names: Mapping[uuid.UUID, str]


@dataclass(frozen=True, slots=True)
class SubmittedTask:
    """一张已提交的单；``names`` 含下单人、制作人与各版交付人的显示名。"""

    task: Task
    names: Mapping[uuid.UUID, str]


class TaskReads:
    def __init__(self, tasks: TaskService, display_names: DisplayNames) -> None:
        self._tasks = tasks
        self._display_names = display_names

    async def drafts(self, principal: Principal, numbers: Sequence[int] | None) -> tuple[Task, ...]:
        """不给编号时是调用者全部草稿，按编号从新到旧，最多 ``MAX_BATCH`` 张；给了编号按给的顺序取调用者的这几张
        （含已提交的），不存在或属于他人时 ``NotFound``。"""

        if numbers is None:
            page = await self._tasks.list(principal, TaskFilter(scope="drafts"), limit=MAX_BATCH)
            return page.items
        return await self._tasks.own_by_numbers(principal, numbers)

    async def live_facts(
        self, principal: Principal, found: Collection[Task]
    ) -> Mapping[str, ProductFacts]:
        """其中草稿各款此刻在商品库里的品牌与 CT。"""

        style_nos = draft_style_nos(found)
        return {} if not style_nos else await self._tasks.style_facts(principal, style_nos)

    async def shown_drafts(
        self, principal: Principal, found: Sequence[Task]
    ) -> tuple[Mapping[str, ProductFacts], DraftsView]:
        """其中草稿各款此刻的品牌与 CT，以及带商品库颜色及图的视图；读不到的款颜色为空。

        品牌与 CT、颜色是商品库的两路查询，同时进行。
        """

        facts, colors = await asyncio.gather(
            self.live_facts(principal, found),
            self._tasks.style_colors(draft_style_nos(found)),
        )
        return facts, drafts_view(found, facts, colors, generated_at=datetime.now(UTC))

    async def listing(
        self, principal: Principal, status: StatusFilter, cursor: str | None, limit: int
    ) -> TaskListing:
        page = await self._tasks.list(
            principal,
            TaskFilter(scope="mine", status=None if status == "all" else status),
            cursor=cursor,
            limit=limit,
        )
        people = {principal.user_id}
        people.update(
            task.producer_user_id for task in page.items if task.producer_user_id is not None
        )
        names = await self._display_names(people)
        return TaskListing(
            account=names[principal.user_id],
            tasks=page.items,
            next_cursor=page.next_cursor,
            names=names,
        )

    def listing_view(self, listing: TaskListing) -> TaskListView:
        return task_list_view(
            listing.account,
            listing.tasks,
            listing.next_cursor,
            listing.names,
            generated_at=datetime.now(UTC),
        )

    async def submitted(self, principal: Principal, number: int) -> SubmittedTask:
        """调用者的一张已提交的单；不存在或属于他人 ``NotFound``，是草稿 ``TaskIsDraft``。"""

        task = await self._tasks.own_by_number(principal, number)
        if task.status == "draft":
            raise TaskIsDraft(f"#{number} 是尚未提交的草稿，请使用 get_task_drafts 查看")
        people = {task.creator_user_id}
        if task.producer_user_id is not None:
            people.add(task.producer_user_id)
        people.update(delivery.producer_user_id for delivery in task.deliveries)
        return SubmittedTask(task=task, names=await self._display_names(people))

    def detail_view(self, found: SubmittedTask) -> TaskDetailView:
        return task_detail_view(found.task, found.names, generated_at=datetime.now(UTC))


__all__ = ["DisplayNames", "TaskReads"]
