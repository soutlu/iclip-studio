"""MCP 工具调用的公共部分：按令牌确定调用者与权限，把领域结果或报错封装成工具结果。"""

from __future__ import annotations

import dataclasses
import json
import uuid
from collections.abc import Coroutine, Mapping
from typing import Any, Final, Literal

from mcp.server.auth.middleware.auth_context import get_access_token
from mcp_types import CallToolResult, TextContent
from pydantic import BaseModel

from iclip.common.errors import (
    AuthenticationFailed,
    Conflict,
    DomainError,
    NotFound,
    PermissionDenied,
    ValidationFailed,
)
from iclip.domains.identity.public import Principal
from iclip.domains.mcp_endpoint.service import PrincipalOf
from iclip.domains.tasks.public import TaskBatchRefused

Permission = Literal["tasks:read", "tasks:write"]

_TOOL_PERMISSIONS: Final = frozenset({"tasks:read", "tasks:write"})

_DENIED: Final[Mapping[Permission, str]] = {
    "tasks:read": "当前账号没有查看需求单的权限",
    "tasks:write": "当前账号是查看者，不能执行该操作，请联系管理员调整角色",
}

_DEFAULT_CODES: Final[tuple[tuple[type[DomainError], str], ...]] = (
    (NotFound, "not_found"),
    (PermissionDenied, "forbidden"),
    (Conflict, "conflict"),
    (ValidationFailed, "invalid"),
    (AuthenticationFailed, "unauthenticated"),
)


class TaskIsDraft(Conflict):
    """按编号查看正式需求单时给的是草稿。"""

    code = "task_is_draft"


class Caller:
    """当前请求的调用者：令牌对应的用户，权限收窄到需求单的读写。"""

    def __init__(self, principal_of: PrincipalOf) -> None:
        self._principal_of = principal_of

    async def __call__(self, permission: Permission) -> Principal:
        """没有登录凭证 ``AuthenticationFailed``；缺 ``permission`` 时 ``PermissionDenied``。"""

        token = get_access_token()
        if token is None or token.subject is None:
            raise AuthenticationFailed("缺少登录凭证")
        principal = await self._principal_of(uuid.UUID(token.subject))
        principal = dataclasses.replace(
            principal, permissions=principal.permissions & _TOOL_PERMISSIONS
        )
        if not principal.has(permission):
            raise PermissionDenied(_DENIED[permission])
        return principal


def _error_code(exc: DomainError) -> str:
    if exc.code is not None:
        return exc.code
    for kind, code in _DEFAULT_CODES:
        if isinstance(exc, kind):
            return code
    raise TypeError(f"{type(exc).__name__} 没有对应的错误码")


def _failure(exc: DomainError) -> CallToolResult:
    """领域报错原样交给客户端：文本是那句话，``_meta.error.code`` 是错误码；批量报错另带逐项的问题。"""

    error: dict[str, Any] = {"code": _error_code(exc)}
    if isinstance(exc, TaskBatchRefused):
        error["problems"] = [
            {
                **(
                    {"draft": problem.draft}
                    if problem.number is None
                    else {"number": problem.number}
                ),
                "code": _error_code(problem.error),
                "message": str(problem.error),
            }
            for problem in exc.problems
        ]
    return CallToolResult(
        content=[TextContent(type="text", text=str(exc))], is_error=True, _meta={"error": error}
    )


def success(out: BaseModel, *, view: BaseModel | None = None) -> CallToolResult:
    """业务工具的结果：文本与 ``structuredContent`` 是 ``out``；给了 ``view`` 时完整放进 ``_meta.view`` 供卡片使用。"""

    # 只有没给值的可选字段不输出（如没改商品时修改草稿的 products）
    data = out.model_dump(mode="json", exclude_unset=True)
    return CallToolResult(
        content=[TextContent(type="text", text=json.dumps(data, ensure_ascii=False))],
        structured_content=data,
        _meta=None if view is None else {"view": view.model_dump(mode="json")},
    )


def view_result(view: BaseModel, summary: str) -> CallToolResult:
    """视图工具的结果：完整视图只放 ``structuredContent``，文本只是一句 ``summary``。"""

    return CallToolResult(
        content=[TextContent(type="text", text=summary)],
        structured_content=view.model_dump(mode="json"),
    )


async def answer(work: Coroutine[Any, Any, CallToolResult]) -> CallToolResult:
    """运行一次工具调用，领域报错转成 ``isError`` 结果。"""

    # 抛出的异常会被库加上英文前缀、丢掉 _meta，所以业务报错由这里转成 isError 结果返回。
    try:
        return await work
    except DomainError as exc:
        return _failure(exc)


__all__ = ["Caller", "TaskIsDraft", "answer", "success", "view_result"]
