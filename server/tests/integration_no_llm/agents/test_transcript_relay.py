from __future__ import annotations

import asyncio
import json
import pkgutil
import threading
import uuid
from collections.abc import AsyncGenerator, Callable
from contextlib import asynccontextmanager
from typing import Any

import pytest
from agent_runtime.harness.transcript.live import LiveConversations
from agent_runtime.plugins.base import PluginHost, PluginRegistry
from agent_runtime.transcript.wire import Envelope
from fastapi import FastAPI
from sqlalchemy import text
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from iclip.domains.agents.transcript_api import MAX_EVENT_BUFFER, LiveConnections
from iclip.domains.conversations.service import ConversationService
from iclip.domains.identity.public import Principal
from iclip.platform.runtime_api.client import (
    EventStream,
    RawFrame,
    RuntimeClient,
    StreamClosed,
    TranscriptChannel,
    WorkChangedFrame,
)
from iclip.platform.runtime_api.live.frames import Ping, PingPayload, timestamp_now
from tests.helpers.agents import AgentSeed
from tests.helpers.film import FILM, RUN
from tests.helpers.pg import connected
from tests.helpers.runtime_backed import standard_plugins
from tests.helpers.runtime_service import JOTTED, JottingPlugin
from tests.helpers.ws import (
    AGENT_ID,
    open_conversation,
    settled,
    sign_in,
    sign_in_as,
    subscribe,
    until,
)

JOTTER = "jotter"
_RUNTIME_SEND = "agent_runtime.http.streams._Channel._send"
_TRANSCRIPT_FRAMES = ("transcript.reset", "transcript.ops", "ack")


@pytest.fixture
def agent_seeds() -> tuple[AgentSeed, ...]:
    return (AgentSeed(AGENT_ID), AgentSeed(JOTTER, plugins=("jotting",)))


@pytest.fixture
def runtime_plugins() -> Any:
    def bind(host: PluginHost) -> PluginRegistry:
        return {**standard_plugins(host), "jotting": JottingPlugin.bind(files=host.files)}

    return bind


def _send(tc: TestClient, conversation_id: str, prompt_id: str) -> None:
    sent = tc.post(
        f"/conversations/{conversation_id}/prompts",
        json={"prompt_id": prompt_id, "content": [{"type": "text", "text": "走"}]},
    )
    assert sent.status_code == 200, sent.text


def _texts_until_turn_and_idle(ws: Any, conversation_id: str) -> list[str]:
    texts: list[str] = []
    turn_ended = idle = False
    for _ in range(200):
        raw: str = ws.receive_text()
        frame: dict[str, Any] = json.loads(raw)
        if frame.get("session_id") != conversation_id:
            continue
        texts.append(raw)
        if frame["type"] == "transcript.ops" and any(
            op["op"] == "turn.upsert" and op["turn"]["state"] != "running"
            for op in frame["payload"]["ops"]
        ):
            turn_ended = True
        if frame["type"] == "event.session.work_changed" and not frame["payload"]["busy"]:
            idle = True
        if turn_ended and idle:
            return texts
    raise AssertionError("没等到这一轮收尾与空闲两帧")


def _frames_until_turn_and_idle(ws: Any, conversation_id: str) -> list[dict[str, Any]]:
    return [json.loads(raw) for raw in _texts_until_turn_and_idle(ws, conversation_id)]


def _closed_with(ws: Any) -> int:
    for _ in range(200):
        try:
            ws.receive_json()
        except WebSocketDisconnect as closed:
            return closed.code
    raise AssertionError("连接没被关")


def _wire(frame: Any) -> dict[str, Any]:
    raw = (
        frame.text
        if isinstance(frame, RawFrame | WorkChangedFrame)
        else frame.model_dump_json(exclude_none=True, by_alias=True)
    )
    sent: dict[str, Any] = json.loads(raw)
    return sent


class _Text:
    def __init__(self, text: str) -> None:
        self._text = text

    def model_dump_json(self, **_: Any) -> str:
        return self._text


