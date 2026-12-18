from __future__ import annotations

import dataclasses
import uuid
from collections.abc import Awaitable, Callable, Collection, Generator, Mapping
from contextlib import contextmanager
from datetime import date
from typing import Any, Final, Literal

from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.settings import AuthSettings
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import ValidationError

from iclip.common.errors import DomainError, validation_error_detail
from iclip.domains.identity.public import Principal
from iclip.domains.mcp_endpoint.schemas import (
    CreatedTask,
    NewProduct,
    OwnTasks,
    TaskDeliveryDetail,
    TaskDeliveryVideoDetail,
    TaskDetail,
    TaskProductDetail,
    TaskSummary,
)
from iclip.domains.mcp_endpoint.service import AuthorizationServer, PrincipalOf
from iclip.domains.tasks.public import (
    DeliveryOutcome,
    DeliveryType,
    ProductionMethod,
    Task,
    TaskDelivery,
    TaskDraftIn,
    TaskFilter,
    TaskService,
    TaskStage,
    TaskStatus,
)

_TOOL_PERMISSIONS: Final = frozenset({"tasks:read", "tasks:write"})

_LIST_LIMIT: Final = 50

_NO_READ: Final = "当前账号没有查看需求单的权限"
_NO_WRITE: Final = "当前账号是查看者，不能创建需求单，请联系管理员调整角色"

_STATUS_LABELS: Final[Mapping[TaskStatus, str]] = {
    "draft": "草稿",
    "submitted": "待认领",
    "producing": "进行中",
    "delivered": "已交付",
    "accepted": "已验收",
    "withdrawn": "已撤回",
}

_STAGE_LABELS: Final[Mapping[TaskStage, str]] = {
    "draft": "草稿",
    "submitted": "待认领",
    "producing": "进行中",
    "changes_requested": "待修改",
    "delivery_withdrawn": "待重交",
    "delivered": "已交付",
    "accepted": "已验收",
    "published": "已发布",
    "withdrawn": "已撤回",
}

_PENDING_LABEL: Final = "待验收"
_OUTCOME_LABELS: Final[Mapping[DeliveryOutcome, str]] = {
    "accepted": "已验收",
    "changes_requested": "有修改意见",
    "withdrawn": "已撤回",
}

DeliveryLabel = Literal["成片", "素材", "混剪", "二次剪辑"]
MethodLabel = Literal["AI", "实拍"]

_DELIVERY_TYPE_LABELS: Final[Mapping[DeliveryType, DeliveryLabel]] = {
    "finished_video": "成片",
    "raw_footage": "素材",
    "remix": "混剪",
    "re_edit": "二次剪辑",
}
_DELIVERY_TYPES: Final[Mapping[DeliveryLabel, DeliveryType]] = {
    label: code for code, label in _DELIVERY_TYPE_LABELS.items()
}

_PRODUCTION_METHOD_LABELS: Final[Mapping[ProductionMethod, MethodLabel]] = {
    "ai": "AI",
    "live": "实拍",
}
_PRODUCTION_METHODS: Final[Mapping[MethodLabel, ProductionMethod]] = {
    label: code for code, label in _PRODUCTION_METHOD_LABELS.items()
}

DisplayNames = Callable[[Collection[uuid.UUID]], Awaitable[Mapping[uuid.UUID, str]]]


def _delivery_detail(task: Task, delivery: TaskDelivery) -> TaskDeliveryDetail:
    pending = task.pending_delivery
    video = delivery.video
    if delivery.outcome is not None:
        outcome: str | None = _OUTCOME_LABELS[delivery.outcome]
    elif pending is not None and pending.id == delivery.id:
        outcome = _PENDING_LABEL
    else:
        outcome = None
    return TaskDeliveryDetail(
        version=delivery.version,
        delivered_at=delivery.delivered_at,
        delivery_url=delivery.url,
        video=None
        if video is None
        else TaskDeliveryVideoDetail(
            file_name=video.file_name,
            url=video.url,
            size_bytes=video.size_bytes,
            duration_ms=video.duration_ms,
        ),
        outcome=outcome,
        feedback=delivery.feedback,
    )


