from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Any, Final, Literal, Self

from pydantic import Field, model_validator

from iclip.platform.runtime_api.file_store.store import FileEntry
from iclip.platform.runtime_api.model_vocab import MODEL_GROUP_PATTERN
from iclip.platform.runtime_api.transcript.wire import (
    Envelope,
    PromptId,
    PromptParts,
    SessionActivityOut,
)

END_USER_HEADER: Final = "X-End-User"

MAX_AGENT_ID_CHARS = 128

AgentIdField = Annotated[str, Field(min_length=1, max_length=MAX_AGENT_ID_CHARS)]

ModelGroupField = Annotated[
    str,
    Field(
        pattern=MODEL_GROUP_PATTERN,
        description="配置组：按它挑模型密钥，用供应商下归这个组的那把；不给即默认组。",
    ),
]


class PreviewTargetIn(Envelope):
    """预览会话试的是哪个 agent 的哪一份：``version_id`` 为空是它当下的草稿（每次运行重读），否则是它的那一版。"""

    agent_id: AgentIdField
    version_id: uuid.UUID | None = None


class SessionOpenIn(Envelope):
    """开一个会话，``agent_id`` 与 ``preview`` 恰好给一个：给 ``agent_id`` 固定这个 agent 此刻的当前版本，
    agent 的分类须与调用方应用的相同；给 ``preview`` 开预览会话，只有管理应用能开（不看分类、上不上菜单、
    在不在用、发没发布过）。"""

    id: uuid.UUID
    agent_id: AgentIdField | None = None
    preview: PreviewTargetIn | None = None

    @model_validator(mode="after")
    def _one_target(self) -> Self:
        if (self.agent_id is None) == (self.preview is None):
            raise ValueError("agent_id 与 preview 恰好给一个")
        return self


class SessionForkIn(Envelope):
    """从路径上的源会话第 ``turn`` 轮分叉出 ``target_id``；目标的属主是 ``X-End-User``。"""

    target_id: uuid.UUID
    source_user: uuid.UUID
    turn: Annotated[int, Field(ge=1)]
    agent_id: AgentIdField | None = None


class FilesCopyIn(Envelope):
    """按清单把源会话的几份文件拷进 ``target_id``；目标的属主是 ``X-End-User``。"""

    target_id: uuid.UUID
    source_user: uuid.UUID
    files: tuple[tuple[str, str], ...]
    require_any: tuple[str, ...] = ()


class FilesCopyOut(Envelope):
    copied: bool


class ActivitiesIn(Envelope):
    ids: tuple[uuid.UUID, ...]


class ActivitiesOut(Envelope):
    items: dict[uuid.UUID, SessionActivityOut]


class BusyOut(Envelope):
    ids: tuple[uuid.UUID, ...]


class SessionPromptIn(Envelope):
    """发一条消息：协议请求体（``PromptSubmission``）的 ``prompt_id`` 与 ``content``，加上这段会话用哪个
    agent 与这条消息替谁发。

    属主是 ``X-End-User``；``user_name`` 由应用按它的规则定好，这里必填。``model_group`` 是这条消息的
    配置组：它的每次运行（含审批后续跑、后台任务与子 agent）都用这个组的密钥，组在要用的供应商下没有密钥时
    不受理（409 ``agent_unavailable``）。
    """

    prompt_id: PromptId
    content: PromptParts
    user_name: Annotated[str, Field(min_length=1)]
    agent_id: AgentIdField
    model_group: ModelGroupField | None = None


class FilesOut(Envelope):
    files: tuple[FileEntry, ...]


class FileWriteIn(Envelope):
    """整份覆盖一份文件。``expected_version`` 给了就按它比对：对不上（含文件已删）是 409；不给照写。"""

    content: str
    expected_version: int | None = None


class AgentEntryOut(Envelope):
    id: str
    name: str


class AgentDirectoryOut(Envelope):
    """分类与调用方应用相同、上菜单、在用、发布过的 agent，按配置里的先后；``default`` 是第一个，名册空着
    为空。"""

    items: tuple[AgentEntryOut, ...]
    default: str | None


class TitleIn(Envelope):
    """用默认对话模型给一段对话起标题；``model_group`` 给了就用这个组的密钥，组在默认模型的供应商下没有密钥
    时不起标题（``title`` 为空）。"""

    text: str
    model_group: ModelGroupField | None = None


class TitleOut(Envelope):
    title: str | None


McpConnectionStateWire = Literal["connected", "invalid", "none"]


class McpConnectionOut(Envelope):
    """一个按用户登录的 MCP 服务与 ``X-End-User`` 在它上面的连接：``connected`` 能用，``invalid`` 已失效要
    重新连接，``none`` 没连。``scopes`` 是授权服务器给的权限范围，``connected_at`` 是这次连接建立的时间。"""

    server_id: str
    name: str
    description: str
    state: McpConnectionStateWire
    account: str | None
    scopes: tuple[str, ...] | None
    connected_at: datetime | None


class McpConnectionsOut(Envelope):
    items: tuple[McpConnectionOut, ...]


class McpAuthorizeIn(Envelope):
    """``redirect_uri`` 是应用自己接授权回调的地址，回调带回的 ``state`` 与 ``code`` 原样交给
    ``POST /v1/mcp-connections:complete``。"""

    redirect_uri: Annotated[str, Field(min_length=1, max_length=2000)]


