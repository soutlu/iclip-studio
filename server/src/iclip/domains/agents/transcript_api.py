from __future__ import annotations

import asyncio
import contextlib
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Annotated, Any, Final, Literal, Protocol

import structlog
from fastapi import APIRouter, Depends, Path, Query, Response, WebSocket, WebSocketDisconnect
from fastapi.websockets import WebSocketState
from pydantic import TypeAdapter, ValidationError

from iclip.common.errors import DomainError
from iclip.common.generation_vocab import GenerationKind, GenerationOperation, GenerationStatus
from iclip.common.time import utc_isoformat
from iclip.domains.identity.public import (
    MANAGE_PERMISSION,
    ActAs,
    ModelGroupOf,
    Principal,
    origin_allowed,
    require_permission,
    resolve_user_name,
    websocket_principal,
)
from iclip.platform.live.frames import (
    ClientFrame,
    GenerationChanged,
    GenerationChangedPayload,
    ServerHello,
    ServerHelloPayload,
    SessionCreated,
    SessionDeleted,
    SessionMetaPayload,
    SessionMetaUpdated,
    SessionUpdated,
)
from iclip.platform.runtime_api.app_wire import SessionPromptIn
from iclip.platform.runtime_api.client import (
    RawFrame,
    RuntimeClient,
    RuntimeUnavailable,
    TranscriptChannel,
    WorkChangedFrame,
)
from iclip.platform.runtime_api.live.frames import (
    Ack,
    Ping,
    PingPayload,
    ResponseFrame,
    SubscribeAckPayload,
    timestamp_now,
)
from iclip.platform.runtime_api.transcript.ops import MAIN_AGENT_ID, Prompt, PromptContent
from iclip.platform.runtime_api.transcript.wire import (
    ApprovalRequest,
    Envelope,
    OpsCatchup,
    PromptQueueOut,
    PromptSubmission,
    RegenerateBody,
    RunStatusOut,
    SteerRequest,
    Subscribe,
    TurnsSubscribe,
    TurnsUnsubscribe,
    Unsubscribe,
)
from iclip.platform.runtime_api.transcript.wire import TranscriptPage as SessionTranscriptPage

_logger = structlog.stdlib.get_logger(__name__)

HEARTBEAT_SECONDS = 10.0

HEARTBEAT_MISS_LIMIT = 2

MAX_EVENT_BUFFER = 2048

GOING_AWAY: Final = 1001

_CLIENT_FRAME = TypeAdapter[Any](ClientFrame)


class TranscriptPage(SessionTranscriptPage):
    """``GET /transcript`` 的一页。

    ``agents`` 与 ``pending_interactions`` 是协议要求的字段：前者是主 agent 加各子代理，后者从
    待回应的交互里取。
    """

    title: str = ""
    owner_user_id: str | None = None
    deleted_at: str | None = None
    forked_from: str | None = None
    fork_turn: int | None = None


class ActAsIn(Envelope):
    """停止、插话、审批、重新生成的请求体都可以带 ``user_name``：替谁操作。

    带 ``users:act_as`` 的 API Key 填对话属主的用户名，才能操作替属主开的对话。浏览器会话只能填
    自己。这个字段只在本服务用，转给运行时前去掉。
    """

    user_name: str | None = None


class RegenerateIn(RegenerateBody, ActAsIn):
    """重新生成的请求体，三个字段都可省，整个体也可以不带。

    ``content`` 给了就是「改了内容再重跑」，不给照原样重跑。``prompt_id`` 给了就与发消息同一套
    幂等：重发同一个 id 退回已有那条，不会再截一轮。``user_name`` 见 ``ActAsIn``。
    """


class SteerIn(SteerRequest, ActAsIn):
    pass


class ApprovalIn(ApprovalRequest, ActAsIn):
    pass


class ImportAttachments(Protocol):
    async def __call__(
        self,
        principal: Principal,
        *,
        conversation_id: str,
        prompt_id: str | None,
        content: tuple[PromptContent, ...],
    ) -> tuple[PromptContent, ...]: ...


class ConversationHeader(Protocol):
    @property
    def agent_id(self) -> str: ...

    @property
    def title(self) -> str: ...

    @property
    def owner_user_id(self) -> uuid.UUID: ...

    @property
    def deleted_at(self) -> datetime | None: ...

    @property
    def forked_from(self) -> uuid.UUID | None: ...

    @property
    def fork_turn(self) -> int | None: ...


