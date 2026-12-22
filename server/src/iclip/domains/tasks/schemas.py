from __future__ import annotations

import uuid
from collections.abc import Mapping
from datetime import date, datetime
from typing import Annotated, Final, Literal, get_args

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic.alias_generators import to_camel

from iclip.common.time import UtcDatetime
from iclip.common.urls import is_http_url
from iclip.domains.identity.public import UserProfile
from iclip.domains.tasks.models import (
    BusinessLine,
    DeliveryOutcome,
    DeliveryType,
    DeliveryVideoChoice,
    ProductDraft,
    ProductionMethod,
    ReferenceStatus,
    Task,
    TaskDelivery,
    TaskDraft,
    TaskEventKind,
    TaskProduct,
    TaskStage,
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
MAX_FEEDBACK_CHARS: Final = 2000
MAX_BATCH: Final = 20
"""一次批量起草、提交、撤回、删除或按编号查看的需求单张数上限。"""
MAX_FILE_NAME_CHARS: Final = 255
# 时长列是 integer
MAX_DURATION_MS: Final = 2**31 - 1
NOTHING_DELIVERED: Final = "请上传视频或填写交付链接"

TaskScope = Literal["all", "mine", "claimed", "queue", "drafts", "deliveries", "todo", "published"]

TaskSort = Literal["new", "old", "due"]

ListedStatus = Literal["submitted", "producing", "delivered", "accepted"]
"""列表按状态筛选时可选的状态；草稿只在「草稿箱」范围里出现。"""

ListedStage = Literal[
    "submitted",
    "claimed",
    "producing",
    "changes_requested",
    "delivery_withdrawn",
    "delivered",
    "accepted",
    "published",
]
"""列表按细分状态筛选时可选的值，顺序即筛选项里的顺序。"""

LISTED_STAGES: Final[tuple[ListedStage, ...]] = get_args(ListedStage)


class CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel, populate_by_name=True, extra="forbid", frozen=True
    )


HttpUrls = Annotated[
    list[Annotated[str, Field(json_schema_extra={"maxLength": MAX_URL_CHARS})]],
    Field(json_schema_extra={"maxItems": MAX_URLS}),
]
"""一组地址。上限按去掉首尾空格、去重之后的算，由 ``_http_urls`` 检查；这里只写进合同，供前端读取。"""


def _http_urls(urls: list[str]) -> list[str]:
    """去首尾空格、按首次出现去重；只接受 http / https，去重后最多 ``MAX_URLS`` 条。"""

    cleaned = list(dict.fromkeys(url.strip() for url in urls))
    for index, url in enumerate(cleaned):
        if len(url) > MAX_URL_CHARS or not is_http_url(url):
            raise ValueError(f"[{index}] 必须是 http:// 或 https:// 地址")
    if len(cleaned) > MAX_URLS:
        raise ValueError(f"最多 {MAX_URLS} 个地址")
    return cleaned


def normalize_style_no(value: str) -> str:
    """款号去首尾空格并转大写；为空或超长抛 ``ValueError``，消息是给用户看的一句话。"""

    style_no = value.strip().upper()
    if not style_no:
        raise ValueError("商品款号不能为空")
    if len(style_no) > MAX_STYLE_NO_CHARS:
        raise ValueError(f"商品款号最长 {MAX_STYLE_NO_CHARS} 个字符")
    return style_no


class TaskProductIn(CamelModel):
    """一款商品。款号去首尾空格并转大写；颜色提交前可以先空着。"""

    style_no: Annotated[str, Field(json_schema_extra={"maxLength": MAX_STYLE_NO_CHARS})]
    color: Annotated[str, Field(max_length=MAX_COLOR_CHARS)] = ""
    image_urls: HttpUrls = Field(default_factory=list)

    _check_images = field_validator("image_urls")(_http_urls)
    _check_style_no = field_validator("style_no")(normalize_style_no)

    @field_validator("color")
    @classmethod
    def strip_color(cls, value: str) -> str:
        return value.strip()


class TaskDraftIn(CamelModel):
    """需求单的全部内容，存草稿与整体保存都用它；提交时另查颜色、业务线、描述与期望交付日是否齐全。"""

    products: Annotated[list[TaskProductIn], Field(min_length=1, max_length=MAX_PRODUCTS)]
    delivery_type: DeliveryType
    production_method: ProductionMethod
    business_line: BusinessLine | None = None
    deadline: date | None = None
    description: Annotated[str, Field(max_length=MAX_DESCRIPTION_CHARS)] = ""
    country: str = DEFAULT_COUNTRY
    platform: Annotated[str | None, Field(max_length=MAX_PLATFORM_CHARS)] = None
    duration_seconds: Annotated[
        int | None, Field(ge=MIN_DURATION_SECONDS, le=MAX_DURATION_SECONDS)
    ] = None
    reference_urls: HttpUrls = Field(default_factory=list)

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
            business_line=self.business_line,
            deadline=self.deadline,
            description=self.description,
            country=self.country,
            platform=self.platform,
            duration_seconds=self.duration_seconds,
            reference_urls=tuple(self.reference_urls),
        )


