"""仅供卡片调用的视图工具：模型看不到，卡片用它刷新自己要呈现的完整数据。"""

from __future__ import annotations

from typing import Annotated, Any, Final

from mcp.server.mcpserver import MCPServer
from mcp_types import CallToolResult, ToolAnnotations

from iclip.domains.mcp_endpoint.calls import Caller, answer, view_result
from iclip.domains.mcp_endpoint.reads import TaskReads
from iclip.domains.mcp_endpoint.tool_schemas import (
    DEFAULT_LIMIT,
    Cursor,
    ListLimit,
    QueryNumbers,
    RoleParam,
    SearchTerm,
    StatusParam,
    TaskNumber,
)
from iclip.domains.mcp_endpoint.views import DraftsView, TaskDetailView, TaskListView

_APP_ONLY: Final[dict[str, Any]] = {"ui": {"visibility": ["app"]}}
_READ_ONLY: Final = ToolAnnotations(read_only_hint=True, open_world_hint=False)


def register_app_tools(server: MCPServer, caller: Caller, reads: TaskReads) -> None:
    @server.tool(meta=_APP_ONLY, annotations=_READ_ONLY)
    async def app_get_video_task_drafts_view(
        numbers: QueryNumbers = None,
        cursor: Cursor = None,
    ) -> Annotated[CallToolResult, DraftsView]:
        """仅供卡片界面调用：取需求草稿卡要呈现的完整数据，用法同 get_video_task_drafts。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:read")
            found = await reads.drafts(principal, numbers, cursor)
            _, view = await reads.shown_drafts(principal, found)
            return view_result(view, f"已读取 {len(view.drafts)} 张需求单")

        return await answer(run())

    @server.tool(meta=_APP_ONLY, annotations=_READ_ONLY)
    async def app_list_video_tasks_view(
        role: RoleParam = "creator",
        status: StatusParam = "all",
        query: SearchTerm = None,
        cursor: Cursor = None,
        limit: ListLimit = DEFAULT_LIMIT,
    ) -> Annotated[CallToolResult, TaskListView]:
        """仅供卡片界面调用：取需求查询卡要呈现的一页需求单，用法同 list_video_tasks。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:read")
            listing = await reads.listing(principal, role, status, query, cursor, limit)
            view = reads.listing_view(listing)
            return view_result(view, f"已读取 {len(view.tasks)} 张需求单")

        return await answer(run())

    @server.tool(meta=_APP_ONLY, annotations=_READ_ONLY)
    async def app_get_video_task_view(
        number: TaskNumber,
    ) -> Annotated[CallToolResult, TaskDetailView]:
        """仅供卡片界面调用：取需求详情及验收反馈卡要呈现的一张需求单，用法同 get_video_task。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:read")
            view = reads.detail_view(await reads.submitted(principal, number))
            return view_result(view, f"已读取需求单 #{number}")

        return await answer(run())


__all__ = ["register_app_tools"]