def _rewrite_runtime_frames(
    monkeypatch: pytest.MonkeyPatch, rewrite: Callable[[dict[str, Any]], tuple[str, ...] | None]
) -> None:
    original = pkgutil.resolve_name(_RUNTIME_SEND)

    async def send(channel: Any, frame: Envelope) -> None:
        texts = rewrite(_wire(frame))
        if texts is None:
            await original(channel, frame)
            return
        for raw in texts:
            await original(channel, _Text(raw))

    monkeypatch.setattr(_RUNTIME_SEND, send)


def _extended(wire: dict[str, Any]) -> str:
    extended = {**wire, "added_later": {"nested": [1, 2]}}
    if isinstance(wire.get("payload"), dict):
        extended["payload"] = {**wire["payload"], "also_added": True}
    return json.dumps(extended, ensure_ascii=False)


def _ack(ws: Any, frame_id: str) -> dict[str, Any]:
    for _ in range(200):
        frame: dict[str, Any] = ws.receive_json()
        if frame["type"] == "ack" and frame["id"] == frame_id:
            return frame
    raise AssertionError(f"没等到 {frame_id} 的回执")


def _wait_released(live: LiveConversations, conversation_id: str) -> None:
    for _ in range(100):
        if not live.pinned(conversation_id):
            return
        threading.Event().wait(0.02)
    raise AssertionError("运行时那边的实时状态没放开")


def _closed_before_ack(ws: Any, frame_id: str) -> int:
    for _ in range(200):
        try:
            frame = ws.receive_json()
        except WebSocketDisconnect as closed:
            return closed.code
        if frame["type"] == "ack" and frame["id"] == frame_id:
            raise AssertionError("连接没被关，订阅照常回了执")
    raise AssertionError("连接没被关")


