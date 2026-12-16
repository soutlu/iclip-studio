from __future__ import annotations

import uuid
from collections.abc import Mapping
from datetime import date, datetime
from typing import Annotated, Final, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator
from pydantic.alias_generators import to_camel

from iclip.common.urls import is_http_url
from iclip.domains.identity.public import UserProfile
from iclip.domains.tasks.models import (
    DeliveryType,
    ProductDraft,
    ProductionMethod,
    Task,
    TaskDraft,
    TaskEventKind,
    TaskProduct,
    TaskStatus,
    task_events,
)

MAX_PRODUCTS: Final = 20
MAX_STYLE_NO_CHARS: Final = 64
MAX_COLOR_CHARS: Final = 50
MAX_DESCRIPTION_CHARS: Final = 4000
MAX_PLATFORM_CHARS: Final = 60
MAX_URLS: Final = 16
MAX_URL_CHARS: Final = 2000
MIN_DURATION_SECONDS: Final = 3
MAX_DURATION_SECONDS: Final = 50
DEFAULT_COUNTRY: Final = "US"

TaskScope = Literal["all", "mine", "claimed", "queue", "drafts", "deliveries"]

TaskSort = Literal["new", "old", "due"]

ListedStatus = Literal["submitted", "producing", "delivered", "withdrawn"]
"""列表按状态筛选时可选的状态；草稿只在「草稿箱」范围里出现。"""


class CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel, populate_by_name=True, extra="forbid", frozen=True
    )


def _http_urls(urls: list[str]) -> list[str]:
    """去首尾空格、按首次出现去重；只接受 http / https，去重后最多 ``MAX_URLS`` 条。"""

    cleaned = list(dict.fromkeys(url.strip() for url in urls))
    for index, url in enumerate(cleaned):
        if len(url) > MAX_URL_CHARS or not is_http_url(url):
            raise ValueError(f"[{index}] 必须是 http:// 或 https:// 地址")
    if len(cleaned) > MAX_URLS:
        raise ValueError(f"最多 {MAX_URLS} 个地址")
    return cleaned


class TaskProductIn(CamelModel):
    """一款商品。款号去首尾空格并转大写；颜色提交前可以先空着。"""

    style_no: str
    color: Annotated[str, Field(max_length=MAX_COLOR_CHARS)] = ""
    image_urls: list[str] = Field(default_factory=list)

    _check_images = field_validator("image_urls")(_http_urls)

    @field_validator("style_no")
    @classmethod
    def normalize_style_no(cls, value: str) -> str:
        style_no = value.strip().upper()
        if not style_no:
            raise ValueError("商品款号不能为空")
        if len(style_no) > MAX_STYLE_NO_CHARS:
            raise ValueError(f"商品款号最长 {MAX_STYLE_NO_CHARS} 个字符")
        return style_no

    @field_validator("color")
    @classmethod
    def strip_color(cls, value: str) -> str:
        return value.strip()


class TaskDraftIn(CamelModel):
    """需求单的全部内容，存草稿与整体保存都用它；提交时另查颜色、描述与期望交付日是否齐全。"""

    products: Annotated[list[TaskProductIn], Field(min_length=1, max_length=MAX_PRODUCTS)]
    delivery_type: DeliveryType
    production_method: ProductionMethod
    deadline: date | None = None
    description: Annotated[str, Field(max_length=MAX_DESCRIPTION_CHARS)] = ""
    country: str = DEFAULT_COUNTRY
    platform: Annotated[str | None, Field(max_length=MAX_PLATFORM_CHARS)] = None
    duration_seconds: Annotated[
        int | None, Field(ge=MIN_DURATION_SECONDS, le=MAX_DURATION_SECONDS)
    ] = None
    reference_urls: list[str] = Field(default_factory=list)

    _check_references = field_validator("reference_urls")(_http_urls)

    @field_validator("products")
    @classmethod
    def unique_style_nos(cls, products: list[TaskProductIn]) -> list[TaskProductIn]:
        style_nos = [product.style_no for product in products]
        if len(set(style_nos)) != len(style_nos):
            raise ValueError("同一张需求单里的商品款号不能重复")
        return products

    @field_validator("description")
    @classmethod
    def strip_description(cls, value: str) -> str:
        return value.strip()

    @field_validator("country")
    @classmethod
    def two_letter_country(cls, value: str) -> str:
        country = value.strip()
        if len(country) != 2 or not ("A" <= country[0] <= "Z" and "A" <= country[1] <= "Z"):
            raise ValueError("国家须为两位大写字母代码")
        return country

    @field_validator("platform")
    @classmethod
    def blank_platform_is_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip() or None

    def to_draft(self) -> TaskDraft:
        return TaskDraft(
            products=tuple(
                ProductDraft(
                    style_no=product.style_no,
                    color=product.color,
                    image_urls=tuple(product.image_urls),
                )
                for product in self.products
            ),
            delivery_type=self.delivery_type,
            production_method=self.production_method,
            deadline=self.deadline,
            description=self.description,
            country=self.country,
            platform=self.platform,
            duration_seconds=self.duration_seconds,
            reference_urls=tuple(self.reference_urls),
        )


class TaskCreateIn(TaskDraftIn):
    """建一张需求单。

    ``id`` 由调用方生成，重发同一个 id 不会多出第二张单。``submit`` 为真时建完直接提交；``userName``
    只在持有代人权限的 API Key 下生效。
    """

    id: uuid.UUID
    submit: bool = False
    user_name: str | None = None