class McpAuthorizeOut(Envelope):
    """让用户去的授权地址，5 分钟内回来完成。"""

    authorization_url: str


class McpCompleteIn(Envelope):
    """授权回调带回的参数；``iss`` 有就给（RFC 9207）。"""

    state: Annotated[str, Field(min_length=1, max_length=512)]
    code: Annotated[str, Field(min_length=1, max_length=4096)]
    iss: str | None = None


class McpCompleteOut(Envelope):
    server_id: str
    name: str
    account: str | None


MODEL_CALL_TIMEOUT_SECONDS: Final = 900.0

UPSTREAM_TIMEOUT_CODE: Final = "upstream_timeout"

UPSTREAM_UNREACHABLE_CODE: Final = "upstream_unreachable"


class ModelCallIn(Envelope):
    """经运行时调一个代码里写定的模型：按（``declaration``，``model``）在配置页里找连接，给了
    ``model_group`` 用这个组的密钥；``payload`` 是上游接口的请求体，运行时只把它的 ``model`` 换成这个
    模型名，别的原样转发。"""

    declaration: Annotated[str, Field(min_length=1)]

    model: Annotated[str, Field(min_length=1)]

    payload: dict[str, Any]

    model_group: ModelGroupField | None = None


MAX_STATS_SESSIONS: Final = 1000

StatsSessionIds = Annotated[
    tuple[uuid.UUID, ...], Field(min_length=1, max_length=MAX_STATS_SESSIONS)
]


class StatsQueryIn(Envelope):
    """按时间窗或按会话取统计行，二选一：给 ``since``（``until`` 可省）按各行自己的时刻落在
    ``[since, until)`` 里取，给 ``session_ids`` 取这几段会话的全部行；都给或都不给是 422。"""

    since: datetime | None = None
    until: datetime | None = None
    session_ids: StatsSessionIds | None = None

    @model_validator(mode="after")
    def _one_mode(self) -> Self:
        if self.session_ids is not None and (self.since is not None or self.until is not None):
            raise ValueError("按时间窗或按会话取，二选一")
        if self.session_ids is None and self.since is None:
            raise ValueError("按时间窗取要给 since，否则给 session_ids")
        return self


class StatsSessionsIn(Envelope):
    session_ids: StatsSessionIds


class PromptStatOut(Envelope):
    """一条消息；时间窗看 ``created_at``。"""

    session_id: uuid.UUID
    prompt_id: str
    user_name: str
    created_at: datetime


class RunStatOut(Envelope):
    """一次跑到终态的顶层运行：运行驱动登记过的运行，有开始事件也有第一条终态事件（完成或失败）；
    子代理的内部运行与没有终态的运行不在里面。时间窗看 ``started_at``。"""

    session_id: uuid.UUID
    run_id: str
    user_name: str
    started_at: datetime
    ended_at: datetime


class UsageStatOut(Envelope):
    """一段会话在一个模型上、一个整点小时里的用量合计：``hour`` 是这一小时的起点（UTC 整点），
    ``requests`` 与各项 token 是这一小时里各次模型调用之和。时间窗看 ``hour``。"""

    session_id: uuid.UUID
    model_name: str
    hour: datetime
    requests: int
    input_tokens: int
    cache_read_tokens: int
    cache_write_tokens: int
    output_tokens: int


class SessionStatOut(Envelope):
    """一段跑过的会话：第一条消息的时刻与最近一条消息的 ``user_name``（同一时刻按 ``prompt_id`` 大的算）。"""

    session_id: uuid.UUID
    first_prompt_at: datetime
    latest_user_name: str


class PromptStatsOut(Envelope):
    items: tuple[PromptStatOut, ...]


class RunStatsOut(Envelope):
    items: tuple[RunStatOut, ...]


class UsageStatsOut(Envelope):
    items: tuple[UsageStatOut, ...]


class SessionStatsOut(Envelope):
    items: tuple[SessionStatOut, ...]


__all__ = [
    "END_USER_HEADER",
    "MAX_AGENT_ID_CHARS",
    "MAX_STATS_SESSIONS",
    "MODEL_CALL_TIMEOUT_SECONDS",
    "UPSTREAM_TIMEOUT_CODE",
    "UPSTREAM_UNREACHABLE_CODE",
    "ActivitiesIn",
    "ActivitiesOut",
    "AgentDirectoryOut",
    "AgentEntryOut",
    "AgentIdField",
    "BusyOut",
    "FileWriteIn",
    "FilesCopyIn",
    "FilesCopyOut",
    "FilesOut",
    "McpAuthorizeIn",
    "McpAuthorizeOut",
    "McpCompleteIn",
    "McpCompleteOut",
    "McpConnectionOut",
    "McpConnectionStateWire",
    "McpConnectionsOut",
    "ModelCallIn",
    "ModelGroupField",
    "PreviewTargetIn",
    "PromptStatOut",
    "PromptStatsOut",
    "RunStatOut",
    "RunStatsOut",
    "SessionForkIn",
    "SessionOpenIn",
    "SessionPromptIn",
    "SessionStatOut",
    "SessionStatsOut",
    "StatsQueryIn",
    "StatsSessionIds",
    "StatsSessionsIn",
    "TitleIn",
    "TitleOut",
    "UsageStatOut",
    "UsageStatsOut",
]
