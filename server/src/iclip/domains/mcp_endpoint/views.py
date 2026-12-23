"""MCP 卡片的视图：卡片要呈现的完整数据，及由需求单构建视图的函数。

视图沿用工具输出的字段与中文标签，另带图片、参考项状态、交付人等只给卡片的数据；不含任何记录的 UUID，
卡片按编号寻址。业务工具挂在 ``_meta.view`` 的视图与仅供卡片调用的视图工具，都出自这里的同一组函数。
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel

from iclip.common.colors import ANY_COLOR, same_color
from iclip.domains.identity.public import Principal, UserProfile
from iclip.domains.mcp_endpoint.tool_schemas import (
    BusinessLineLabel,
    DeliveryLabel,
    DeliveryOut,
    MethodLabel,
    ProductOut,
    TaskHead,
    TaskItem,
)
from iclip.domains.mcp_endpoint.tool_views import (
    brand_name,
    business_line_label,
    ct_code,
    delivery_out,
    delivery_type_label,
    head,
    pending_version,
    production_method_label,
    products_out,
    task_item,
)
from iclip.domains.tasks.public import (
    ProductFacts,
    ReferenceStatus,
    StyleColor,
    StyleLookup,
    Task,
    TaskEventKind,
    TaskProduct,
    TaskReference,
    can_take_back,
    task_events,
)

_StyleColorsOf = Mapping[str, tuple[StyleColor, ...] | None]
"""按款号的商品库颜色；读不到为 ``None``。"""


class StyleColorView(BaseModel):
    color: str
    image_url: str


class StyleView(BaseModel):
    style_no: str
    brand: str | None
    ct: str | None
    # 读不到时为 None，查得到但没有颜色为空列表
    colors: list[StyleColorView] | None


class ProductView(ProductOut):
    # 有上传的产品图时是全部产品图；没有时是封面一张；都没有为空
    image_urls: list[str]


class DraftProductView(ProductView):
    # 商品库此刻这款的全部颜色；读不到或这张单已不是草稿时为 None，查得到但没有颜色为空列表
    colors: list[StyleColorView] | None


class ReferenceView(BaseModel):
    url: str
    source_url: str | None
    status: ReferenceStatus
    duration_ms: int | None
    error: str | None


class EventView(BaseModel):
    kind: TaskEventKind
    at: datetime
    user: str
    # 交付、验收、提修改意见、撤回交付所属的版本号，其余为 None
    version: int | None


class DraftView(TaskHead):
    title: str | None
    creator: str
    creator_departments: list[str]
    # 处理记录，最新的在前
    events: list[EventView]
    products: list[DraftProductView]
    delivery_type: DeliveryLabel
    production_method: MethodLabel
    business_line: BusinessLineLabel | None
    deadline: date | None
    description: str
    country: str
    platform: str | None
    duration_seconds: int | None
    references: list[ReferenceView]
    created_at: datetime


class DraftsView(BaseModel):
    drafts: list[DraftView]
    # 这一页之前的条数，第一页与按编号查询时是 0
    offset: int
    # 取上一页的游标；上一页是第一页、没有上一页或按编号查询时为 None
    previous_cursor: str | None
    # 按编号查询时、没有下一页时为 None
    next_cursor: str | None
    # 当前账号能否修改、删除与提交草稿
    can_write: bool
    generated_at: datetime


class TaskRowView(TaskItem):
    # 第一款的封面
    cover_url: str | None
    business_line: BusinessLineLabel | None
    country: str
    platform: str | None
    # 最近一次交付的版本号，撤回的也算；没有交付过为 None
    latest_version: int | None
    # free 此刻能撤回、删除，locked 已经开始制作、不能再撤回；已交付的，或当前账号不是下单人、不能写时为 None
    take_back: Literal["free", "locked"] | None


class TaskListView(BaseModel):
    account: str
    tasks: list[TaskRowView]
    # 这一页之前的条数，第一页是 0
    offset: int
    # 取上一页的游标；上一页是第一页或没有上一页时为 None
    previous_cursor: str | None
    next_cursor: str | None
    generated_at: datetime


class DeliveryView(DeliveryOut):
    producer: str
    # 这一版得到结论（验收、提修改意见、撤回）的时刻；没有结论为 None
    resolved_at: datetime | None


class TaskDetailView(TaskHead):
    title: str | None
    creator: str
    creator_departments: list[str]
    producer: str | None
    products: list[ProductView]
    delivery_type: DeliveryLabel
    production_method: MethodLabel
    business_line: BusinessLineLabel | None
    deadline: date | None
    description: str
    country: str
    platform: str | None
    duration_seconds: int | None
    references: list[ReferenceView]
    version: int | None
    deliveries: list[DeliveryView]
    created_at: datetime
    submitted_at: datetime | None
    claimed_at: datetime | None
    started_at: datetime | None
    # 处理记录，最新的在前
    events: list[EventView]
    # 当前账号此刻能否撤回或删除这张单
    can_take_back: bool
    # 当前账号能否对这张单验收与提修改意见（有写权限且担任这两个操作的角色），与当前状态、交付版本无关
    can_resolve: bool
    generated_at: datetime


def shown_names(people: Mapping[uuid.UUID, UserProfile]) -> dict[uuid.UUID, str]:
    return {user_id: profile.display_name for user_id, profile in people.items()}


def _events(task: Task, people: Mapping[uuid.UUID, UserProfile]) -> list[EventView]:
    return [
        EventView(
            kind=event.kind,
            at=event.at,
            user=people[event.user_id].display_name,
            version=event.version,
        )
        for event in task_events(task)
    ]


def _color_views(colors: Sequence[StyleColor]) -> list[StyleColorView]:
    return [StyleColorView(color=color.name, image_url=color.image_url) for color in colors]


def style_view(found: StyleLookup) -> StyleView:
    return StyleView(
        style_no=found.style_no,
        brand=brand_name(found.brand),
        ct=ct_code(found.ct),
        colors=None if found.colors is None else _color_views(found.colors),
    )


def _stored_images(product: TaskProduct) -> list[str]:
    """已提交的单：提交时存下的产品图，没有时用转存的封面。"""

    if product.image_urls:
        return list(product.image_urls)
    return [] if product.cover_url is None else [product.cover_url]


def _draft_images(product: TaskProduct, colors: Sequence[StyleColor] | None) -> list[str]:
    """草稿：有产品图用产品图；没有时取商品库此刻所选颜色的图，「不限颜色」取这款的第一张图。"""

    if product.image_urls:
        return list(product.image_urls)
    if not colors:
        return []
    if same_color(product.color, ANY_COLOR):
        return [colors[0].image_url]
    for color in colors:
        if same_color(product.color, color.name):
            return [color.image_url]
    return []


def _reference(reference: TaskReference) -> ReferenceView:
    return ReferenceView(
        url=reference.shown_url,
        source_url=reference.source_url,
        status=reference.status,
        duration_ms=reference.duration_ms,
        error=reference.error,
    )


def _draft_products(
    task: Task, facts: Mapping[str, ProductFacts], colors: _StyleColorsOf
) -> list[DraftProductView]:
    drafted = task.status == "draft"
    views: list[DraftProductView] = []
    for product, out in zip(task.products, products_out(task, facts), strict=True):
        found = colors[product.style_no] if drafted else None
        views.append(
            DraftProductView(
                **out.model_dump(),
                image_urls=_draft_images(product, found) if drafted else _stored_images(product),
                colors=None if found is None else _color_views(found),
            )
        )
    return views


def drafts_view(
    found: Sequence[Task],
    facts: Mapping[str, ProductFacts],
    colors: _StyleColorsOf,
    *,
    offset: int,
    previous_cursor: str | None,
    next_cursor: str | None,
    people: Mapping[uuid.UUID, UserProfile],
    can_write: bool,
    generated_at: datetime,
) -> DraftsView:
    """``facts`` 与 ``colors`` 须含其中草稿的全部款号；已提交的单用提交时存下的资料，不查商品库。
    ``people`` 须含单里出现的所有人（见 ``TaskService.people``）。"""

    return DraftsView(
        drafts=[
            DraftView(
                **head(task),
                title=task.title,
                creator=people[task.creator_user_id].display_name,
                creator_departments=list(people[task.creator_user_id].departments),
                events=_events(task, people),
                products=_draft_products(task, facts, colors),
                delivery_type=delivery_type_label(task),
                production_method=production_method_label(task),
                business_line=business_line_label(task),
                deadline=task.deadline,
                description=task.description,
                country=task.country,
                platform=task.platform,
                duration_seconds=task.duration_seconds,
                references=[_reference(reference) for reference in task.references],
                created_at=task.created_at,
            )
            for task in found
        ],
        offset=offset,
        previous_cursor=previous_cursor,
        next_cursor=next_cursor,
        can_write=can_write,
        generated_at=generated_at,
    )


def _take_back(task: Task, caller: Principal) -> Literal["free", "locked"] | None:
    if task.creator_user_id != caller.user_id or not caller.has("tasks:write"):
        return None
    if task.status not in ("submitted", "producing"):
        return None
    return "free" if can_take_back(task, caller.user_id) else "locked"


def task_list_view(
    caller: Principal,
    tasks: Sequence[Task],
    people: Mapping[uuid.UUID, UserProfile],
    *,
    offset: int,
    previous_cursor: str | None,
    next_cursor: str | None,
    generated_at: datetime,
) -> TaskListView:
    """``caller`` 的一页已提交的单；``people`` 须含调用者与各单的下单人、制作人。"""

    names = shown_names(people)
    return TaskListView(
        account=names[caller.user_id],
        tasks=[
            TaskRowView(
                **task_item(task, names).model_dump(),
                cover_url=task.products[0].shown_cover,
                business_line=business_line_label(task),
                country=task.country,
                platform=task.platform,
                latest_version=task.deliveries[-1].version if task.deliveries else None,
                take_back=_take_back(task, caller),
            )
            for task in tasks
        ],
        offset=offset,
        previous_cursor=previous_cursor,
        next_cursor=next_cursor,
        generated_at=generated_at,
    )


def task_detail_view(
    task: Task,
    people: Mapping[uuid.UUID, UserProfile],
    *,
    can_take_back: bool,
    can_resolve: bool,
    generated_at: datetime,
) -> TaskDetailView:
    """一张已提交的单；``people`` 须含单里出现的所有人（见 ``TaskService.people``）。"""

    names = shown_names(people)
    return TaskDetailView(
        **head(task),
        title=task.title,
        creator=names[task.creator_user_id],
        creator_departments=list(people[task.creator_user_id].departments),
        producer=None if task.producer_user_id is None else names[task.producer_user_id],
        products=[
            ProductView(**out.model_dump(), image_urls=_stored_images(product))
            for product, out in zip(task.products, products_out(task, {}), strict=True)
        ],
        delivery_type=delivery_type_label(task),
        production_method=production_method_label(task),
        business_line=business_line_label(task),
        deadline=task.deadline,
        description=task.description,
        country=task.country,
        platform=task.platform,
        duration_seconds=task.duration_seconds,
        references=[_reference(reference) for reference in task.references],
        version=pending_version(task),
        deliveries=[
            DeliveryView(
                **delivery_out(task, delivery).model_dump(),
                producer=names[delivery.producer_user_id],
                resolved_at=delivery.resolved_at,
            )
            for delivery in task.deliveries
        ],
        created_at=task.created_at,
        submitted_at=task.submitted_at,
        claimed_at=task.claimed_at,
        started_at=task.started_at,
        events=_events(task, people),
        can_take_back=can_take_back,
        can_resolve=can_resolve,
        generated_at=generated_at,
    )


__all__ = [
    "DraftsView",
    "StyleView",
    "TaskDetailView",
    "TaskListView",
    "drafts_view",
    "shown_names",
    "style_view",
    "task_detail_view",
    "task_list_view",
]
