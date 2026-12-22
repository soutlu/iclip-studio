from __future__ import annotations

import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Query, Response
from pydantic import Field

from iclip.common.errors import ValidationFailed
from iclip.domains.identity.public import ActAs, Principal, require_permission
from iclip.domains.tasks.models import BusinessLine, Task
from iclip.domains.tasks.repository import TaskFilter
from iclip.domains.tasks.schemas import (
    ListedStage,
    ListedStatus,
    TaskBatchIn,
    TaskBatchOut,
    TaskBatchRefusedOut,
    TaskBrandOptionOut,
    TaskCountsOut,
    TaskCreateIn,
    TaskCtOptionOut,
    TaskDeliverIn,
    TaskDeliveryVersionIn,
    TaskEnvelope,
    TaskFilterOptionsOut,
    TaskImagesIn,
    TaskListOut,
    TaskReferencesIn,
    TaskRequestChangesIn,
    TaskSaveIn,
    TaskScope,
    TaskSort,
    TaskStageOptionOut,
    TaskUserOptionOut,
    task_out,
    user_out,
)
from iclip.domains.tasks.service import TaskService
from iclip.platform.paging import DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT

_IDS_ALONE = "ids 不能与其他筛选、排序或翻页参数同时使用"

# 列表与筛选项共用的可重复参数；品牌 id 存为 bigint，超出范围的值送进查询会让数据库报错
_BusinessLines = Annotated[list[BusinessLine] | None, Query(alias="businessLine")]
_BrandIds = Annotated[
    list[Annotated[int, Field(ge=1, le=2**63 - 1)]] | None, Query(alias="brandId")
]
_CtCodes = Annotated[list[str] | None, Query(alias="ctCode")]
_UserIds = Annotated[list[uuid.UUID] | None, Query(alias="userId")]
_Stages = Annotated[list[ListedStage] | None, Query(alias="stage")]
# 换算成时刻时要往后推一天，留出余量，免得极端日期溢出
_BusinessDay = Annotated[date, Field(ge=date(2000, 1, 1), le=date(9000, 1, 1))]
_AcceptedFrom = Annotated[_BusinessDay | None, Query(alias="acceptedFrom")]
_AcceptedTo = Annotated[_BusinessDay | None, Query(alias="acceptedTo")]