class TaskSaveIn(TaskDraftIn):
    """整体保存草稿：``expectedUpdatedAt`` 是调用方读到的这张单的 ``updatedAt``，原样回传。"""

    expected_updated_at: UtcDatetime


class TaskCreateIn(TaskDraftIn):
    """建一张需求单。

    ``id`` 由调用方生成，重发同一个 id 不会多出第二张单。``submit`` 为真时建完直接提交；``userName``
    只在持有代人权限的 API Key 下生效。
    """

    id: uuid.UUID
    submit: bool = False
    user_name: str | None = None


class TaskDeliveryVideoIn(CamelModel):
    """这一版的视频：``uploadId`` 须是调用者本人上传的视频。

    ``fileName`` 是所选文件的原名，只取扩展名，交付后的文件名按需求单标题与版本号生成；时长只用于展示，
    量不出来就不给。
    """

    upload_id: uuid.UUID
    file_name: str
    duration_ms: Annotated[int | None, Field(ge=0, le=MAX_DURATION_MS)] = None

    @field_validator("file_name")
    @classmethod
    def strip_file_name(cls, value: str) -> str:
        name = value.strip()
        if not name:
            raise ValueError("文件名不能为空")
        if len(name) > MAX_FILE_NAME_CHARS:
            raise ValueError(f"文件名最长 {MAX_FILE_NAME_CHARS} 个字符")
        return name


