from __future__ import annotations

import dataclasses
import uuid
from collections.abc import Awaitable, Callable, Collection, Mapping
from typing import Final

from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.settings import AuthSettings
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from iclip.domains.identity.public import Principal
from iclip.domains.mcp_endpoint.schemas import OwnTasks, TaskSummary
from iclip.domains.mcp_endpoint.service import AuthorizationServer, PrincipalOf
from iclip.domains.tasks.public import TaskFilter, TaskService, TaskStatus

_TOOL_PERMISSIONS: Final = frozenset({"tasks:read"})

_LIST_LIMIT: Final = 50

_STATUS_LABELS: Final[Mapping[TaskStatus, str]] = {
    "draft": "草稿",
    "submitted": "待认领",
    "producing": "进行中",
    "delivered": "已交付",
    "withdrawn": "已撤回",
}

DisplayNames = Callable[[Collection[uuid.UUID]], Awaitable[Mapping[uuid.UUID, str]]]


def build_mcp_server(
    provider: AuthorizationServer,
    *,
    auth: AuthSettings,
    tasks: TaskService,
    principal_of: PrincipalOf,
    display_names: DisplayNames,
) -> MCPServer:
    server = MCPServer(name="iclip", auth=auth, auth_server_provider=provider)

    async def caller() -> Principal:
        token = get_access_token()
        if token is None or token.subject is None:
            raise ToolError("缺少登录凭证")
        principal = await principal_of(uuid.UUID(token.subject))
        return dataclasses.replace(principal, permissions=principal.permissions & _TOOL_PERMISSIONS)

    @server.tool()
    async def list_tasks() -> OwnTasks:
        """列出当前账号创建的需求单（含草稿），按编号从新到旧，最多 50 条。

        返回当前账号的显示名（account），以及每张需求单的 id、编号（number）、标题（提交时生成，草稿为空）、
        状态（草稿、待认领、进行中、已交付、已撤回）、期望交付日（deadline，没填为空）和创建时间。"""

        principal = await caller()
        if not principal.has("tasks:read"):
            raise ToolError("当前账号没有查看需求单的权限")
        page = await tasks.list(principal, TaskFilter(scope="own"), limit=_LIST_LIMIT)
        names = await display_names([principal.user_id])
        return OwnTasks(
            account=names[principal.user_id],
            tasks=[
                TaskSummary(
                    id=task.id,
                    number=task.number,
                    title=task.title,
                    status=_STATUS_LABELS[task.status],
                    deadline=task.deadline,
                    created_at=task.created_at,
                )
                for task in page.items
            ],
        )

    return server


__all__ = ["DisplayNames", "build_mcp_server"]