def _task_filter(
    scope: TaskScope,
    *,
    business_lines: list[BusinessLine] | None,
    brand_ids: list[int] | None,
    ct_codes: list[str] | None,
    user_ids: list[uuid.UUID] | None,
    stages: list[ListedStage] | None,
    status: ListedStatus | None,
    accepted_from: date | None,
    accepted_to: date | None,
    q: str | None,
) -> TaskFilter:
    query = q.strip() if q is not None else None
    return TaskFilter(
        scope=scope,
        business_lines=tuple(business_lines or ()),
        brand_ids=tuple(brand_ids or ()),
        ct_codes=tuple(ct_codes or ()),
        user_ids=tuple(user_ids or ()),
        stages=tuple(stages or ()),
        status=status,
        accepted_from=accepted_from,
        accepted_to=accepted_to,
        q=query or None,
    )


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
        该 id 属于他人时按不存在答 404。``submit`` 为真时内容不齐全、款号不在商品库里、颜色不对、商品颜色或
        资料读不到都答 422，不留下草稿。

        ``referenceUrls`` 里 TikTok 与 Instagram 的视频链接在后台转存到我们的存储（见 ``references``）；
        本来就是我们存储里的地址直接可用；其余按普通链接保存。"""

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
        business_lines: _BusinessLines = None,
        brand_ids: _BrandIds = None,
        ct_codes: _CtCodes = None,
        user_ids: _UserIds = None,
        stages: _Stages = None,
        status: ListedStatus | None = None,
        accepted_from: _AcceptedFrom = None,
        accepted_to: _AcceptedTo = None,
        q: str | None = None,
        sort: TaskSort | None = None,
        ids: Annotated[list[uuid.UUID] | None, Query()] = None,
        limit: Annotated[int, Query(ge=1, le=MAX_LIST_LIMIT)] = DEFAULT_LIST_LIMIT,
        cursor: str | None = None,
    ) -> TaskListOut:
        """按范围、筛选与搜索翻页。

        ``scope`` 默认 ``all``；``deliveries`` 是调用者提交的、待验收的单；``todo`` 是当前处理人为调用者的单：
        调用者是制作人的进行中（含已认领、待修改、待重交）与调用者是下单人的待验收；``accepted`` 是已验收、还没
        发布的单；``published`` 是已发布的单。

        ``businessLine``、``brandId``、``ctCode``、``userId``、``stage`` 都可重复给：同一项内任一命中即可，
        不同项之间须同时满足；``userId`` 命中的是由他下单、制作或交付过的单；``status`` 按粗分状态筛，可与
        ``stage`` 同时给。``acceptedFrom`` 与 ``acceptedTo`` 按验收日（UTC+8）筛，都含当天，可只给一个；已发布的单
        也按它的验收日算。``q`` 精确匹配编号，或不分大小写地包含于任一款的款号或 CT 代码，或包含于下单人、制作人、
        交付人的名字。

        ``sort`` 默认 ``new``（编号从大到小），``old`` 编号从小到大，``due`` 期望交付日从早到晚、没填的在后、同日
        编号从大到小。``ids`` 可重复给，最多 100 个，只返回看得到的单，不分页，不能与其他参数同时用。"""

        if ids is not None:
            others = (
                scope,
                business_lines,
                brand_ids,
                ct_codes,
                user_ids,
                stages,
                status,
                accepted_from,
                accepted_to,
                q,
                sort,
                cursor,
            )
            if any(value is not None for value in others):
                raise ValidationFailed(_IDS_ALONE)
            found = await service.by_ids(principal, ids)
            people = await service.people(found)
            return TaskListOut(items=[task_out(task, people) for task in found], next_cursor=None)
        page = await service.list(
            principal,
            _task_filter(
                scope or "all",
                business_lines=business_lines,
                brand_ids=brand_ids,
                ct_codes=ct_codes,
                user_ids=user_ids,
                stages=stages,
                status=status,
                accepted_from=accepted_from,
                accepted_to=accepted_to,
                q=q,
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
            todo=counts.todo,
            accepted=counts.accepted,
            published=counts.published,
        )

    @router.get("/filter-options", response_model=TaskFilterOptionsOut)
    async def task_filter_options(
        principal: Annotated[Principal, require_permission("tasks:read")],
        scope: TaskScope = "all",
        business_lines: _BusinessLines = None,
        brand_ids: _BrandIds = None,
        ct_codes: _CtCodes = None,
        user_ids: _UserIds = None,
        stages: _Stages = None,
        accepted_from: _AcceptedFrom = None,
        accepted_to: _AcceptedTo = None,
        q: str | None = None,
    ) -> TaskFilterOptionsOut:
        """该范围内的品牌（按名称）、CT（按编码）、用户（下单人、制作人与交付人，调用者在最前，其余按单数从多到少）
        与八种细分状态，各带单数。

        ``q``、``stage``、``businessLine``、``brandId``、``ctCode``、``userId``、``acceptedFrom``、
        ``acceptedTo`` 的含义与列表相同。每一项的 ``count`` 不套用本类自己的已选条件，其余条件都生效；``total`` 是
        全部条件都生效时的单数。"""

        options = await service.filter_options(
            principal,
            _task_filter(
                scope,
                business_lines=business_lines,
                brand_ids=brand_ids,
                ct_codes=ct_codes,
                user_ids=user_ids,
                stages=stages,
                status=None,
                accepted_from=accepted_from,
                accepted_to=accepted_to,
                q=q,
            ),
        )
        return TaskFilterOptionsOut(
            brands=[
                TaskBrandOptionOut(id=option.brand.id, name=option.brand.name, count=option.count)
                for option in options.brands
            ],
            cts=[
                TaskCtOptionOut(code=option.ct.code, name=option.ct.name, count=option.count)
                for option in options.cts
            ],
            users=[
                TaskUserOptionOut(**user_out(profile).model_dump(), count=count)
                for profile, count in options.users
            ],
            stages=[
                TaskStageOptionOut(stage=option.stage, count=option.count)
                for option in options.stages
            ],
            total=options.total,
        )

    @router.post(
        "/withdraw", response_model=TaskBatchOut, responses={422: {"model": TaskBatchRefusedOut}}
    )
    async def withdraw_tasks(
        body: TaskBatchIn,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskBatchOut:
        """下单人把还没开始制作的需求单撤回为草稿：编号不变，标题与制作人清空，改完可以重新提交。

        关联过对话或交付过的单已开始制作，不能撤回，放弃认领后也一样。整批成功或整批不动。只给一张时按这一张
        答 404、403 或 409；给多张而有通不过的答 422（``code`` 为 ``task_batch_refused``），``problems`` 按
        传入顺序逐张列出。"""

        tasks = await service.withdraw(principal, body.ids)
        people = await service.people(tasks)
        return TaskBatchOut(tasks=[task_out(task, people) for task in tasks])

    @router.post("/delete", status_code=204, responses={422: {"model": TaskBatchRefusedOut}})
    async def delete_tasks(
        body: TaskBatchIn,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> Response:
        """下单人删除自己的草稿与还没开始制作的需求单，无法恢复。整批成功或整批不动，报错同撤回。"""

        await service.delete(principal, body.ids)
        return Response(status_code=204)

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
        body: TaskSaveIn,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """下单人整体替换草稿内容；提交后不能再改。

        ``expectedUpdatedAt`` 原样回传调用方读到的 ``updatedAt``；草稿在此之后已被保存过时不写入，答 409
        （``code`` 为 ``task_draft_changed``），重新读取后再保存。``referenceUrls`` 里与已有参考项的原链接或
        转存后地址相同的，原样保留，不会重新转存。"""

        task = await service.update(
            principal, task_id, body.to_draft(), expected_updated_at=body.expected_updated_at
        )
        return await envelope(task)

    @router.post("/{task_id}/submit", response_model=TaskEnvelope)
    async def submit_task(
        task_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """下单人提交草稿：带出各款品牌、CT 与封面，生成标题。内容不齐全、款号不在商品库里、颜色不对、商品
        颜色或资料读不到答 422，仍是草稿。"""

        return await envelope(await service.submit(principal, task_id))

    @router.post("/{task_id}/claim", response_model=TaskEnvelope)
    async def claim_task(
        task_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """认领待认领的需求单，成为唯一的制作人；自己提交的单也可以认领。"""

        return await envelope(await service.claim(principal, task_id))

    @router.post("/{task_id}/unclaim", response_model=TaskEnvelope)
    async def unclaim_task(
        task_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """制作人放弃认领进行中的需求单：回到待认领，制作人与认领时间清空。
        已挂到该单的对话与生成记录保留，不解除关联；已开始制作的仍算开始过，下单人不能撤回或删除。"""

        return await envelope(await service.unclaim(principal, task_id))

    @router.post("/{task_id}/deliver", response_model=TaskEnvelope)
    async def deliver_task(
        task_id: uuid.UUID,
        body: TaskDeliverIn,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """制作人交付进行中的需求单，需求单变为待验收，这次交付记为新的一版。

        一次交付一个视频。版本号是该单已有的最大版本号加 1，已撤回的版本也占号；视频文件名为
        ``{需求单标题}_V{版本号}`` 加原文件的扩展名。视频须是调用者本人上传的视频（先经 ``/uploads`` 直传并
        确认），否则答 422；地址与大小取上传台账里的。没有配置对象存储时答 409。已验收的需求单不能再交付。"""

        return await envelope(await service.deliver(principal, task_id, body.choice()))

    @router.post("/{task_id}/accept", response_model=TaskEnvelope)
    async def accept_task(
        task_id: uuid.UUID,
        body: TaskDeliveryVersionIn,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """下单人验收通过：需求单由待验收变为已验收，待验收的那一版记为验收通过。

        待验收的那一版是此时版本号最大的一版。``expectedVersion`` 是调用方看到的待验收版本号；待验收的
        已不是这一版时不验收，答 409（``code`` 为 ``task_delivery_changed``）。已验收是终态，之后不能再交付、
        撤回交付、验收或提修改意见；只有验收通过的版本可以发布。"""

        task = await service.accept(principal, task_id, expected_version=body.expected_version)
        return await envelope(task)

    @router.post("/{task_id}/request-changes", response_model=TaskEnvelope)
    async def request_task_changes(
        task_id: uuid.UUID,
        body: TaskRequestChangesIn,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """下单人对待验收的那一版提修改意见：需求单回到进行中，这一版记下意见，制作人再交付即下一版。

        ``expectedVersion`` 是调用方看到的待验收版本号；待验收的已不是这一版时不记意见，答 409（``code`` 为
        ``task_delivery_changed``）。意见去掉首尾空白后为空或超过 2000 个字答 422。版本与意见只增不删。"""

        task = await service.request_changes(
            principal, task_id, body.feedback, expected_version=body.expected_version
        )
        return await envelope(task)

    @router.post("/{task_id}/withdraw-delivery", response_model=TaskEnvelope)
    async def withdraw_task_delivery(
        task_id: uuid.UUID,
        body: TaskDeliveryVersionIn,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """制作人撤回还没被处理的那一版：待验收的需求单回到进行中，这一版保留并记为已撤回，再交付时版本号
        接着往后排。

        ``expectedVersion`` 是调用方看到的待验收版本号；待验收的已不是这一版时不撤回，答 409（``code`` 为
        ``task_delivery_changed``）。这一版的视频正在发布、已排期或已发布时答 409；发布失败或没有发布记录的
        不影响。"""

        task = await service.withdraw_delivery(
            principal, task_id, expected_version=body.expected_version
        )
        return await envelope(task)

    @router.post("/{task_id}/references/{reference_id}/retry", response_model=TaskEnvelope)
    async def retry_task_reference(
        task_id: uuid.UUID,
        reference_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """下单人或制作人重试一条转存失败的参考视频：这一条回到 ``pending`` 并重新排进转存队列。

        看不到需求单或单上没有这一条答 404；不是下单人或制作人答 403；没有配置参考视频转存答 409
        （``code`` 为 ``task_references_unconfigured``）；这一条不是 ``failed`` 答 409。"""

        return await envelope(await service.retry_reference(principal, task_id, reference_id))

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

    @router.put("/{task_id}/references", response_model=TaskEnvelope)
    async def replace_task_references(
        task_id: uuid.UUID,
        body: TaskReferencesIn,
        principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> TaskEnvelope:
        """制作人在进行中整组替换参考视频，可以加、删、换顺序或清空，规则同保存草稿：给出的地址是某一条的
        原链接或转存后的地址时保留那一条，不重新转存；新的 TikTok / Instagram 视频链接排队转存。"""

        return await envelope(
            await service.replace_references(principal, task_id, body.reference_urls)
        )

    return router


__all__ = ["create_tasks_router"]
