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
    deadline: date | None
    created_at: datetime


class OwnTasks(BaseModel):
    account: str
    tasks: list[TaskSummary]


__all__ = ["ConsentDecisionOut", "ConsentRequestOut", "OwnTasks", "TaskSummary"]