@contextmanager
def _domain_errors() -> Generator[None]:
    # 库把 ToolError 以外的异常都当崩溃，客户端只看到一句通用的话；业务报错要原文交给客户端。
    try:
        yield
    except DomainError as exc:
        raise ToolError(str(exc)) from exc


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
        状态（status：草稿、待认领、进行中、已交付、已验收、已撤回）与细分状态（stage：进行中的单最新一版被提修改意见为
        待修改、被撤回为待重交，已验收的单视频已发布为已发布，其余与 status 相同）、期望交付日（deadline，没填为空）
        和创建时间。"""

        with _domain_errors():
            principal = await caller()
            if not principal.has("tasks:read"):
                raise ToolError(_NO_READ)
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
                    stage=_STAGE_LABELS[task.stage],
                    deadline=task.deadline,
                    created_at=task.created_at,
                )
                for task in page.items
            ],
        )

    @server.tool()
    async def create_task(
        products: list[NewProduct],
        delivery_type: DeliveryLabel,
        deadline: date | None = None,
        description: str = "",
        production_method: MethodLabel = "AI",
        country: str | None = None,
        platform: str | None = None,
        duration_seconds: int | None = None,
        reference_urls: list[str] | None = None,
    ) -> CreatedTask:
        """以当前账号新建一张需求单并直接提交，提交后状态为「待认领」，等待制作人认领。

        参数：
        - products：必填，需求涉及的商品，1～20 款，同一张单里款号不能重复。每款给 style_no（款号，最长 64 个
          字符，系统去掉首尾空格并转为大写，不要求商品库里已有）和 color（颜色，必填，须是这款商品在商品库里
          的颜色之一，不分大小写；用户明确不限颜色时填「不限颜色」；商品库里查不到这款的颜色时只能填「不限
          颜色」）。颜色不对时报错会列出这款的可选颜色，按其中一个重新提交。
        - delivery_type：必填，交付类型，可选「成片」「素材」「混剪」「二次剪辑」。
        - deadline：必填，期望交付日，格式 YYYY-MM-DD，不能早于 UTC+8 的今天。
        - description：必填，需求描述，最长 4000 个字符。
        - production_method：制作方式，可选「AI」「实拍」，默认「AI」。
        - country：投放国家的两位大写字母代码，如 US、GB，默认 US。
        - platform：投放平台，如 TikTok，最长 60 个字符，不填为空。
        - duration_seconds：期望时长（秒），3～50 的整数，不填为空。
        - reference_urls：参考链接，最多 16 个 http:// 或 https:// 地址，重复的只保留一个。

        品牌、CT、商品封面、编号和标题由系统在提交时带出，不用填写；暂不支持上传产品图。

        返回新需求单的 id、编号（number）、标题（title）和状态（status，固定为「待认领」）。"""

        with _domain_errors():
            principal = await caller()
            if not principal.has("tasks:write"):
                raise ToolError(_NO_WRITE)
            # 不在这里重复长度、数量与格式规则：交给 HTTP 建单用的同一个入参模型校验。
            fields: dict[str, Any] = {
                "products": [product.model_dump() for product in products],
                "delivery_type": _DELIVERY_TYPES[delivery_type],
                "production_method": _PRODUCTION_METHODS[production_method],
                "deadline": deadline,
                "description": description,
                "platform": platform,
                "duration_seconds": duration_seconds,
            }
            if country is not None:
                fields["country"] = country
            if reference_urls is not None:
                fields["reference_urls"] = reference_urls
            try:
                draft = TaskDraftIn.model_validate(fields).to_draft()
            except ValidationError as exc:
                raise ToolError(validation_error_detail(exc.errors())) from exc
            task, _ = await tasks.create(principal, draft, task_id=uuid.uuid4(), submit=True)
        # 这里是直接提交，提交时生成了标题
        title = task.title
        assert title is not None
        return CreatedTask(
            id=task.id, number=task.number, title=title, status=_STATUS_LABELS[task.status]
        )

    @server.tool()
    async def get_task(number: int) -> TaskDetail:
        """按编号查看当前账号创建的一张需求单，草稿也能查看；别人创建的单按不存在处理。

        number 是需求单编号，不带 # 的整数，例如 10023。

        返回 id、编号（number）、标题（title，提交时生成，草稿为空）、状态（status：草稿、待认领、进行中、已交付、
        已验收、已撤回）与细分状态（stage：进行中的单最新一版被提修改意见为待修改、被撤回为待重交，已验收的单视频
        已发布为已发布，其余与 status 相同）、下单人（creator）与制作人（producer，未认领为空）的显示名；各款商品（products）的
        款号、颜色、品牌名（brand）与 CT 名（ct），这两项提交时带出，查不到或草稿为空；交付类型（成片、素材、
        混剪、二次剪辑）、制作方式（AI、实拍）、期望交付日（deadline）、需求描述、国家、平台、时长（秒）、
        参考链接（reference_urls，TikTok 与 Instagram 的视频转存完成后是可直接下载的视频地址）；各版交付（deliveries，按版本号从小到大，没交付过为空列表），每版有版本号（version）、交付
        时间（delivered_at）、交付链接（delivery_url，没填为空）、视频（video，没传视频为空）的文件名
        （file_name，由需求单标题加版本号生成）、地址（url）、大小（size_bytes，字节）与时长（duration_ms，
        毫秒，没有记录为空）、结论（outcome：待验收、已验收、有修改意见、已撤回，没有结论为空）与修改意见
        （feedback，只在有修改意见时有）；以及创建、提交、认领的时间（未发生为空）。"""

        with _domain_errors():
            principal = await caller()
            if not principal.has("tasks:read"):
                raise ToolError(_NO_READ)
            task = await tasks.own_by_number(principal, number)
            people = [task.creator_user_id]
            if task.producer_user_id is not None:
                people.append(task.producer_user_id)
            names = await display_names(people)
        return TaskDetail(
            id=task.id,
            number=task.number,
            title=task.title,
            status=_STATUS_LABELS[task.status],
            stage=_STAGE_LABELS[task.stage],
            creator=names[task.creator_user_id],
            producer=None if task.producer_user_id is None else names[task.producer_user_id],
            products=[
                TaskProductDetail(
                    style_no=product.style_no,
                    color=product.color,
                    brand=None if product.brand is None else product.brand.name,
                    ct=None if product.ct is None else product.ct.name,
                )
                for product in task.products
            ],
            delivery_type=_DELIVERY_TYPE_LABELS[task.delivery_type],
            production_method=_PRODUCTION_METHOD_LABELS[task.production_method],
            deadline=task.deadline,
            description=task.description,
            country=task.country,
            platform=task.platform,
            duration_seconds=task.duration_seconds,
            reference_urls=list(task.reference_urls),
            deliveries=[_delivery_detail(task, delivery) for delivery in task.deliveries],
            created_at=task.created_at,
            submitted_at=task.submitted_at,
            claimed_at=task.claimed_at,
        )

    return server


__all__ = ["DisplayNames", "build_mcp_server"]