def test_subscribe_acks_verbatim_relay_and_idle_row(
    ws_agent_app: FastAPI, pg_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from_runtime: list[dict[str, Any]] = []
    receive = TranscriptChannel.receive
    following = EventStream.__anext__

    async def recording_receive(channel: TranscriptChannel) -> Any:
        frame = await receive(channel)
        from_runtime.append(_wire(frame))
        return frame

    async def recording_next(stream: EventStream) -> Any:
        event = await following(stream)
        from_runtime.append(_wire(event))
        return event

    monkeypatch.setattr(TranscriptChannel, "receive", recording_receive)
    monkeypatch.setattr(EventStream, "__anext__", recording_next)

    with TestClient(ws_agent_app) as tc:
        theirs = open_conversation(
            tc, sign_in_as(tc, pg_url, username="someone", roles=("editor",))
        )
        me = sign_in_as(tc, pg_url, username="logan", roles=("editor",))
        mine = open_conversation(tc, me)
        missing = str(uuid.uuid4())
        with tc.websocket_connect("/ws", headers=me) as ws:
            assert ws.receive_json()["type"] == "server_hello"
            subscribe(ws, mine, frame_id="visible")
            subscribe(ws, theirs, frame_id="invisible")
            subscribe(ws, missing, frame_id="missing")
            subscribe(ws, "not-a-uuid", frame_id="malformed")
            ws.send_json(
                {
                    "type": "subscribe_v2",
                    "id": "stranger",
                    "payload": {"session_id": mine, "transcript": {"run-nobody": "delta"}},
                }
            )
            subscribe(ws, mine, frame_id="last")

            acks: dict[str, list[dict[str, Any]]] = {}
            while "last" not in acks:
                frame = ws.receive_json()
                if frame["type"] == "ack":
                    acks.setdefault(frame["id"], []).append(frame)

        live = open_conversation(tc, me)
        with tc.websocket_connect("/ws", headers=me) as ws:
            assert ws.receive_json()["type"] == "server_hello"
            subscribe(ws, live)
            reset = until(ws, "transcript.reset")
            sent_prompt = tc.post(
                f"/conversations/{live}/prompts",
                json={"prompt_id": "prm_verbatim", "content": [{"type": "text", "text": "走"}]},
                headers=me,
            )
            assert sent_prompt.status_code == 200, sent_prompt.text
            frames = [reset, *_frames_until_turn_and_idle(ws, live)]
            row = tc.get(f"/conversations/{live}", headers=me).json()["conversation"]

    assert {key: len(found) for key, found in acks.items()} == {
        "visible": 1,
        "invisible": 1,
        "missing": 1,
        "malformed": 1,
        "stranger": 1,
        "last": 1,
    }
    assert acks["visible"][0]["payload"]["accepted"] == [mine]
    assert acks["invisible"][0] == {
        "type": "ack",
        "id": "invisible",
        "code": 0,
        "msg": "",
        "payload": {"accepted": [], "not_found": [theirs]},
    }
    assert set(acks["visible"][0]) == set(acks["invisible"][0])
    assert acks["missing"][0]["payload"]["not_found"] == [missing]
    assert acks["malformed"][0]["payload"]["not_found"] == ["not-a-uuid"]
    assert (acks["stranger"][0]["code"], acks["stranger"][0]["msg"]) == (
        404,
        "agent not in session: run-nobody",
    )

    relayed = ("transcript.reset", "transcript.ops", "event.session.work_changed")
    received = [frame for frame in frames if frame["type"] in relayed]
    sent = [
        frame for frame in from_runtime if frame["type"] in relayed and frame["session_id"] == live
    ]
    assert {frame["type"] for frame in received} == set(relayed)
    for kind in (("transcript.reset", "transcript.ops"), ("event.session.work_changed",)):
        browser = [frame for frame in received if frame["type"] in kind]
        runtime = [frame for frame in sent if frame["type"] in kind]
        assert browser == runtime[: len(browser)]

    work = [frame for frame in frames if frame["type"] == "event.session.work_changed"]
    assert work[0]["payload"]["busy"] is True
    assert work[-1]["payload"]["busy"] is False
    assert work[-1]["payload"]["last_turn_reason"] == "completed"
    assert row["activity"]["busy"] is False
    assert row["activity"]["lastTurnReason"] == "completed"


def test_turn_subscriptions_follow_visible_conversations_and_match_the_turns_page(
    ws_agent_app: FastAPI, pg_url: str
) -> None:
    def respond(ws: Any, request_id: str) -> dict[str, Any]:
        while True:
            frame = until(ws, "response")
            if frame["request_id"] == request_id:
                return frame

    def ask(ws: Any, kind: str, request_id: str, session_id: str, *agent_ids: str) -> None:
        ws.send_json(
            {
                "type": kind,
                "request_id": request_id,
                "session_id": session_id,
                "agent_ids": agent_ids or ("main",),
            }
        )

    with TestClient(ws_agent_app) as tc:
        theirs = open_conversation(
            tc, sign_in_as(tc, pg_url, username="someone", roles=("editor",))
        )
        me = sign_in_as(tc, pg_url, username="logan", roles=("editor",))
        mine = open_conversation(tc, me)
        with tc.websocket_connect("/ws", headers=me) as ws:
            assert ws.receive_json()["type"] == "server_hello"
            for request_id, session_id in (("theirs", theirs), ("malformed", "not-a-uuid")):
                ask(ws, "subscribe", request_id, session_id)
                assert respond(ws, request_id) == {
                    "type": "response",
                    "request_id": request_id,
                    "code": 404,
                    "msg": f"session not found: {session_id}",
                }
            ask(ws, "subscribe", "stranger", mine, "run-nobody")
            assert respond(ws, "stranger")["code"] == 404

            ask(ws, "subscribe", "mine", uuid.UUID(mine).hex)
            assert respond(ws, "mine")["code"] == 0
            opened = until(ws, "turns")
            assert (opened["session_id"], opened["agent_id"], opened["turns"]) == (mine, "main", [])

            sent = tc.post(
                f"/conversations/{mine}/prompts",
                json={"prompt_id": "prm_first", "content": [{"type": "text", "text": "走"}]},
                headers=me,
            )
            assert sent.status_code == 200, sent.text
            ended = until(ws, "turn.ended")
            settled(tc, mine, headers=me)
            ask(ws, "unsubscribe", "leave", uuid.UUID(mine).hex)
            assert respond(ws, "leave")["code"] == 0

        page = tc.get(f"/conversations/{mine}/turns", headers=me)
        assert page.status_code == 200, page.text
        (turn,) = page.json()["turns"]
        assert (turn["turn_id"], turn["outcome"]) == (ended["turn"]["turn_id"], "completed")
        assert turn["items"][0]["prompt_ids"] == ["prm_first"]

        older = tc.get(f"/conversations/{mine}/turns", params={"before_ordinal": 1}, headers=me)
        assert older.json() == {"turns": [], "has_more": False}
        for path, params in (
            (f"/conversations/{theirs}/turns", {}),
            (f"/conversations/{mine}/turns", {"agent": "run-nobody"}),
        ):
            assert tc.get(path, params=params, headers=me).status_code == 404


def test_unknown_fields_and_event_types_relay_without_closing_browser(
    ws_agent_app: FastAPI, pg_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    sent_transcript: list[str] = []
    sent_work: list[str] = []

    def extend(wire: dict[str, Any]) -> tuple[str, ...] | None:
        if wire["type"] in _TRANSCRIPT_FRAMES:
            sent_transcript.append(_extended(wire))
            return (sent_transcript[-1],)
        if wire["type"] == "event.session.work_changed":
            novel = {"type": "event.session.something_new", "session_id": wire["session_id"]}
            sent_work.append(_extended(wire))
            return (json.dumps(novel), sent_work[-1])
        return None

    _rewrite_runtime_frames(monkeypatch, extend)
    with TestClient(ws_agent_app) as tc:
        sign_in(tc, pg_url)
        conversation_id = open_conversation(tc)
        with tc.websocket_connect("/ws") as ws:
            assert ws.receive_json()["type"] == "server_hello"
            subscribe(ws, conversation_id)
            _send(tc, conversation_id, "prm_extended")
            received_transcript: list[str] = []
            received_work: list[str] = []
            seen_types: set[str] = set()
            turn_ended = idle = False
            for _ in range(200):
                raw = ws.receive_text()
                frame = json.loads(raw)
                seen_types.add(frame["type"])
                if frame["type"] in _TRANSCRIPT_FRAMES:
                    received_transcript.append(raw)
                    if (
                        frame["type"] == "transcript.ops"
                        and frame.get("session_id") == conversation_id
                        and any(
                            op["op"] == "turn.upsert" and op["turn"]["state"] != "running"
                            for op in frame["payload"]["ops"]
                        )
                    ):
                        turn_ended = True
                elif (
                    frame["type"] == "event.session.work_changed"
                    and frame.get("session_id") == conversation_id
                ):
                    received_work.append(raw)
                    if not frame["payload"]["busy"]:
                        idle = True
                if turn_ended and idle:
                    break
            else:
                raise AssertionError("没等到这一轮收尾与空闲两帧")

            missing = str(uuid.uuid4())
            subscribe(ws, missing, frame_id="probe")
            probe = _ack(ws, "probe")
        settled(tc, conversation_id)

    assert {json.loads(raw)["type"] for raw in received_transcript} == set(_TRANSCRIPT_FRAMES)
    assert received_transcript == sent_transcript[: len(received_transcript)]
    mine_work = [raw for raw in sent_work if json.loads(raw)["session_id"] == conversation_id]
    assert received_work == mine_work[: len(received_work)]
    assert (
        json.loads(received_work[0])["payload"]["busy"],
        json.loads(received_work[-1])["payload"]["busy"],
    ) == (True, False)
    assert "event.session.something_new" not in seen_types
    assert probe["payload"]["not_found"] == [missing]


def test_a_dropped_transcript_upstream_closes_the_browser_with_1001_and_releases_the_pins(
    ws_agent_app: FastAPI, pg_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    dropping = threading.Event()
    receive = TranscriptChannel.receive

    async def flaky(channel: TranscriptChannel) -> Any:
        frame = await receive(channel)
        if dropping.is_set():
            raise StreamClosed(1012, "测试里断开")
        return frame

    monkeypatch.setattr(TranscriptChannel, "receive", flaky)
    live: LiveConversations = ws_agent_app.state.live_conversations
    with TestClient(ws_agent_app) as tc:
        sign_in(tc, pg_url)
        conversation_id = open_conversation(tc)
        with tc.websocket_connect("/ws") as ws:
            assert ws.receive_json()["type"] == "server_hello"
            subscribe(ws, conversation_id, frame_id="s1")
            until(ws, "transcript.reset")
            assert live.pinned(conversation_id)
            dropping.set()
            subscribe(ws, conversation_id, frame_id="s2")
            assert _closed_with(ws) == 1001
        _wait_released(live, conversation_id)


def test_dropped_event_stream_closes_existing_and_mid_outage_browsers_then_reconnects(
    ws_agent_app: FastAPI, pg_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    dropping = threading.Event()
    holding = threading.Event()
    reconnecting = threading.Event()
    released = threading.Event()
    following = EventStream.__anext__
    connect_events = RuntimeClient.connect_events

    async def flaky(stream: EventStream) -> Any:
        event = await following(stream)
        if dropping.is_set():
            dropping.clear()
            raise StreamClosed(1012, "测试里断开")
        return event

    @asynccontextmanager
    async def held(client: RuntimeClient) -> AsyncGenerator[EventStream]:
        if holding.is_set():
            reconnecting.set()
            while not released.is_set():
                await asyncio.sleep(0.01)
        async with connect_events(client) as events:
            yield events

    monkeypatch.setattr(EventStream, "__anext__", flaky)
    monkeypatch.setattr(RuntimeClient, "connect_events", held)
    events = ws_agent_app.state.runtime_events

    async def reconnected() -> None:
        await asyncio.wait_for(events.wait_connected(), 10)

    with TestClient(ws_agent_app) as tc:
        sign_in(tc, pg_url)
        conversation_id = open_conversation(tc)
        holding.set()
        with tc.websocket_connect("/ws") as first, tc.websocket_connect("/ws") as second:
            assert first.receive_json()["type"] == "server_hello"
            assert second.receive_json()["type"] == "server_hello"
            dropping.set()
            _send(tc, conversation_id, "prm_drop")
            assert _closed_with(first) == 1001
            assert _closed_with(second) == 1001
        assert reconnecting.wait(10), "事件流没有开始重连"
        try:
            with tc.websocket_connect("/ws") as during:
                assert during.receive_json()["type"] == "server_hello"
                released.set()
                assert tc.portal is not None
                tc.portal.call(reconnected)
                subscribe(during, str(uuid.uuid4()), frame_id="probe")
                assert _closed_before_ack(during, "probe") == 1001
        finally:
            released.set()
        settled(tc, conversation_id)

        with tc.websocket_connect("/ws") as again:
            assert again.receive_json()["type"] == "server_hello"
            _send(tc, conversation_id, "prm_after")
            busy = until(again, "event.session.work_changed")

    assert busy["session_id"] == conversation_id


def test_an_overflowed_connection_ends_even_with_a_local_ack_pending(
    ws_agent_app: FastAPI, pg_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    connections: list[Any] = []
    add = LiveConnections.add
    agent_of = ConversationService.agent_of
    blocked = str(uuid.uuid4())
    looking_up = threading.Event()
    released = threading.Event()

    def recording_add(live: LiveConnections, connection: Any) -> None:
        connections.append(connection)
        add(live, connection)

    async def held_agent_of(
        service: ConversationService, principal: Principal, conversation_id: str, *, writing: bool
    ) -> str:
        if conversation_id == blocked:
            looking_up.set()
            while not released.is_set():
                await asyncio.sleep(0.01)
        return await agent_of(service, principal, conversation_id, writing=writing)

    monkeypatch.setattr(LiveConnections, "add", recording_add)
    monkeypatch.setattr(ConversationService, "agent_of", held_agent_of)
    live: LiveConversations = ws_agent_app.state.live_conversations

    def offer(times: int) -> None:
        [connection] = connections
        for _ in range(times):
            connection.offer(Ping(timestamp=timestamp_now(), payload=PingPayload(nonce="fill")))

    with TestClient(ws_agent_app) as tc:
        sign_in(tc, pg_url)
        conversation_id = open_conversation(tc)
        with tc.websocket_connect("/ws") as ws:
            assert ws.receive_json()["type"] == "server_hello"
            subscribe(ws, conversation_id, frame_id="s1")
            _ack(ws, "s1")
            assert live.pinned(conversation_id)
            subscribe(ws, blocked, frame_id="held")
            try:
                assert looking_up.wait(10), "读循环没有去核可见性"
                assert tc.portal is not None
                tc.portal.call(offer, MAX_EVENT_BUFFER + 1)
                assert _closed_with(ws) == 1013
                tc.portal.call(offer, MAX_EVENT_BUFFER)
            finally:
                released.set()
            _wait_released(live, conversation_id)


async def _seed_film(pg_url: str, namespace: str) -> None:
    async with connected(pg_url) as conn:
        for path, content in (("film.icml", FILM), ("film.icrun", RUN)):
            await conn.execute(
                text(
                    "INSERT INTO agent_runtime.workspace_files "
                    "(namespace, path, content, version, created_at, updated_at) "
                    "VALUES (:ns, :path, :content, 1, now(), now())"
                ),
                {"ns": namespace, "path": path, "content": content},
            )


def test_plugin_and_page_file_writes_reach_the_subscribed_browser(
    ws_agent_app: FastAPI, pg_url: str
) -> None:
    with TestClient(ws_agent_app) as tc:
        sign_in(tc, pg_url)
        created = tc.post("/conversations", json={"agentId": JOTTER})
        assert created.status_code == 201, created.text
        jotter_conv = str(created.json()["conversation"]["id"])
        film_conv = open_conversation(tc)
        owner = tc.get("/users/me").json()["user"]["id"]
        asyncio.run(_seed_film(pg_url, f"{owner}/{film_conv}"))

        with tc.websocket_connect("/ws") as ws, tc.websocket_connect("/ws") as bystander:
            assert ws.receive_json()["type"] == "server_hello"
            assert bystander.receive_json()["type"] == "server_hello"
            subscribe(ws, jotter_conv, grade="turn", frame_id="s-jot")
            assert _ack(ws, "s-jot")["payload"]["accepted"] == [jotter_conv]
            _send(tc, jotter_conv, "prm_jot")
            jot_changed = until(ws, "event.fs.changed", tries=200)
            settled(tc, jotter_conv)

            subscribe(bystander, open_conversation(tc), grade="off", frame_id="probe")
            bystander_first = next(
                frame
                for frame in iter(bystander.receive_json, None)
                if frame["type"] in {"ack", "event.fs.changed"}
            )

            subscribe(ws, film_conv, grade="off", frame_id="s-film")
            assert _ack(ws, "s-film")["payload"]["accepted"] == [film_conv]
            edited = tc.put(
                f"/conversations/{film_conv}/film/aspect-ratio",
                json={"filmVersion": 1, "aspectRatio": "9:16"},
            )
            assert edited.status_code == 200, edited.text
            film_changed = until(ws, "event.fs.changed")

    assert set(jot_changed) == {"type", "session_id", "timestamp", "payload"}
    assert jot_changed["session_id"] == jotter_conv
    assert jot_changed["payload"] == {"changes": [{"path": JOTTED, "change": "created"}]}
    assert (bystander_first["type"], bystander_first["id"]) == ("ack", "probe")
    assert film_changed["payload"]["changes"] == [{"path": "film.icml", "change": "modified"}]
