from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, frozen=True)


class ConsentRequestOut(CamelModel):
    """待确认的授权请求。``clientName`` 为客户端注册时给的名称，没给时为空；``redirectHost`` 为授权后
    回到的主机。"""

    client_name: str | None
    redirect_host: str


class ConsentDecisionOut(CamelModel):
    """处理授权请求后浏览器要去的地址：回到客户端，带上授权结果与 ``state``。"""

    redirect_url: str


class TaskSummary(BaseModel):
    id: uuid.UUID
    title: str
    status: str
    deadline: datetime | None
    created_at: datetime


class OwnTasks(BaseModel):
    account: str
    tasks: list[TaskSummary]


__all__ = ["ConsentDecisionOut", "ConsentRequestOut", "OwnTasks", "TaskSummary"]