class TaskDeliverIn(CamelModel):
    """一版交付：至多一个视频，加可选的交付链接（放视频之外的文件）；两项至少给一项，也可以都给。
    ``deliveryUrl`` 为空串按没填处理。"""

    video: TaskDeliveryVideoIn | None = None
    delivery_url: str | None = None

    @field_validator("delivery_url")
    @classmethod
    def http_only(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        return _http_urls([value])[0]

    @model_validator(mode="after")
    def something_delivered(self) -> TaskDeliverIn:
        if self.video is None and self.delivery_url is None:
            raise ValueError(NOTHING_DELIVERED)
        return self

    def choice(self) -> DeliveryVideoChoice | None:
        video = self.video
        if video is None:
            return None
        return DeliveryVideoChoice(
            upload_id=video.upload_id, file_name=video.file_name, duration_ms=video.duration_ms
        )


class TaskDeliveryVersionIn(CamelModel):
    """验收或撤回交付：``expectedVersion`` 是调用方看到的待验收那一版的版本号。"""

    expected_version: int


class TaskRequestChangesIn(CamelModel):
    """修改意见：去掉首尾空白后不能为空，最长 2000 个字；``expectedVersion`` 是调用方看到的待验收那一版的
    版本号。"""

    expected_version: int
    feedback: Annotated[str, Field(json_schema_extra={"maxLength": MAX_FEEDBACK_CHARS})]


class TaskImagesIn(CamelModel):
    """一款商品的全部产品图，整组替换；可以为空。"""

    image_urls: HttpUrls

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
    """一条处理记录。``version`` 是交付、验收、提修改意见、撤回交付所属的版本号，其余为空。"""

    kind: TaskEventKind
    at: datetime
    user: TaskUserOut
    version: int | None


class TaskDeliveryVideoOut(CamelModel):
    """一版交付里的视频。``fileName`` 是 ``{需求单标题}_V{版本号}`` 加原文件的扩展名（转小写）；
    ``durationMs`` 是交付时前端报的，没报为空。"""

    url: str
    file_name: str
    size_bytes: int
    duration_ms: int | None


class TaskDeliveryOut(CamelModel):
    """一版交付，只增不删；发布记录与成片都按 ``id`` 认它。

    ``version`` 从 1 起逐次加 1，撤回的版本也占号；``producer`` 是交这一版的人；``url`` 是交付链接，
    ``video`` 没带视频时为空。``outcome``：``accepted`` 验收通过，``changes_requested`` 提了修改意见
    （``feedback`` 是意见），``withdrawn`` 制作人撤回；还没有结论时为空。``resolvedBy`` 与 ``resolvedAt``
    是下结论的人与时间，没有结论时为空。"""

    id: uuid.UUID
    version: int
    producer: TaskUserOut
    delivered_at: datetime
    url: str | None
    video: TaskDeliveryVideoOut | None
    outcome: DeliveryOutcome | None
    feedback: str | None
    resolved_by: TaskUserOut | None
    resolved_at: datetime | None


class TaskReferenceOut(CamelModel):
    """一条参考项。``url`` 是对外的地址：``status`` 为 ``ready`` 时是我们存储里的视频地址，其余是原链接。

    ``sourceUrl`` 是下单人给的原链接，直接上传的视频为空。``status``：``link`` 普通链接，不下载；``pending``
    正在转存；``ready`` 已转存，可以直接播放；``failed`` 转存失败，``error`` 是一句失败原因，可以重试。
    ``sizeBytes`` 与 ``durationMs`` 是转存后的文件大小与时长，不知道时为空。"""

    id: uuid.UUID
    url: str
    source_url: str | None
    status: ReferenceStatus
    size_bytes: int | None
    duration_ms: int | None
    error: str | None


class TaskOut(CamelModel):
    """一张需求单。``title`` 在提交时生成，草稿为空；``events`` 是处理记录，最新的在前。
    ``deliveries`` 是各版交付，按版本号升序，没交付过时为空；状态为 ``delivered`` 时版本号最大的那一版
    是待验收的。

    ``stage`` 是细分状态：``status`` 为 ``producing`` 时，还没开始制作为 ``claimed``，版本号最大的一版被提
    修改意见为 ``changes_requested``、被制作人撤回为 ``delivery_withdrawn``，其余为 ``producing``；
    ``status`` 为 ``accepted`` 且有一版已发布时为 ``published``；其余与 ``status`` 相同。``handler`` 是当前
    处理人：草稿与待验收是下单人，进行中（含已认领、待修改、待重交）是制作人，待认领、已验收、已发布为空。

    ``startedAt`` 是开始制作的时刻，即第一次关联对话或交付；有值的单不能撤回或删除，放弃认领后仍保留。

    ``referenceUrls`` 是各参考项对外的地址，与 ``references`` 一一对应、顺序相同；短视频平台的视频链接转存
    完成后，这里就是我们存储里的视频地址。"""

    id: uuid.UUID
    number: int
    title: str | None
    status: TaskStatus
    stage: TaskStage
    creator: TaskUserOut
    producer: TaskUserOut | None
    handler: TaskUserOut | None
    products: list[TaskProductOut]
    delivery_type: DeliveryType
    production_method: ProductionMethod
    business_line: BusinessLine | None
    deadline: date | None
    description: str
    country: str
    platform: str | None
    duration_seconds: int | None
    reference_urls: list[str]
    references: list[TaskReferenceOut]
    deliveries: list[TaskDeliveryOut]
    created_at: datetime
    updated_at: datetime
    submitted_at: datetime | None
    claimed_at: datetime | None
    started_at: datetime | None
    events: list[TaskEventOut]


class TaskEnvelope(CamelModel):
    task: TaskOut


class TaskBatchIn(CamelModel):
    """要一起撤回或删除的需求单 id，1～``MAX_BATCH`` 个不重复。"""

    ids: Annotated[
        list[uuid.UUID],
        Field(min_length=1, max_length=MAX_BATCH, json_schema_extra={"uniqueItems": True}),
    ]


class TaskBatchOut(CamelModel):
    """一起处理的需求单，按传入顺序。"""

    tasks: list[TaskOut]


class TaskBatchProblemOut(CamelModel):
    """一批里通不过的一张。``number`` 为空表示这张单不存在或看不到。"""

    id: uuid.UUID
    number: int | None
    message: str


class TaskBatchRefusedOut(CamelModel):
    """整批没有执行时的答复；请求格式不对时只有 ``detail``。"""

    detail: str
    code: str | None = None
    problems: list[TaskBatchProblemOut] = []


class TaskListOut(CamelModel):
    """一页需求单；``nextCursor`` 为空即没有更多。按 ``ids`` 取时不分页，``nextCursor`` 恒为空。"""

    items: list[TaskOut]
    next_cursor: str | None


class TaskCountsOut(CamelModel):
    """各范围的需求单数，不受筛选与搜索影响。``todo`` 是当前处理人为调用者的单（不含草稿），
    ``published`` 是已发布的单。"""

    all: int
    mine: int
    claimed: int
    queue: int
    drafts: int
    deliveries: int
    todo: int
    published: int


class TaskBrandOptionOut(TaskBrandOut):
    count: int


class TaskCtOptionOut(TaskCtOut):
    count: int


class TaskRequesterOptionOut(TaskUserOut):
    count: int


class TaskStageOptionOut(CamelModel):
    stage: ListedStage
    count: int


class TaskFilterOptionsOut(CamelModel):
    """筛选项与各项的单数。

    ``count`` 是分面计数：范围、搜索与其他几类的已选条件都生效、本类自己的已选条件不生效时命中的单数；一张单
    有两款不同品牌的商品时在两个品牌下各计一次。``brands`` 按名称、``cts`` 按编码、``requesters`` 按名字排，
    只含单数大于 0 的项；``stages`` 按固定顺序列全八种细分状态，单数为 0 的也列；``total`` 是全部条件都生效时
    的单数。"""

    brands: list[TaskBrandOptionOut]
    cts: list[TaskCtOptionOut]
    requesters: list[TaskRequesterOptionOut]
    stages: list[TaskStageOptionOut]
    total: int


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


def _delivery_out(
    delivery: TaskDelivery, people: Mapping[uuid.UUID, UserProfile]
) -> TaskDeliveryOut:
    video = delivery.video
    return TaskDeliveryOut(
        id=delivery.id,
        version=delivery.version,
        producer=user_out(people[delivery.producer_user_id]),
        delivered_at=delivery.delivered_at,
        url=delivery.url,
        video=None
        if video is None
        else TaskDeliveryVideoOut(
            url=video.url,
            file_name=video.file_name,
            size_bytes=video.size_bytes,
            duration_ms=video.duration_ms,
        ),
        outcome=delivery.outcome,
        feedback=delivery.feedback,
        resolved_by=None
        if delivery.resolved_by is None
        else user_out(people[delivery.resolved_by]),
        resolved_at=delivery.resolved_at,
    )


def task_out(task: Task, people: Mapping[uuid.UUID, UserProfile]) -> TaskOut:
    """``people`` 须含需求单里出现的所有人（见 ``TaskService.people``）。"""

    return TaskOut(
        id=task.id,
        number=task.number,
        title=task.title,
        status=task.status,
        stage=task.stage,
        creator=user_out(people[task.creator_user_id]),
        producer=None if task.producer_user_id is None else user_out(people[task.producer_user_id]),
        handler=None if task.handler_user_id is None else user_out(people[task.handler_user_id]),
        products=[_product_out(product) for product in task.products],
        delivery_type=task.delivery_type,
        production_method=task.production_method,
        business_line=task.business_line,
        deadline=task.deadline,
        description=task.description,
        country=task.country,
        platform=task.platform,
        duration_seconds=task.duration_seconds,
        reference_urls=list(task.reference_urls),
        references=[
            TaskReferenceOut(
                id=reference.id,
                url=reference.shown_url,
                source_url=reference.source_url,
                status=reference.status,
                size_bytes=reference.size_bytes,
                duration_ms=reference.duration_ms,
                error=reference.error,
            )
            for reference in task.references
        ],
        deliveries=[_delivery_out(delivery, people) for delivery in task.deliveries],
        created_at=task.created_at,
        updated_at=task.updated_at,
        submitted_at=task.submitted_at,
        claimed_at=task.claimed_at,
        started_at=task.started_at,
        events=[
            TaskEventOut(
                kind=event.kind,
                at=event.at,
                user=user_out(people[event.user_id]),
                version=event.version,
            )
            for event in task_events(task)
        ],
    )


__all__ = [
    "DEFAULT_COUNTRY",
    "LISTED_STAGES",
    "MAX_BATCH",
    "MAX_COLOR_CHARS",
    "MAX_DESCRIPTION_CHARS",
    "MAX_DURATION_MS",
    "MAX_DURATION_SECONDS",
    "MAX_FEEDBACK_CHARS",
    "MAX_PLATFORM_CHARS",
    "MAX_PRODUCTS",
    "MAX_STYLE_NO_CHARS",
    "MAX_URLS",
    "MIN_DURATION_SECONDS",
    "NOTHING_DELIVERED",
    "ListedStage",
    "ListedStatus",
    "TaskBatchIn",
    "TaskBatchOut",
    "TaskBatchProblemOut",
    "TaskBatchRefusedOut",
    "TaskBrandOptionOut",
    "TaskBrandOut",
    "TaskCountsOut",
    "TaskCreateIn",
    "TaskCtOptionOut",
    "TaskCtOut",
    "TaskDeliverIn",
    "TaskDeliveryOut",
    "TaskDeliveryVersionIn",
    "TaskDeliveryVideoIn",
    "TaskDeliveryVideoOut",
    "TaskDraftIn",
    "TaskEnvelope",
    "TaskEventOut",
    "TaskFilterOptionsOut",
    "TaskImagesIn",
    "TaskListOut",
    "TaskOut",
    "TaskProductIn",
    "TaskProductOut",
    "TaskReferenceOut",
    "TaskRequestChangesIn",
    "TaskRequesterOptionOut",
    "TaskSaveIn",
    "TaskScope",
    "TaskSort",
    "TaskStageOptionOut",
    "TaskUserOut",
    "normalize_style_no",
    "task_out",
    "user_out",
]
