from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

from iclip.platform.runtime_api.config.agent_config.config import AgentConfig
from iclip.platform.runtime_api.config.agent_config.models import AgentStatus
from iclip.platform.runtime_api.slugs import Slug


class CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel, populate_by_name=True, extra="forbid", frozen=True
    )


class AgentProblemOut(CamelModel):
    path: str
    message: str


class ActiveVersionOut(CamelModel):
    """当前版本的摘要。"""

    id: uuid.UUID
    version: int
    published_at: datetime


class AgentOut(CamelModel):
    """``category`` 是 Agent 的分类，为空即默认类；应用只能列出、新开与自己配置的分类相同的 Agent。"""

    id: str
    name: str
    description: str
    status: AgentStatus
    listed: bool
    category: str | None
    sort_order: int
    active_version: ActiveVersionOut | None
    has_unpublished_changes: bool
    has_subagents: bool
    is_subagent: bool
    created_by: uuid.UUID
    created_at: datetime
    updated_at: datetime


class AgentPluginOut(CamelModel):
    name: str
    label: str
    description: str
    requires: list[str]
    parameters: dict[str, Any]


class AgentPluginsOut(CamelModel):
    items: list[AgentPluginOut]


class AgentDraftOut(CamelModel):
    config: AgentConfig
    skill_ids: list[uuid.UUID]
    base_version_id: uuid.UUID | None
    lock_version: int
    updated_by: uuid.UUID
    updated_at: datetime


class AgentCreateIn(CamelModel):
    """``category`` 不给或给 ``null`` 即默认类。"""

    id: str
    name: str
    description: str = ""
    listed: bool = False
    category: Slug | None = None


class AgentUpdateIn(CamelModel):
    """``name``、``description``、``listed`` 不给或给 ``null`` 不动；``category`` 不给不动，给 ``null``
    清回默认类，给值改成该分类。"""

    name: str | None = None
    description: str | None = None
    listed: bool | None = None
    category: Slug | None = None


class AgentOrderIn(CamelModel):
    ids: list[str]


class AgentDraftIn(CamelModel):
    config: AgentConfig
    skill_ids: list[uuid.UUID]
    lock_version: int


class AgentPublishIn(CamelModel):
    note: str | None = None
    lock_version: int


class AgentRestoreIn(CamelModel):
    lock_version: int


class AgentVersionOut(CamelModel):
    id: uuid.UUID
    version: int
    note: str | None
    created_by: uuid.UUID
    created_at: datetime


class AgentVersionDetailOut(AgentVersionOut):
    config: AgentConfig
    skill_ids: list[uuid.UUID]


class AgentPublishProblemsOut(BaseModel):
    """发布被拦下的 422：``detail`` 是一句话，``problems`` 列出全部问题。"""

    detail: str
    problems: list[AgentProblemOut]


AgentImportAction = Literal["create", "overwrite"]


class AgentImportItemOut(CamelModel):
    agent_id: str
    name: str
    action: AgentImportAction
    problems: list[AgentProblemOut]
    warnings: list[AgentProblemOut]


class AgentImportOut(CamelModel):
    """导入检查或导入的结果。只建或覆盖草稿，不发布。"""

    entry: str | None
    agents: list[AgentImportItemOut]
    problems: list[AgentProblemOut]
    warnings: list[str]


__all__ = [
    "ActiveVersionOut",
    "AgentCreateIn",
    "AgentDraftIn",
    "AgentDraftOut",
    "AgentImportAction",
    "AgentImportItemOut",
    "AgentImportOut",
    "AgentOrderIn",
    "AgentOut",
    "AgentProblemOut",
    "AgentPublishIn",
    "AgentPublishProblemsOut",
    "AgentRestoreIn",
    "AgentUpdateIn",
    "AgentVersionDetailOut",
    "AgentVersionOut",
]
