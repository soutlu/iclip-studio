from __future__ import annotations

import uuid
from datetime import date, datetime

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, frozen=True)


class ConsentRequestOut(CamelModel):
    """待确认的授权请求。``clientName`` 为客户端注册时给的名称，没给时为空；``redirectHost`` 为授权后
    回到的主机；``returnsToThisDevice`` 为真表示授权结果发回本机回环地址，即装在这台电脑上的客户端。"""

    client_name: str | None
    redirect_host: str
    returns_to_this_device: bool


class ConsentDecisionOut(CamelModel):
    """处理授权请求后浏览器要去的地址：回到客户端，带上授权结果与 ``state``。"""

    redirect_url: str


class TaskSummary(BaseModel):
    id: uuid.UUID
    number: int
    title: str | None
    status: str
    stage: str
    deadline: date | None
    created_at: datetime


class OwnTasks(BaseModel):
    account: str
    tasks: list[TaskSummary]


class NewProduct(BaseModel):
    # 多传的字段（如产品图）直接拒绝，和 HTTP 建单一致；默认会丢掉它们并照常建单。
    model_config = ConfigDict(extra="forbid")

    # 颜色在入参层不设必填：漏传时由提交校验给出「须为第几款商品选择颜色」，而不是库的通用报错。
    style_no: str
    color: str = ""


class CreatedTask(BaseModel):
    id: uuid.UUID
    number: int
    title: str
    status: str


class TaskProductDetail(BaseModel):
    style_no: str
    color: str
    brand: str | None
    ct: str | None


class TaskDeliveryVideoDetail(BaseModel):
    file_name: str
    url: str
    size_bytes: int
    duration_ms: int | None


class TaskDeliveryDetail(BaseModel):
    version: int
    delivered_at: datetime
    delivery_url: str | None
    video: TaskDeliveryVideoDetail | None
    outcome: str | None
    feedback: str | None


class TaskDetail(BaseModel):
    id: uuid.UUID
    number: int
    title: str | None
    status: str
    stage: str
    creator: str
    producer: str | None
    products: list[TaskProductDetail]
    delivery_type: str
    production_method: str
    deadline: date | None
    description: str
    country: str
    platform: str | None
    duration_seconds: int | None
    reference_urls: list[str]
    deliveries: list[TaskDeliveryDetail]
    created_at: datetime
    submitted_at: datetime | None
    claimed_at: datetime | None


__all__ = [
    "ConsentDecisionOut",
    "ConsentRequestOut",
    "CreatedTask",
    "NewProduct",
    "OwnTasks",
    "TaskDeliveryDetail",
    "TaskDeliveryVideoDetail",
    "TaskDetail",
    "TaskProductDetail",
    "TaskSummary",
]
