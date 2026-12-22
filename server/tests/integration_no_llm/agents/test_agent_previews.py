from __future__ import annotations

import asyncio
import json
import time
import uuid
from collections.abc import AsyncGenerator, AsyncIterator, Callable
from typing import Any

import httpx
import pytest
from agent_runtime.plugins.base import PluginRegistry
from agent_runtime.transcript.turns import MAIN_AGENT_ID, ToolCall
from fastapi import FastAPI
from pydantic_ai.capabilities import Capability
from pydantic_ai.messages import ModelMessage
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.tools import Tool
from sqlalchemy import text
from starlette.testclient import TestClient

from iclip.platform.runtime_api.client import RuntimeClient, RuntimeUnavailable
from tests.helpers.agents import AgentSeed
from tests.helpers.app import TEST_MODEL_NAME, make_client, new_conversation, settled
from tests.helpers.auth import register_and_login
from tests.helpers.pg import connected
from tests.helpers.plugins import FixedPlugin
from tests.helpers.ws import AGENT_ID, open_conversation, sign_in_as, until

PROMPT = {"prompt_id": "prm_preview", "content": [{"type": "text", "text": "试一下"}]}
OTHER_AGENT = "director"


@pytest.fixture
def agent_seeds() -> tuple[AgentSeed, ...]:
    return (AgentSeed(AGENT_ID), AgentSeed(OTHER_AGENT))


async def grant(pg_url: str, username: str, permissions: list[str]) -> None:
    async with connected(pg_url) as conn:
        await conn.execute(
            text(
                "UPDATE iclip.users SET roles = '[\"editor\"]'::jsonb,"
                " direct_permissions = CAST(:p AS jsonb) WHERE username = :u"
            ),
            {"p": json.dumps(permissions), "u": username},
        )


ROLES: dict[str, list[str]] = {
    "owner": ["agent:manage"],
    "other_admin": ["agent:manage"],
    "governor": ["users:manage"],
    "plain": [],
}


@pytest.fixture
async def people(app: FastAPI, pg_url: str) -> AsyncGenerator[dict[str, httpx.AsyncClient]]:
    clients: dict[str, httpx.AsyncClient] = {}
    try:
        for name, permissions in ROLES.items():
            client = make_client(app)
            await client.__aenter__()
            clients[name] = client
            await register_and_login(client, username=name, email=f"{name}@example.com")
            await grant(pg_url, name, permissions)
        yield clients
    finally:
        for client in clients.values():
            await client.__aexit__(None, None, None)


async def open_preview(
    client: httpx.AsyncClient, agent_id: str = AGENT_ID, body: dict[str, Any] | None = None
) -> httpx.Response:
    return await client.post(f"/agents/{agent_id}/previews", json=body)


async def a_preview(client: httpx.AsyncClient, agent_id: str = AGENT_ID) -> str:
    opened = await open_preview(client, agent_id)
    assert opened.status_code == 201, opened.text
    return str(opened.json()["id"])


Route = Callable[[str], tuple[str, str, dict[str, Any] | None]]

ROUTES: dict[str, Route] = {
    "transcript": lambda s: ("GET", f"/conversations/{s}/transcript", None),
    "ops": lambda s: ("GET", f"/conversations/{s}/transcript/ops?since_seq=0", None),
    "status": lambda s: ("GET", f"/conversations/{s}/status", None),
    "queue": lambda s: ("GET", f"/conversations/{s}/prompts", None),
    "files": lambda s: ("GET", f"/conversations/{s}/workspace/files", None),
    "send": lambda s: (
        "POST",
        f"/conversations/{s}/prompts",
        {"prompt_id": f"prm_{uuid.uuid4().hex[:8]}", "content": PROMPT["content"]},
    ),
    "abort": lambda s: ("POST", f"/conversations/{s}:abort", None),
}
ALL_OK = dict.fromkeys(ROUTES, 200) | {"abort": 204}
ALL_HIDDEN = dict.fromkeys(ROUTES, 404)


async def statuses(client: httpx.AsyncClient, session_id: str) -> dict[str, int]:
    found: dict[str, int] = {}
    for name, route in ROUTES.items():
        method, path, body = route(session_id)
        found[name] = (await client.request(method, path, json=body)).status_code
    if found["send"] == 200:
        await settled(client, session_id)
    return found


