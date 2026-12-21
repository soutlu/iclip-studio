"""业务工具与卡片视图工具共用的取数：同样的可见性、同样的报错，视图出自 ``views`` 的同一组函数。"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Awaitable, Callable, Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Final

from iclip.common.errors import ValidationFailed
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
from iclip.domains.tasks.public import (
    MAX_BATCH,
    ProductFacts,
    Task,
    TaskFilter,
    TaskService,
    can_resolve,
)

DisplayNames = Callable[[Collection[uuid.UUID]], Awaitable[Mapping[uuid.UUID, str]]]

_NUMBERS_WITH_CURSOR: Final = (
    "numbers 与 cursor 不能同时传：按编号查询时不传 cursor，继续翻页时不传 numbers"
)


@dataclass(frozen=True, slots=True)
class FoundDrafts:
    """一组草稿及其分页位置（口径同 ``TaskPagePosition``）；不分页的一组（按编号查询、刚创建的）是第一页，
    没有上一页与下一页。"""

    tasks: tuple[Task, ...]
    next_cursor: str | None = None
    offset: int = 0
    previous_cursor: str | None = None


@dataclass(frozen=True, slots=True)
class TaskListing:
    """一页已提交的单及其分页位置（口径同 ``TaskPagePosition``）；``names`` 含调用者与各单制作人的显示名。"""

    account: str
    tasks: tuple[Task, ...]
    next_cursor: str | None
    offset: int
    previous_cursor: str | None
    names: Mapping[uuid.UUID, str]


@dataclass(frozen=True, slots=True)
class SubmittedTask:
    """一张已提交的单；``names`` 含下单人、制作人与各版交付人的显示名，``can_resolve`` 是调用者能否验收与
    提修改意见：有写权限且担任这两个操作的角色。"""

    task: Task
    names: Mapping[uuid.UUID, str]
    can_resolve: bool


class TaskReads:
    def __init__(self, tasks: TaskService, display_names: DisplayNames) -> None:
        self._tasks = tasks
        self._display_names = display_names

    async def drafts(
        self, principal: Principal, numbers: Sequence[int] | None, cursor: str | None
    ) -> FoundDrafts:
        """不给编号时按编号从新到旧分页取调用者的草稿，每页最多 ``MAX_BATCH`` 张，``cursor`` 是上一页的游标；
        给了编号按给的顺序取调用者的这几张（含已提交的），不分页，不存在或属于他人时 ``NotFound``。

        同时给编号与游标、或游标无效时 ``ValidationFailed``。
        """

        if numbers is not None:
            if cursor is not None:
                raise ValidationFailed(_NUMBERS_WITH_CURSOR)
            return FoundDrafts(await self._tasks.own_by_numbers(principal, numbers))
        where = TaskFilter(scope="drafts")
        page, position = await asyncio.gather(
            self._tasks.list(principal, where, cursor=cursor, limit=MAX_BATCH),
            self._tasks.position(principal, where, cursor=cursor, limit=MAX_BATCH),
        )
        return FoundDrafts(
            page.items,
            next_cursor=page.next_cursor,
            offset=position.offset,
            previous_cursor=position.previous_cursor,
        )

    async def live_facts(
        self, principal: Principal, found: Collection[Task]
    ) -> Mapping[str, ProductFacts]:
        """其中草稿各款此刻在商品库里的品牌与 CT。"""

        style_nos = draft_style_nos(found)
        return {} if not style_nos else await self._tasks.style_facts(principal, style_nos)

    async def shown_drafts(
        self, principal: Principal, found: FoundDrafts
    ) -> tuple[Mapping[str, ProductFacts], DraftsView]:
        """其中草稿各款此刻的品牌与 CT，以及带商品库颜色及图的视图；读不到的款颜色为空。

        品牌与 CT、颜色是商品库的两路查询，同时进行。
        """

        facts, colors = await asyncio.gather(
            self.live_facts(principal, found.tasks),
            self._tasks.style_colors(draft_style_nos(found.tasks)),
        )
        view = drafts_view(
            found.tasks,
            facts,
            colors,
            offset=found.offset,
            previous_cursor=found.previous_cursor,
            next_cursor=found.next_cursor,
            can_write=principal.has("tasks:write"),
            generated_at=datetime.now(UTC),
        )
        return facts, view

    async def listing(
        self,
        principal: Principal,
        status: StatusFilter,
        query: str | None,
        cursor: str | None,
        limit: int,
    ) -> TaskListing:
        """调用者的一页已提交的单，``query`` 为空不搜索。分页位置只给卡片的视图用，这里与这一页同时查。"""

        where = TaskFilter(scope="mine", status=None if status == "all" else status, q=query)
        page, position = await asyncio.gather(
            self._tasks.list(principal, where, cursor=cursor, limit=limit),
            self._tasks.position(principal, where, cursor=cursor, limit=limit),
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
            offset=position.offset,
            previous_cursor=position.previous_cursor,
            names=names,
        )

    def listing_view(self, listing: TaskListing) -> TaskListView:
        return task_list_view(
            listing.account,
            listing.tasks,
            listing.names,
            offset=listing.offset,
            previous_cursor=listing.previous_cursor,
            next_cursor=listing.next_cursor,
            generated_at=datetime.now(UTC),
        )

    async def submitted(self, principal: Principal, number: int) -> SubmittedTask:
        """调用者的一张已提交的单；不存在或属于他人 ``NotFound``，是草稿 ``TaskIsDraft``。"""

        task = await self._tasks.own_by_number(principal, number)
        if task.status == "draft":
            raise TaskIsDraft(f"#{number} 是尚未提交的草稿，请使用 get_video_task_drafts 查看")
        people = {task.creator_user_id}
        if task.producer_user_id is not None:
            people.add(task.producer_user_id)
        people.update(delivery.producer_user_id for delivery in task.deliveries)
        return SubmittedTask(
            task=task,
            names=await self._display_names(people),
            can_resolve=principal.has("tasks:write") and can_resolve(task, principal.user_id),
        )

    def detail_view(self, found: SubmittedTask) -> TaskDetailView:
        return task_detail_view(
            found.task,
            found.names,
            can_resolve=found.can_resolve,
            generated_at=datetime.now(UTC),
        )


__all__ = ["DisplayNames", "FoundDrafts", "TaskReads"]