class Conversations(Protocol):
    async def agent_of(
        self, principal: Principal, conversation_id: str, *, writing: bool
    ) -> str: ...

    async def header_of(self, principal: Principal, conversation_id: str) -> ConversationHeader: ...


ProtocolId = Annotated[str, Path(pattern=r"^[A-Za-z0-9._-]{1,128}$")]

MediaId = Annotated[str, Path(pattern=r"^[0-9a-f]{64}$")]


def _canonical_conversation_id(conversation_id: uuid.UUID) -> str:
    return str(conversation_id)


ConversationId = Annotated[str, Depends(_canonical_conversation_id)]


def _canonical_session_id(session_id: str) -> str | None:
    try:
        return str(uuid.UUID(session_id))
    except ValueError:
        return None


AgentId = Annotated[str, Query(pattern=r"^[A-Za-z0-9._-]{1,128}$")]


class LiveConnections:
    def __init__(self) -> None:
        self._connections: set[_Connection] = set()

    def add(self, connection: _Connection) -> None:
        self._connections.add(connection)

    def discard(self, connection: _Connection) -> None:
        self._connections.discard(connection)

    def close_all(self, code: int) -> None:
        for connection in tuple(self._connections):
            connection.drop(code)

    def announce_title(self, owner: uuid.UUID, conversation_id: uuid.UUID, title: str) -> None:
        self._announce(
            owner,
            SessionMetaUpdated(
                session_id=str(conversation_id),
                owner_user_id=str(owner),
                timestamp=timestamp_now(),
                payload=SessionMetaPayload(title=title),
            ),
        )

    def announce_activity(self, frame: WorkChangedFrame) -> None:
        if frame.event.preview:
            return
        self._announce(
            uuid.UUID(frame.event.owner_user_id), RawFrame(type=frame.event.type, text=frame.text)
        )

    def announce_generation_changed(
        self,
        owner: uuid.UUID,
        conversation_id: uuid.UUID | None,
        *,
        job_id: uuid.UUID,
        kind: GenerationKind,
        operation: GenerationOperation,
        status: GenerationStatus,
        shot_index: int | None,
        metadata: Mapping[str, Any] | None,
    ) -> None:
        self._announce(
            owner,
            GenerationChanged(
                session_id=None if conversation_id is None else str(conversation_id),
                owner_user_id=str(owner),
                timestamp=timestamp_now(),
                payload=GenerationChangedPayload(
                    id=str(job_id),
                    kind=kind,
                    operation=operation,
                    status=status,
                    shot_index=shot_index,
                    metadata=None if metadata is None else dict(metadata),
                ),
            ),
        )

    def announce_session_row(
        self,
        kind: Literal["created", "updated"],
        owner: uuid.UUID,
        conversation_id: uuid.UUID,
        row: Mapping[str, Any],
    ) -> None:
        frame_type = SessionCreated if kind == "created" else SessionUpdated
        self._announce(
            owner,
            frame_type(
                session_id=str(conversation_id),
                owner_user_id=str(owner),
                timestamp=timestamp_now(),
                payload=dict(row),
            ),
        )

    def announce_session_deleted(self, owner: uuid.UUID, conversation_id: uuid.UUID) -> None:
        self._announce(
            owner,
            SessionDeleted(
                session_id=str(conversation_id),
                owner_user_id=str(owner),
                timestamp=timestamp_now(),
            ),
        )

    def _announce(self, owner: uuid.UUID, frame: Any) -> None:
        for connection in tuple(self._connections):
            if connection.receives(owner):
                connection.offer(frame)