async def test_preview_creation_permissions_isolation_and_fixed_title(
    people: dict[str, httpx.AsyncClient], pg_url: str
) -> None:
    owner = people["owner"]
    for name in ("governor", "plain"):
        assert (await open_preview(people[name])).status_code == 403

    version_id = (await owner.get(f"/agents/{AGENT_ID}")).json()["activeVersion"]["id"]
    draft = await open_preview(owner)
    assert draft.status_code == 201 and set(draft.json()) == {
        "id",
        "agentId",
        "versionId",
        "createdAt",
    }
    assert (draft.json()["agentId"], draft.json()["versionId"]) == (AGENT_ID, None)
    assert (await open_preview(owner, "nobody")).status_code == 404
    foreign = await open_preview(owner, body={"versionId": str(uuid.uuid4())})
    assert foreign.status_code == 422 and AGENT_ID in foreign.json()["detail"]

    pinned = await open_preview(owner, body={"versionId": version_id})
    assert (pinned.status_code, pinned.json()["versionId"]) == (201, version_id)
    preview = pinned.json()["id"]
    assert (await owner.get(f"/conversations/{draft.json()['id']}/status")).status_code == 404

    # Fixed title & hidden from conversation list
    assert (await owner.post(f"/conversations/{preview}/prompts", json=PROMPT)).status_code == 200
    await settled(owner, preview)
    page = (await owner.get(f"/conversations/{preview}/transcript")).json()
    assert [t["turnId"] for t in page["items"]] == ["t1"]
    assert (await owner.get(f"/conversations/{preview}/status")).json() == {"status": "completed"}
    assert page["title"] == "测试预览"
    assert page["owner_user_id"] == (await owner.get("/users/me")).json()["user"]["id"]
    assert (page["deleted_at"], page["forked_from"]) == (None, None)
    assert (await owner.get(f"/conversations/{preview}")).status_code == 404
    assert (await owner.get("/conversations")).json()["ungroupedCount"] == 0

    # Isolation vs normal conversation + permission revocation
    conversation = await new_conversation(owner, AGENT_ID)
    assert await statuses(owner, preview) == ALL_OK
    for name in ("other_admin", "governor", "plain"):
        assert await statuses(people[name], preview) == ALL_HIDDEN, name
    gov = await statuses(people["governor"], conversation)
    assert (gov["transcript"], gov["status"], gov["files"], gov["send"]) == (200, 200, 200, 404)
    assert await statuses(people["other_admin"], conversation) == ALL_HIDDEN

    await grant(pg_url, "owner", [])
    assert await statuses(owner, preview) == ALL_HIDDEN
    assert await statuses(owner, conversation) == ALL_OK


