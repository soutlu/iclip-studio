from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Query, Response

from iclip.common.errors import ValidationFailed
from iclip.domains.identity.public import ActAs, Principal, require_permission
from iclip.domains.tasks.models import Task
from iclip.domains.tasks.repository import TaskFilter
from iclip.domains.tasks.schemas import (
    ListedStatus,
    TaskBrandOut,
    TaskCountsOut,
    TaskCreateIn,
    TaskCtOut,
    TaskDeliverIn,
    TaskDraftIn,
    TaskEnvelope,
    TaskFilterOptionsOut,
    TaskImagesIn,
    TaskListOut,
    TaskScope,
    TaskSort,
    task_out,
    user_out,
)
from iclip.domains.tasks.service import TaskService
from iclip.platform.paging import DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT

_IDS_ALONE = "ids 不能与其他筛选、排序或翻页参数同时使用"


def create_tasks_router(service: TaskService, *, act_as: ActAs) -> APIRouter:
    router = APIRouter(prefix="/tasks", tags=["tasks"])

    async def envelope(task: Task) -> TaskEnvelope:
        return TaskEnvelope(task=task_out(task, await service.people([task])))

    @router.post(
        "",
        response_model=TaskEnvelope,
        status_code=201,
        responses={200: {"model": TaskEnvelope, "description": "同一 id 重发，返回已有的需求单"}},
    )
    async def create_task(
        body: TaskCreateIn,
        principal: Annotated[Principal, require_permission("tasks:write")],
        response: Response,
    ) -> TaskEnvelope:
        """建一张需求单，``submit`` 为真时建完直接提交。同一 id 重发不新建，答复已有那一张并返回 200；
        该 id 属于他人时按不存在答 404。"""

        principal = await act_as(principal, body.user_name)
        task, created = await service.create(
            principal, body.to_draft(), task_id=body.id, submit=body.submit
        )
        if not created:
            response.status_code = 200
        return await envelope(task)

    @router.get("", response_model=TaskListOut)
    async def list_tasks(
        principal: Annotated[Principal, require_permission("tasks:read")],
        scope: TaskScope | None = None,
        brand_id: Annotated[int | None, Query(alias="brandId", ge=1, le=2**63 - 1)] = None,
        ct_code: Annotated[str | None, Query(alias="ctCode")] = None,
        requester: uuid.UUID | None = None,
        status: ListedStatus | None = None,
        q: str | None = None,
        sort: TaskSort | None = None,
        ids: Annotated[list[uuid.UUID] | None, Query()] = None,
        limit: Annotated[int, Query(ge=1, le=MAX_LIST_LIMIT)] = DEFAULT_LIST_LIMIT,
        cursor: str | None = None,
    ) -> TaskListOut:
        """按范围、筛选与搜索翻页。``scope`` 默认 ``all``；``sort`` 默认 ``new``（编号从大到小），``old`` 编号
        从小到大，``due`` 期望交付日从早到晚、没填的在后、同日编号从大到小。``q`` 精确匹配编号，或包含于任一款
        的款号。``ids`` 可重复给，最多 100 个，只返回看得到的单，不分页，不能与其他参数同时用。"""

        if ids is not None:
            others = (scope, brand_id, ct_code, requester, status, q, sort, cursor)
            if any(value is not None for value in others):
                raise ValidationFailed(_IDS_ALONE)
            found = await service.by_ids(principal, ids)
            people = await service.people(found)
            return TaskListOut(items=[task_out(task, people) for task in found], next_cursor=None)
        query = q.strip() if q is not None else None
        page = await service.list(
            principal,
            TaskFilter(
                scope=scope or "all",
                brand_id=brand_id,
                ct_code=ct_code,
                requester=requester,
                status=status,
                q=query or None,
            ),
            sort=sort or "new",
            cursor=cursor,
            limit=limit,
        )
        people = await service.people(page.items)
        return TaskListOut(
            items=[task_out(task, people) for task in page.items], next_cursor=page.next_cursor
        )

    @router.get("/counts", response_model=TaskCountsOut)
    async def count_tasks(
        principal: Annotated[Principal, require_permission("tasks:read")],
    ) -> TaskCountsOut:
        counts = await service.counts(principal)
        return TaskCountsOut(
            all=counts.all,
            mine=counts.mine,
            claimed=counts.claimed,
            queue=counts.queue,
            drafts=counts.drafts,
            deliveries=counts.deliveries,
        )

    @router.get("/filter-options", response_model=TaskFilterOptionsOut)
    async def task_filter_options(
        principal: Annotated[Principal, require_permission("tasks:read")],
        scope: TaskScope = "all",
    ) -> TaskFilterOptionsOut:
        """该范围内的需求单里出现过的品牌（按名称）、CT（按编码）与下单人（按名字）。"""

        options = await service.filter_options(principal, scope)
        return TaskFilterOptionsOut(
            brands=[TaskBrandOut(id=brand.id, name=brand.name) for brand in options.brands],
            cts=[TaskCtOut(code=ct.code, name=ct.name) for ct in options.cts],
            requesters=[user_out(profile) for profile in options.requesters],
        )

    @router.get("/{task_id}", response_model=TaskEnvelope)
    async def get_task(
        task_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("tasks:read")],
    ) -> TaskEnvelope:
        """别人的草稿按不存在答 404。"""

        return await envelope(await service.get(principal, task_id))

    @router.put("/{task_id}", response_model=TaskEnvelope)
    async def save_task(
        task_id: uuid.UUID,
        body: TaskDraftIn,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """下单人整体替换草稿内容；提交后不能再改。"""

        return await envelope(await service.update(principal, task_id, body.to_draft()))

    @router.delete("/{task_id}", status_code=204)
    async def delete_task(
        task_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> Response:
        """下单人删除自己的草稿。"""

        await service.delete(principal, task_id)
        return Response(status_code=204)

    @router.post("/{task_id}/submit", response_model=TaskEnvelope)
    async def submit_task(
        task_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """下单人提交草稿：带出各款品牌、CT 与封面，生成标题。内容不齐全答 422。"""

        return await envelope(await service.submit(principal, task_id))

    @router.post("/{task_id}/claim", response_model=TaskEnvelope)
    async def claim_task(
        task_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """认领待认领的需求单，成为唯一的制作人；不能认领自己提交的单。"""

        return await envelope(await service.claim(principal, task_id))

    @router.post("/{task_id}/unclaim", response_model=TaskEnvelope)
    async def unclaim_task(
        task_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """制作人放弃认领进行中的需求单：回到待认领，制作人与认领时间清空。
        已挂到该单的对话与生成记录保留，不解除关联。"""

        return await envelope(await service.unclaim(principal, task_id))

    @router.post("/{task_id}/deliver", response_model=TaskEnvelope)
    async def deliver_task(
        task_id: uuid.UUID,
        body: TaskDeliverIn,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """制作人提交交付物，需求单变为已交付。视频与交付链接至少给一项，都没有答 422。

        视频最多 10 个，``uploadId`` 不能重复，须是调用者本人上传的视频（先经 ``/uploads`` 直传并确认），
        有一个不合格整单答 422 并指出第几个；地址与大小取上传台账里的。没有配置对象存储时带视频的交付答 409。"""

        task = await service.deliver(principal, task_id, body.choices(), body.delivery_url)
        return await envelope(task)

    @router.post("/{task_id}/withdraw", response_model=TaskEnvelope)
    async def withdraw_task(
        task_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """下单人撤回待认领的需求单；进行中的不能撤回。"""

        return await envelope(await service.withdraw(principal, task_id))

    @router.post("/{task_id}/withdraw-delivery", response_model=TaskEnvelope)
    async def withdraw_task_delivery(
        task_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """制作人撤回交付：已交付的需求单回到进行中，交付视频、交付链接与交付时间清空。
        有交付视频正在发布或已发布时答 409；发布失败或没有发布记录的不影响。"""

        return await envelope(await service.withdraw_delivery(principal, task_id))

    @router.put("/{task_id}/products/{position}/images", response_model=TaskEnvelope)
    async def replace_task_product_images(
        task_id: uuid.UUID,
        position: int,
        body: TaskImagesIn,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """制作人在进行中整组替换第 ``position`` 款（从 0 起）的产品图，可以加、删或清空。"""

        task = await service.replace_images(principal, task_id, position, body.image_urls)
        return await envelope(task)

    return router


__all__ = ["create_tasks_router"]