def create_transcript_router(
    runtime: RuntimeClient,
    conversations: Conversations,
    *,
    act_as: ActAs,
    model_group_of: ModelGroupOf,
    allowed_origins: tuple[str, ...],
    live: LiveConnections,
    import_attachments: ImportAttachments | None = None,
) -> APIRouter:
    outer = APIRouter(tags=["transcript"])
    router = APIRouter(prefix="/conversations/{conversation_id}", tags=["transcript"])

    async def _writable(principal: Principal, conversation_id: str) -> str:
        return await conversations.agent_of(principal, conversation_id, writing=True)

    async def _readable(principal: Principal, conversation_id: str) -> str:
        return await conversations.agent_of(principal, conversation_id, writing=False)

    async def _imported(
        principal: Principal,
        conversation_id: str,
        prompt_id: str | None,
        content: tuple[PromptContent, ...],
    ) -> tuple[PromptContent, ...]:
        if import_attachments is None:
            return content
        return await import_attachments(
            principal, conversation_id=conversation_id, prompt_id=prompt_id, content=content
        )

    @router.post("/prompts", response_model=Prompt)
    async def submit(
        conversation_id: ConversationId,
        principal: Annotated[Principal, require_permission("agent:run")],
        body: PromptSubmission,
    ) -> Prompt:
        """发一条消息。``prompt_id`` 由客户端铸，重发同一个不会多起一次运行。

        ``user_name`` 是这条消息替谁发的：API key 调用方必须给，浏览器会话默认是登录用户名。

        图片附件的地址挂不上 OSS 处理参数时，受理前先转存进本桶、记成发消息那个人的一条上传，
        消息里存新地址；转存失败是 422，说明第几张附件。

        本次运行使用对话属主所属配置组的模型密钥；若该配置组在所需供应商下缺少密钥，返回 409
        ``agent_unavailable``；若属主绑定的配置组已不在部署配置中，返回 409 ``model_group_unavailable``。
        """

        user_name = resolve_user_name(principal, body.user_name)
        principal = await act_as(principal, user_name)
        agent_id = await _writable(principal, conversation_id)
        # 仅属主本人可写入对话（预览会话亦然），因此对话属主即 principal。先校验配置组再转存附件，
        # 避免配置组失效时产生孤立的上传记录。
        model_group = await model_group_of(principal.user_id)
        content = await _imported(principal, conversation_id, body.prompt_id, body.content)
        return await runtime.submit_prompt(
            uuid.UUID(conversation_id),
            SessionPromptIn(
                prompt_id=body.prompt_id,
                content=content,
                user_name=user_name,
                agent_id=agent_id,
                model_group=model_group,
            ),
            owner=principal.user_id,
        )

    @router.get("/prompts", response_model=PromptQueueOut)
    async def queue_view(
        conversation_id: ConversationId,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> PromptQueueOut:
        await _readable(principal, conversation_id)
        return await runtime.prompt_queue(uuid.UUID(conversation_id))

    @router.get("/status", response_model=RunStatusOut)
    async def run_status(
        conversation_id: ConversationId,
        principal: Annotated[Principal, require_permission("agent:read")],
    ) -> RunStatusOut:
        """这段对话跑没跑完、有没有出错。只读，凭 API key 可单独轮询。"""

        await _readable(principal, conversation_id)
        return await runtime.run_status(uuid.UUID(conversation_id))

    @router.post("/prompts/{prompt_id}:abort", status_code=204)
    async def abort(
        conversation_id: ConversationId,
        prompt_id: ProtocolId,
        principal: Annotated[Principal, require_permission("agent:run")],
        body: ActAsIn | None = None,
    ) -> None:
        """停掉一条消息。排队的直接撤，在跑的发第一方取消让它自己收尾。请求体可以不带。"""

        principal = await act_as(principal, None if body is None else body.user_name)
        await _writable(principal, conversation_id)
        await runtime.abort_prompt(uuid.UUID(conversation_id), prompt_id)

    @router.post("/turns/{turn_id}:regenerate", response_model=Prompt)
    async def regenerate(
        conversation_id: ConversationId,
        turn_id: ProtocolId,
        principal: Annotated[Principal, require_permission("agent:run")],
        body: RegenerateIn | None = None,
    ) -> Prompt:
        """重新生成最后一轮：把它从历史里抹掉重跑一次，答复是重跑那条的记录。

        ``turn_id`` 是协议里的轮 id（``t{N}``），客户端从轮头部直接拿得到。请求体可以不带：
        带 ``content`` 就换成新内容重跑，带 ``prompt_id`` 就与发消息同一套幂等；新内容里的图片附件
        与发消息一样先转存。
        """

        principal = await act_as(principal, None if body is None else body.user_name)
        await _writable(principal, conversation_id)
        forwarded = None
        if body is not None:
            content = body.content
            if content is not None:
                content = await _imported(principal, conversation_id, body.prompt_id, content)
            forwarded = RegenerateBody(prompt_id=body.prompt_id, content=content)
        return await runtime.regenerate(uuid.UUID(conversation_id), turn_id, forwarded)

    @outer.post("/conversations/{conversation_id}:abort", status_code=204)
    async def abort_conversation(
        conversation_id: ConversationId,
        principal: Annotated[Principal, require_permission("agent:run")],
        body: ActAsIn | None = None,
    ) -> None:
        """停掉整段对话：排着的全撤，在跑的发第一方取消。请求体可以不带。

        没有在跑的、也没有排着的照样是 204：「停止」是用户按一次的动作，不该因为刚好停在
        什么都没有的那一刻而报错。
        """

        principal = await act_as(principal, None if body is None else body.user_name)
        await _writable(principal, conversation_id)
        await runtime.abort_session(uuid.UUID(conversation_id))

    @router.post("/prompts:steer", status_code=204)
    async def steer(
        conversation_id: ConversationId,
        principal: Annotated[Principal, require_permission("agent:run")],
        body: SteerIn,
    ) -> None:
        """把排队中的几条插进正在跑的那一轮，不必等它跑完。"""

        principal = await act_as(principal, body.user_name)
        await _writable(principal, conversation_id)
        await runtime.steer(uuid.UUID(conversation_id), SteerRequest(prompt_ids=body.prompt_ids))

    @router.post("/interactions/{interaction_id}", status_code=204)
    async def approve(
        conversation_id: ConversationId,
        interaction_id: ProtocolId,
        principal: Annotated[Principal, require_permission("agent:run")],
        body: ApprovalIn,
    ) -> None:
        """提交审批卡片的同意或拒绝决定。

        记录决定后即返回 204：审批卡片在运行暂停前展示时亦可提前提交；当运行停在审批节点且当前批次全部
        审批完成后，服务端自动触发续跑。重复提交相同决定返回 204；修改已有决定返回 409；目标卡片不在待审
        列表中返回 404。
        """

        principal = await act_as(principal, body.user_name)
        await _writable(principal, conversation_id)
        await runtime.approve(
            uuid.UUID(conversation_id), interaction_id, ApprovalRequest(approved=body.approved)
        )

    @router.get(
        "/turns",
        response_class=Response,
        responses={200: {"content": {"application/json": {}}, "description": "一页轮次"}},
    )
    async def turns(
        conversation_id: ConversationId,
        principal: Annotated[Principal, require_permission("agent:read")],
        agent: AgentId = MAIN_AGENT_ID,
        before_ordinal: Annotated[int | None, Query(ge=1)] = None,
        page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    ) -> Response:
        """一页轮次，按先后排列。不给位置就是最新那几轮，往上翻给手上最早那一轮的 ``before_ordinal``。

        ``agent`` 默认主 agent，不属于这段对话的 id 是 404。答复原样转自运行时。"""

        await _readable(principal, conversation_id)
        content = await runtime.turns_page(
            uuid.UUID(conversation_id),
            agent=agent,
            before_ordinal=before_ordinal,
            page_size=page_size,
        )
        return Response(content=content, media_type="application/json")

    @router.get("/transcript", response_model=TranscriptPage)
    async def page(
        conversation_id: ConversationId,
        principal: Annotated[Principal, require_permission("agent:read")],
        agent_id: AgentId = MAIN_AGENT_ID,
        before_turn: Annotated[str | None, Query()] = None,
        after_turn: Annotated[str | None, Query()] = None,
        page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    ) -> TranscriptPage:
        """一页轮子。不给位置就是最新那几轮，往上翻给 ``before_turn``。

        ``agent_id`` 默认主 agent；给子代理的 id 就读它那条流，不属于这段对话的 id 是 404。
        标题在这里贴上：引擎那一侧不认识对话表，而首屏得有个名字显示（之后的改名走
        ``session.meta.updated`` 推送，不再问这里）。
        """

        header = await conversations.header_of(principal, conversation_id)
        page = await runtime.transcript_page(
            uuid.UUID(conversation_id),
            session_agent=header.agent_id,
            agent=agent_id,
            before_turn=before_turn,
            after_turn=after_turn,
            page_size=page_size,
        )
        return TranscriptPage(
            **dict(page),
            title=header.title,
            owner_user_id=str(header.owner_user_id),
            deleted_at=None if header.deleted_at is None else utc_isoformat(header.deleted_at),
            forked_from=None if header.forked_from is None else str(header.forked_from),
            fork_turn=header.fork_turn,
        )

    @router.get("/transcript/ops", response_model=OpsCatchup)
    async def catchup(
        conversation_id: ConversationId,
        principal: Annotated[Principal, require_permission("agent:read")],
        since_seq: Annotated[int, Query(ge=0)],
        agent_id: AgentId = MAIN_AGENT_ID,
        stream_epoch: Annotated[str | None, Query(max_length=64)] = None,
    ) -> OpsCatchup:
        """补上断线期间漏掉的批次。``complete`` 为假就整页重拉。

        给机器调用方用，浏览器不走这里。``stream_epoch`` 是手上水位所属的实时流，给了且对不上也是
        ``complete`` 为假；不给只按序号判，分不出服务重启后重新编号的批次。"""

        await _readable(principal, conversation_id)
        return await runtime.transcript_ops(
            uuid.UUID(conversation_id),
            since_seq=since_seq,
            agent=agent_id,
            stream_epoch=stream_epoch,
        )

    @outer.get(
        "/media/{media_id}",
        response_class=Response,
        responses={
            200: {"content": {"image/*": {}}, "description": "图片字节"},
            404: {"description": "没有这张图片"},
        },
    )
    async def media(
        media_id: MediaId,
        _principal: Annotated[Principal, require_permission("agent:read")],
    ) -> Response:
        """工具卡片图片墙里 ``media_id`` 指向的那张图片。字节、``Content-Type`` 与缓存、安全响应头
        都原样转自运行时。"""

        found = await runtime.media(media_id)
        return Response(content=found.content, headers=dict(found.headers))

    @outer.websocket("/ws")
    async def subscribe(websocket: WebSocket) -> None:
        if not origin_allowed(websocket.headers, allowed_origins):
            _logger.info(
                "订阅连接被拒：Origin 不同源",
                origin=websocket.headers.get("origin"),
                host=websocket.headers.get("host"),
            )
            await websocket.close(code=1008)
            return
        principal = websocket_principal(websocket)
        if principal is None:
            _logger.info(
                "订阅连接被拒：缺少有效身份凭证",
                has_cookie="cookie" in websocket.headers,
                has_authorization="authorization" in websocket.headers,
            )
            await websocket.close(code=1008)
            return
        if not (principal.has("agent:read") or principal.has("agent:run")):
            _logger.info("订阅连接被拒：没有 agent:read 或 agent:run", user_id=principal.user_id)
            await websocket.close(code=1008)
            return
        await _serve(websocket, runtime, conversations, principal, live)

    outer.include_router(router)
    return outer


class _Drop:
    def __init__(self, code: int) -> None:
        self.code = code


class _Connection:
    def __init__(
        self,
        websocket: WebSocket,
        runtime: RuntimeClient,
        conversations: Conversations,
        principal: Principal,
    ):
        self._ws = websocket
        self._runtime = runtime
        self._conversations = conversations
        self._principal = principal
        self._outbound: asyncio.Queue[Any] = asyncio.Queue(maxsize=MAX_EVENT_BUFFER)
        self._overflowed = False
        self._last_inbound = datetime.now(UTC)

    async def serve(self) -> None:
        await self._ws.accept()
        try:
            async with self._runtime.connect_transcript() as upstream:
                await self._serve_with(upstream)
        except RuntimeUnavailable as exc:
            _logger.warning("对话内容流无法连接运行时，关闭订阅连接", reason=str(exc))
            with contextlib.suppress(RuntimeError):
                await self._ws.close(code=GOING_AWAY)

    async def _serve_with(self, upstream: TranscriptChannel) -> None:
        await self._send(
            ServerHello(
                timestamp=timestamp_now(),
                payload=ServerHelloPayload(
                    ws_connection_id=uuid.uuid4().hex,
                    heartbeat_ms=int(HEARTBEAT_SECONDS * 1000),
                ),
            )
        )
        helpers = (
            asyncio.create_task(self._pump()),
            asyncio.create_task(self._heartbeat()),
            asyncio.create_task(self._relay(upstream)),
        )
        try:
            await self._read(upstream)
        except (WebSocketDisconnect, ConnectionError):
            _logger.debug("订阅连接断开")
        finally:
            for helper in helpers:
                helper.cancel()
            await asyncio.gather(*helpers, return_exceptions=True)

    async def _read(self, upstream: TranscriptChannel) -> None:
        while True:
            raw = await self._receive()
            self._last_inbound = datetime.now(UTC)
            try:
                frame = _CLIENT_FRAME.validate_json(raw)
            except ValidationError:
                continue
            try:
                await self._handle(frame, upstream)
            except RuntimeUnavailable as exc:
                _logger.warning("订阅请求无法转发至运行时，关闭订阅连接", reason=str(exc))
                self.drop(GOING_AWAY)

    async def _handle(self, frame: Any, upstream: TranscriptChannel) -> None:
        match frame:
            case TurnsSubscribe():
                await self._subscribe_turns(frame, upstream)
            case TurnsUnsubscribe(session_id=raw):
                await upstream.unsubscribe(
                    frame.model_copy(update={"session_id": _canonical_session_id(raw) or raw})
                )
            case Subscribe():
                await self._subscribe(frame, upstream)
            case Unsubscribe(payload=payload):
                raw = payload.session_id
                payload = payload.model_copy(
                    update={"session_id": _canonical_session_id(raw) or raw}
                )
                await upstream.unsubscribe(frame.model_copy(update={"payload": payload}))
            case _:
                pass

    async def _visible(self, session_id: str) -> str | None:
        conversation_id = _canonical_session_id(session_id)
        if conversation_id is None:
            return None
        try:
            await self._conversations.agent_of(self._principal, conversation_id, writing=False)
        except DomainError:
            return None
        return conversation_id

    async def _subscribe_turns(self, frame: TurnsSubscribe, upstream: TranscriptChannel) -> None:
        conversation_id = await self._visible(frame.session_id)
        if conversation_id is None:
            self.offer(
                ResponseFrame(
                    request_id=frame.request_id,
                    code=404,
                    msg=f"session not found: {frame.session_id}",
                )
            )
            return
        await upstream.subscribe(frame.model_copy(update={"session_id": conversation_id}))

    async def _subscribe(self, frame: Subscribe, upstream: TranscriptChannel) -> None:
        conversation_id = await self._visible(frame.payload.session_id)
        if conversation_id is None:
            self.offer(
                Ack(
                    id=frame.id,
                    payload=SubscribeAckPayload(not_found=(frame.payload.session_id,)),
                )
            )
            return
        payload = frame.payload.model_copy(update={"session_id": conversation_id})
        await upstream.subscribe(frame.model_copy(update={"payload": payload}))

    async def _relay(self, upstream: TranscriptChannel) -> None:
        try:
            while True:
                self.offer(await upstream.receive())
        except RuntimeUnavailable as exc:
            _logger.warning("运行时对话内容流断开，关闭订阅连接", reason=str(exc))
            self.drop(GOING_AWAY)

    def receives(self, owner: uuid.UUID) -> bool:
        return self._principal.user_id == owner or self._principal.has(MANAGE_PERMISSION)

    def offer(self, frame: Any) -> None:
        try:
            self._outbound.put_nowait(frame)
        except asyncio.QueueFull:
            self._overflowed = True

    def drop(self, code: int) -> None:
        self.offer(_Drop(code))

    async def _pump(self) -> None:
        while True:
            frame = await self._outbound.get()
            if self._overflowed:
                await self._ws.close(code=1013)
                return
            if isinstance(frame, _Drop):
                await self._ws.close(code=frame.code)
                return
            await self._send(frame)

    async def _heartbeat(self) -> None:
        while True:
            await asyncio.sleep(HEARTBEAT_SECONDS)
            idle = (datetime.now(UTC) - self._last_inbound).total_seconds()
            if idle >= HEARTBEAT_SECONDS * HEARTBEAT_MISS_LIMIT:
                await self._ws.close(code=1001)
                return
            with contextlib.suppress(asyncio.QueueFull):
                self._outbound.put_nowait(
                    Ping(timestamp=timestamp_now(), payload=PingPayload(nonce=uuid.uuid4().hex[:8]))
                )

    async def _send(self, frame: Any) -> None:
        text = (
            frame.text
            if isinstance(frame, RawFrame)
            else frame.model_dump_json(exclude_none=True, by_alias=True)
        )
        try:
            await self._ws.send_text(text)
        except RuntimeError as exc:
            raise WebSocketDisconnect(code=1006) from exc

    async def _receive(self) -> str:
        if self._ws.application_state == WebSocketState.DISCONNECTED:
            raise WebSocketDisconnect(code=1006)
        return await self._ws.receive_text()


async def _serve(
    websocket: WebSocket,
    runtime: RuntimeClient,
    conversations: Conversations,
    principal: Principal,
    live: LiveConnections,
) -> None:
    connection = _Connection(websocket, runtime, conversations, principal)
    live.add(connection)
    try:
        await connection.serve()
    finally:
        live.discard(connection)


__all__ = [
    "GOING_AWAY",
    "HEARTBEAT_MISS_LIMIT",
    "HEARTBEAT_SECONDS",
    "MAX_EVENT_BUFFER",
    "ConversationHeader",
    "Conversations",
    "ImportAttachments",
    "LiveConnections",
    "TranscriptPage",
    "create_transcript_router",
]