async def test_preview_replacement_per_agent_isolation_abort_failure_and_concurrency(
    people: dict[str, httpx.AsyncClient], pg_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner, other = people["owner"], people["other_admin"]
    old = await a_preview(owner)
    new = await a_preview(owner)
    assert new != old and await _preview_rows(pg_url) == {(new, "owner", AGENT_ID, None)}
    assert await statuses(owner, old) == ALL_HIDDEN
    assert await statuses(owner, new) == ALL_OK
    assert {old, new} <= await _preview_sessions(pg_url)

    # Failed abort leaves current preview intact and retry replaces it
    rows, sessions = await _preview_rows(pg_url), await _preview_sessions(pg_url)

    async def unavailable(_self: RuntimeClient, _session_id: uuid.UUID) -> None:
        raise RuntimeUnavailable("运行时暂时不可用")

    with monkeypatch.context() as patch:
        patch.setattr(RuntimeClient, "abort_session", unavailable)
        assert (await open_preview(owner)).status_code == 503
    assert await _preview_rows(pg_url) == rows
    assert (await owner.get(f"/conversations/{new}/status")).status_code == 200
    (leftover,) = await _preview_sessions(pg_url) - sessions
    assert (await owner.get(f"/conversations/{leftover}/status")).status_code == 404

    # Concurrent opens leave exactly one current preview
    first, second = await asyncio.gather(open_preview(owner), open_preview(owner))
    assert (first.status_code, second.status_code) == (201, 201)
    ((kept, _, _, _),) = await _preview_rows(pg_url)
    (lost,) = {str(first.json()["id"]), str(second.json()["id"])} - {kept}
    assert (await owner.get(f"/conversations/{lost}/status")).status_code == 404
    assert (await owner.get(f"/conversations/{kept}/status")).status_code == 200

    # One current preview per (person, agent)
    theirs = await a_preview(other)
    mine_elsewhere = await a_preview(owner, OTHER_AGENT)
    assert await _preview_rows(pg_url) == {
        (kept, "owner", AGENT_ID, None),
        (theirs, "other_admin", AGENT_ID, None),
        (mine_elsewhere, "owner", OTHER_AGENT, None),
    }


class TestReplacingAnActivePreview:
    @pytest.fixture
    def model_entered(self) -> asyncio.Event:
        return asyncio.Event()

    @pytest.fixture
    def model_released(self) -> asyncio.Event:
        return asyncio.Event()

    @pytest.fixture
    def models(
        self, model_entered: asyncio.Event, model_released: asyncio.Event
    ) -> dict[str, FunctionModel]:
        async def respond(_messages: list[ModelMessage], _info: AgentInfo) -> AsyncIterator[str]:
            yield "正在生成"
            model_entered.set()
            await model_released.wait()
            yield "完成"

        return {TEST_MODEL_NAME: FunctionModel(stream_function=respond)}

    async def test_active_preview_ignores_bad_or_other_opens_and_aborts_on_replace(
        self,
        people: dict[str, httpx.AsyncClient],
        pg_url: str,
        model_entered: asyncio.Event,
        model_released: asyncio.Event,
    ) -> None:
        owner = people["owner"]
        preview = await a_preview(owner)
        try:
            assert (
                await owner.post(f"/conversations/{preview}/prompts", json=PROMPT)
            ).status_code == 200
            await asyncio.wait_for(model_entered.wait(), timeout=5)
            assert (
                await owner.post(
                    f"/conversations/{preview}/prompts",
                    json={**PROMPT, "prompt_id": "prm_queued"},
                )
            ).status_code == 200
            active = {"prm_preview": "running", "prm_queued": "queued"}
            assert await _prompt_states(pg_url, preview) == active

            # Invalid target or previews for other agents/users leave active run untouched
            assert (
                await open_preview(owner, body={"versionId": str(uuid.uuid4())})
            ).status_code == 422
            for client, agent_id in ((people["other_admin"], AGENT_ID), (owner, OTHER_AGENT)):
                assert (await open_preview(client, agent_id)).status_code == 201
            assert await _prompt_states(pg_url, preview) == active

            assert (await open_preview(owner)).status_code == 201
            await _wait_for_prompt_states(
                pg_url, preview, {"prm_preview": "aborted", "prm_queued": "aborted"}
            )
            assert (await owner.get(f"/conversations/{preview}/status")).status_code == 404
        finally:
            model_released.set()


def _pending_approvals(app: FastAPI, conversation_id: str) -> list[ToolCall]:
    turns = app.state.live_conversations.agent(conversation_id, MAIN_AGENT_ID).turns
    return [
        item
        for turn in turns
        for item in turn.items
        if isinstance(item, ToolCall) and item.approval and item.approval.state == "pending"
    ]


class TestReplacingAnAwaitingPreview:
    @pytest.fixture
    def agent_seeds(self) -> tuple[AgentSeed, ...]:
        return (AgentSeed(AGENT_ID, plugins=("approval",)),)

    @pytest.fixture
    def runtime_plugins(self) -> PluginRegistry:
        def approved_action() -> str:
            return "已执行"

        capability = Capability[Any](
            id="approval", tools=[Tool(approved_action, requires_approval=True)]
        )
        return {"approval": FixedPlugin.bind(name="approval", capabilities=(capability,))}

    async def test_replacing_cancels_the_pending_approval_and_discards_the_queue(
        self, people: dict[str, httpx.AsyncClient], pg_url: str, app: FastAPI
    ) -> None:
        owner = people["owner"]
        preview = await a_preview(owner)
        assert (
            await owner.post(f"/conversations/{preview}/prompts", json=PROMPT)
        ).status_code == 200
        await _wait_for_prompt_states(pg_url, preview, {"prm_preview": "awaiting"})
        assert (
            await owner.post(
                f"/conversations/{preview}/prompts", json={**PROMPT, "prompt_id": "prm_queued"}
            )
        ).status_code == 200
        assert _pending_approvals(app, preview)

        assert (await open_preview(owner)).status_code == 201
        await _wait_for_prompt_states(
            pg_url, preview, {"prm_preview": "aborted", "prm_queued": "aborted"}
        )
        assert not _pending_approvals(app, preview)
        assert (await owner.get(f"/conversations/{preview}/status")).status_code == 404


async def _preview_rows(pg_url: str) -> set[tuple[str, str, str, str | None]]:
    async with connected(pg_url) as conn:
        rows = await conn.execute(
            text(
                "SELECT p.id, u.username, p.agent_id, p.version_id FROM iclip.agent_previews p"
                " JOIN iclip.users u ON u.id = p.owner_user_id"
            )
        )
        return {
            (str(r.id), r.username, r.agent_id, None if r.version_id is None else str(r.version_id))
            for r in rows
        }


async def _preview_sessions(pg_url: str) -> set[str]:
    async with connected(pg_url) as conn:
        rows = await conn.execute(
            text("SELECT id FROM agent_runtime.sessions WHERE preview_agent_id IS NOT NULL")
        )
        return {str(row.id) for row in rows}


async def _wait_for_prompt_states(pg_url: str, preview: str, expected: dict[str, str]) -> None:
    states: dict[str, str] = {}
    for _ in range(200):
        states = await _prompt_states(pg_url, preview)
        if states == expected:
            return
        await asyncio.sleep(0.02)
    assert states == expected


async def _prompt_states(pg_url: str, preview: str) -> dict[str, str]:
    async with connected(pg_url) as conn:
        rows = await conn.execute(
            text(
                "SELECT prompt_id, status FROM agent_runtime.agent_jobs"
                " WHERE conversation_id = :preview"
            ),
            {"preview": preview},
        )
        return {row.prompt_id: row.status for row in rows}


def _grant_sync(pg_url: str, username: str, permissions: list[str]) -> None:
    asyncio.run(grant(pg_url, username, permissions))


def test_preview_ws_subscription_owner_only_silent_activity_and_replaced_hidden(
    ws_agent_app: FastAPI, pg_url: str
) -> None:
    with TestClient(ws_agent_app) as tc:
        owner = sign_in_as(tc, pg_url, username="owner", roles=("editor",))
        governor = sign_in_as(tc, pg_url, username="governor", roles=("editor",))
        _grant_sync(pg_url, "owner", ["agent:manage"])
        _grant_sync(pg_url, "governor", ["users:manage"])
        old = tc.post(f"/agents/{AGENT_ID}/previews", headers=owner).json()["id"]
        preview = tc.post(f"/agents/{AGENT_ID}/previews", headers=owner).json()["id"]
        conversation = open_conversation(tc, headers=owner)

        with (
            tc.websocket_connect("/ws", headers=owner) as mine,
            tc.websocket_connect("/ws", headers=governor) as theirs,
        ):
            for ws in (mine, theirs):
                assert ws.receive_json()["type"] == "server_hello"
                ws.send_json(
                    {
                        "type": "subscribe_v2",
                        "id": "s1",
                        "payload": {"session_id": preview, "transcript": {"main": "off"}},
                    }
                )
            assert until(mine, "ack")["payload"]["accepted"] == [preview]
            assert until(theirs, "ack")["payload"]["not_found"] == [preview]

            # Replaced preview cannot be subscribed
            mine.send_json(
                {
                    "type": "subscribe_v2",
                    "id": "s2",
                    "payload": {"session_id": old, "transcript": {"main": "off"}},
                }
            )
            assert until(mine, "ack")["payload"]["not_found"] == [old]

            for session_id, prompt_id in ((preview, "prm_p"), (conversation, "prm_c")):
                sent = tc.post(
                    f"/conversations/{session_id}/prompts",
                    json={"prompt_id": prompt_id, "content": PROMPT["content"]},
                    headers=owner,
                )
                assert sent.status_code == 200, sent.text
                _settled(tc, session_id, owner)
            for ws in (mine, theirs):
                assert until(ws, "event.session.work_changed")["session_id"] == conversation


def _settled(tc: TestClient, session_id: str, headers: dict[str, str], tries: int = 200) -> None:
    for _ in range(tries):
        queue = tc.get(f"/conversations/{session_id}/prompts", headers=headers).json()
        if queue["active"] is None and not queue["queued"]:
            return
        time.sleep(0.02)
    raise AssertionError("没跑完")
