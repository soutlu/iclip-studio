from __future__ import annotations

import asyncio
from collections.abc import Callable, Coroutine
from typing import Annotated, Any

from fastapi import APIRouter, Query, Request, Response
from fastapi.routing import APIRoute

from iclip.common.time import UtcDatetime
from iclip.domains.audit.models import ExecutionSort, SortOrder
from iclip.domains.audit.schemas import AuditExecutionsOut, AuditPeopleOut, OverviewOut
from iclip.domains.audit.service import AuditService
from iclip.domains.identity.public import MANAGE_PERMISSION, Principal, require_permission
from iclip.platform.paging import DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT

UserNameQuery = Annotated[str | None, Query(alias="userName", max_length=150)]


async def _disconnected(request: Request) -> None:
    while (await request.receive())["type"] != "http.disconnect":
        pass


# 会取走 receive 里的消息，只能用于不读请求体的路由。
class _CancelOnDisconnectRoute(APIRoute):
    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def route(request: Request) -> Response:
            work = asyncio.create_task(handler(request))
            disconnect = asyncio.create_task(_disconnected(request))
            try:
                await asyncio.wait({work, disconnect}, return_when=asyncio.FIRST_COMPLETED)
                return work.result() if work.done() else Response(status_code=499)
            finally:
                work.cancel()
                disconnect.cancel()
                await asyncio.gather(work, return_exceptions=True)

        return route


def create_audit_router(service: AuditService) -> APIRouter:
    router = APIRouter(prefix="/audit", tags=["audit"], route_class=_CancelOnDisconnectRoute)

    @router.get("/overview", response_model=OverviewOut)
    async def overview(
        _: Annotated[Principal, require_permission(MANAGE_PERMISSION)],
        since: UtcDatetime,
        until: UtcDatetime | None = None,
    ) -> OverviewOut:
        """审计总览：本期与上一期的整段指标、按粒度分期的趋势与 7 / 30 日均线、出片次数分布。

        ``until`` 不给或晚于此刻都按此刻算；时间窗最长 366 天。日、周按 UTC+8 划分，周从周一起。
        """

        return await service.overview(since=since, until=until)

    @router.get("/people", response_model=AuditPeopleOut)
    async def people(
        _: Annotated[Principal, require_permission(MANAGE_PERMISSION)],
        since: UtcDatetime,
        until: UtcDatetime | None = None,
    ) -> AuditPeopleOut:
        """按人：时间窗里出过片或跑过的每个人一行指标，外加每期出片数；一次全给。

        时间窗与粒度规则同总览。
        """

        return await service.people(since=since, until=until)

    @router.get("/executions", response_model=AuditExecutionsOut)
    async def executions(
        _: Annotated[Principal, require_permission(MANAGE_PERMISSION)],
        since: UtcDatetime,
        until: UtcDatetime | None = None,
        user_name: UserNameQuery = None,
        sort: ExecutionSort = "start",
        order: SortOrder = "desc",
        limit: Annotated[int, Query(ge=1, le=MAX_LIST_LIMIT)] = DEFAULT_LIST_LIMIT,
        cursor: str | None = None,
    ) -> AuditExecutionsOut:
        """按任务执行：对话建立时刻落在时间窗里、有运行或出片的对话，一段一行，带四种异常。

        排序键取值为空的恒排最后；游标只对发它的那种排序有效。
        """

        return await service.executions(
            since=since,
            until=until,
            user_name=user_name,
            sort=sort,
            order=order,
            limit=limit,
            cursor=cursor,
        )

    return router


__all__ = ["create_audit_router"]