class TaskDeliverIn(CamelModel):
    delivery_url: str

    @field_validator("delivery_url")
    @classmethod
    def http_only(cls, value: str) -> str:
        return _http_urls([value])[0]


class TaskImagesIn(CamelModel):
    """一款商品的全部产品图，整组替换；可以为空。"""

    image_urls: list[str]

    _check_images = field_validator("image_urls")(_http_urls)


class TaskUserOut(CamelModel):
    id: uuid.UUID
    name: str
    avatar_url: str | None
    departments: list[str]


class TaskBrandOut(CamelModel):
    id: int
    name: str


class TaskCtOut(CamelModel):
    code: str
    name: str


class TaskProductOut(CamelModel):
    """``coverUrl``：第一张产品图；没有产品图时取提交时从商品图库转存的封面；都没有为空。"""

    style_no: str
    color: str
    image_urls: list[str]
    brand: TaskBrandOut | None
    ct: TaskCtOut | None
    cover_url: str | None


class TaskEventOut(CamelModel):
    kind: TaskEventKind
    at: datetime
    user: TaskUserOut


class TaskOut(CamelModel):
    """一张需求单。``title`` 在提交时生成，草稿为空；``events`` 是处理记录，最新的在前。"""

    id: uuid.UUID
    number: int
    title: str | None
    status: TaskStatus
    creator: TaskUserOut
    producer: TaskUserOut | None
    products: list[TaskProductOut]
    delivery_type: DeliveryType
    production_method: ProductionMethod
    deadline: date | None
    description: str
    country: str
    platform: str | None
    duration_seconds: int | None
    reference_urls: list[str]
    delivery_url: str | None
    created_at: datetime
    updated_at: datetime
    submitted_at: datetime | None
    claimed_at: datetime | None
    delivered_at: datetime | None
    withdrawn_at: datetime | None
    events: list[TaskEventOut]


class TaskEnvelope(CamelModel):
    task: TaskOut


class TaskListOut(CamelModel):
    """一页需求单；``nextCursor`` 为空即没有更多。按 ``ids`` 取时不分页，``nextCursor`` 恒为空。"""

    items: list[TaskOut]
    next_cursor: str | None


class TaskCountsOut(CamelModel):
    """各范围的需求单数，不受筛选与搜索影响。"""

    all: int
    mine: int
    claimed: int
    queue: int
    drafts: int
    deliveries: int


class TaskFilterOptionsOut(CamelModel):
    """某个范围内出现过的品牌、CT 与下单人。"""

    brands: list[TaskBrandOut]
    cts: list[TaskCtOut]
    requesters: list[TaskUserOut]


def user_out(profile: UserProfile) -> TaskUserOut:
    return TaskUserOut(
        id=profile.id,
        name=profile.display_name,
        avatar_url=profile.avatar_url,
        departments=list(profile.departments),
    )


def _product_out(product: TaskProduct) -> TaskProductOut:
    return TaskProductOut(
        style_no=product.style_no,
        color=product.color,
        image_urls=list(product.image_urls),
        brand=None
        if product.brand is None
        else TaskBrandOut(id=product.brand.id, name=product.brand.name),
        ct=None if product.ct is None else TaskCtOut(code=product.ct.code, name=product.ct.name),
        cover_url=product.shown_cover,
    )


def task_out(task: Task, people: Mapping[uuid.UUID, UserProfile]) -> TaskOut:
    """``people`` 须含下单人与制作人（见 ``TaskService.people``）。"""

    return TaskOut(
        id=task.id,
        number=task.number,
        title=task.title,
        status=task.status,
        creator=user_out(people[task.creator_user_id]),
        producer=None if task.producer_user_id is None else user_out(people[task.producer_user_id]),
        products=[_product_out(product) for product in task.products],
        delivery_type=task.delivery_type,
        production_method=task.production_method,
        deadline=task.deadline,
        description=task.description,
        country=task.country,
        platform=task.platform,
        duration_seconds=task.duration_seconds,
        reference_urls=list(task.reference_urls),
        delivery_url=task.delivery_url,
        created_at=task.created_at,
        updated_at=task.updated_at,
        submitted_at=task.submitted_at,
        claimed_at=task.claimed_at,
        delivered_at=task.delivered_at,
        withdrawn_at=task.withdrawn_at,
        events=[
            TaskEventOut(kind=event.kind, at=event.at, user=user_out(people[event.user_id]))
            for event in task_events(task)
        ],
    )


__all__ = [
    "DEFAULT_COUNTRY",
    "MAX_COLOR_CHARS",
    "MAX_DESCRIPTION_CHARS",
    "MAX_DURATION_SECONDS",
    "MAX_PLATFORM_CHARS",
    "MAX_PRODUCTS",
    "MAX_STYLE_NO_CHARS",
    "MAX_URLS",
    "MIN_DURATION_SECONDS",
    "ListedStatus",
    "TaskBrandOut",
    "TaskCountsOut",
    "TaskCreateIn",
    "TaskCtOut",
    "TaskDeliverIn",
    "TaskDraftIn",
    "TaskEnvelope",
    "TaskEventOut",
    "TaskFilterOptionsOut",
    "TaskImagesIn",
    "TaskListOut",
    "TaskOut",
    "TaskProductIn",
    "TaskProductOut",
    "TaskScope",
    "TaskSort",
    "TaskUserOut",
    "task_out",
    "user_out",
]
