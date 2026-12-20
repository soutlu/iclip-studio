"""MCP 工具的入参与输出模型。入参只声明形状，长度、数量与格式规则由需求单的 ``TaskDraftIn`` 校验。"""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any, Final, Literal

from pydantic import BaseModel, ConfigDict, Field

from iclip.domains.tasks.public import DEFAULT_COUNTRY, MAX_BATCH, TaskStage, TaskStatus

DeliveryLabel = Literal["成片", "素材", "混剪", "二次剪辑"]
MethodLabel = Literal["AI", "实拍"]
StatusFilter = Literal["all", "submitted", "producing", "delivered", "accepted", "withdrawn"]
Numbers = Annotated[list[int], Field(min_length=1, max_length=MAX_BATCH)]
ListLimit = Annotated[int, Field(ge=1, le=50)]
DEFAULT_LIMIT: Final = 20

_NOT_GIVEN: Any = None


class ProductIn(BaseModel):
    """一款商品：款号与颜色。"""

    # 多传的字段（如产品图）直接拒绝；默认会丢掉它们并照常处理。
    model_config = ConfigDict(extra="forbid")

    style_no: str
    color: str


class DraftIn(BaseModel):
    """一张草稿的内容。"""

    model_config = ConfigDict(extra="forbid")

    products: list[ProductIn]
    delivery_type: DeliveryLabel
    deadline: date
    description: str
    production_method: MethodLabel = "AI"
    country: str = DEFAULT_COUNTRY
    platform: str | None = None
    duration_seconds: int | None = None
    reference_urls: list[str] = Field(default_factory=list[str])


def _hide_placeholder_defaults(schema: dict[str, Any]) -> None:
    # 占位的默认值不写进 schema，免得读到 "default": null 以为可以传 null；可清空的字段（含 null）照常保留
    for field in schema["properties"].values():
        if "default" in field and field["default"] is None and "anyOf" not in field:
            del field["default"]


class DraftChanges(BaseModel):
    """草稿要修改的字段，没传的保持原值；platform、duration_seconds 传 null 表示清空。"""

    model_config = ConfigDict(extra="forbid", json_schema_extra=_hide_placeholder_defaults)

    # 不能清空的字段：类型不含 null，传 null 由入参校验拒绝；默认值不参与校验，只占位表示「没传」，
    # 是否传过看 model_fields_set。
    products: list[ProductIn] = _NOT_GIVEN
    delivery_type: DeliveryLabel = _NOT_GIVEN
    deadline: date = _NOT_GIVEN
    description: str = _NOT_GIVEN
    production_method: MethodLabel = _NOT_GIVEN
    country: str = _NOT_GIVEN
    platform: str | None = None
    duration_seconds: int | None = None
    reference_urls: list[str] = _NOT_GIVEN


class TaskHead(BaseModel):
    """需求单编号与状态：``status`` 主状态、``stage`` 细分状态、``stage_label`` 细分状态的中文。"""

    number: int
    status: TaskStatus
    stage: TaskStage
    stage_label: str


class ProductOut(BaseModel):
    style_no: str
    color: str
    brand: str | None
    ct: str | None


class StyleOut(BaseModel):
    style_no: str
    brand: str | None
    ct: str | None
    colors: list[str]


class DraftCreated(TaskHead):
    products: list[ProductOut]


class DraftsCreated(BaseModel):
    drafts: list[DraftCreated]


class DraftOut(TaskHead):
    title: str | None
    products: list[ProductOut]
    delivery_type: DeliveryLabel
    production_method: MethodLabel
    deadline: date | None
    description: str
    country: str
    platform: str | None
    duration_seconds: int | None
    reference_urls: list[str]
    created_at: datetime


class DraftsOut(BaseModel):
    drafts: list[DraftOut]
    next_cursor: str | None


class DraftUpdated(TaskHead):
    # 只在这次修改了商品时给出
    products: list[ProductOut] | None = None


class DraftDeleted(BaseModel):
    number: int
    deleted: Literal[True]


class TaskSubmitted(TaskHead):
    title: str


class TasksSubmitted(BaseModel):
    tasks: list[TaskSubmitted]


class TaskItem(TaskHead):
    # 标题与提交时间由提交时写入，库里没有非空约束，照实给出
    title: str | None
    deadline: date | None
    version: int | None
    submitted_at: datetime | None


class TaskList(BaseModel):
    account: str
    tasks: list[TaskItem]
    next_cursor: str | None


class DeliveryVideoOut(BaseModel):
    file_name: str
    url: str
    size_bytes: int
    duration_ms: int | None


class DeliveryOut(BaseModel):
    version: int
    delivered_at: datetime
    delivery_url: str | None
    video: DeliveryVideoOut | None
    outcome: str | None
    feedback: str | None


class TaskDetail(TaskHead):
    title: str | None
    creator: str
    producer: str | None
    products: list[ProductOut]
    delivery_type: DeliveryLabel
    production_method: MethodLabel
    deadline: date | None
    description: str
    country: str
    platform: str | None
    duration_seconds: int | None
    reference_urls: list[str]
    version: int | None
    deliveries: list[DeliveryOut]
    created_at: datetime
    submitted_at: datetime | None
    claimed_at: datetime | None


class DeliveryResolved(TaskHead):
    version: int
    outcome: Literal["accepted", "changes_requested"]


__all__ = [
    "DEFAULT_LIMIT",
    "DeliveryLabel",
    "DeliveryOut",
    "DeliveryResolved",
    "DeliveryVideoOut",
    "DraftChanges",
    "DraftCreated",
    "DraftDeleted",
    "DraftIn",
    "DraftOut",
    "DraftUpdated",
    "DraftsCreated",
    "DraftsOut",
    "ListLimit",
    "MethodLabel",
    "Numbers",
    "ProductIn",
    "ProductOut",
    "StatusFilter",
    "StyleOut",
    "TaskDetail",
    "TaskHead",
    "TaskItem",
    "TaskList",
    "TaskSubmitted",
    "TasksSubmitted",
]
