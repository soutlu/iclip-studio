from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncGenerator, Mapping
from datetime import datetime
from typing import Any

import httpx
import pytest
from agent_runtime.assembly.config_services import ConfigServices
from agent_runtime.config.model_providers.schemas import DefaultModelIn
from fastapi import FastAPI
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart
from pydantic_ai.models import Model
from pydantic_ai.models.function import AgentInfo, FunctionModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine
from starlette.testclient import TestClient

from tests.helpers.agents import TEST_PROVIDER, AgentSeed
from tests.helpers.app import TEST_MODEL_NAME, new_conversation
from tests.helpers.auth import login_as_editor
from tests.helpers.references import plant_user
from tests.helpers.runtime_backed import RUNTIME_INTERNAL_TOKEN, config_services_of
from tests.helpers.ws import AGENT_ID, open_conversation, sign_in, until

TOKEN = RUNTIME_INTERNAL_TOKEN
AUTHORIZED = {"Authorization": f"Bearer {TOKEN}"}
IDLE = {"busy": False, "pending_interaction": "none"}


@pytest.fixture
def agent_seeds() -> tuple[AgentSeed, ...]:
    return (AgentSeed(AGENT_ID),)


@pytest.fixture
async def title_gate() -> AsyncGenerator[asyncio.Event]:
    gate = asyncio.Event()
    gate.set()
    try:
        yield gate
    finally:
        gate.set()


@pytest.fixture
def models(title_gate: asyncio.Event) -> Mapping[str, Model]:
    async def titled(_messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        await title_gate.wait()
        return ModelResponse(parts=[TextPart("「连衣裙短视频」")])

    return {TEST_MODEL_NAME: FunctionModel(function=titled)}


def gate_body(owner: uuid.UUID) -> dict[str, Any]:
    return {
        "session_id": str(uuid.uuid4()),
        "owner_user_id": str(owner),
        "user_name": "logan",
        "prompt_id": "prm_1",
        "run_id": None,
    }


async def grant(engine: AsyncEngine, user_id: uuid.UUID, permissions: list[str]) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE iclip.users SET direct_permissions = CAST(:p AS jsonb) WHERE id = :id"),
            {"p": json.dumps(permissions), "id": user_id},
        )


async def set_default_llm(services: ConfigServices) -> None:
    providers = services.model_providers
    found = await providers.resolved(TEST_PROVIDER)
    assert found is not None
    await providers.set_default_model(
        "llm", DefaultModelIn(provider_id=found.provider.id, model_name=TEST_MODEL_NAME)
    )


async def test_a_missing_or_wrong_bearer_is_401_in_the_error_envelope(
    client: httpx.AsyncClient, engine: AsyncEngine
) -> None:
    owner = await plant_user(engine, "logan")
    for headers in (
        {},
        {"Authorization": f"Bearer {TOKEN[:-1]}x"},
        {"Authorization": f"Basic {TOKEN}"},
    ):
        gate = await client.post(
            "/internal/runtime/hooks/gate", json=gate_body(owner), headers=headers
        )
        services = await client.get("/internal/runtime/plugins/services", headers=headers)
        assert (gate.status_code, services.status_code) == (401, 401)
        assert gate.json() == {"detail": "运行时内部接口的令牌不对"}


async def test_hook_payload_tolerates_unknown_fields_and_rejects_malformed_bodies(
    client: httpx.AsyncClient, engine: AsyncEngine
) -> None:
    owner = await plant_user(engine, "logan")
    valid: list[tuple[str, dict[str, Any]]] = [
        ("gate", gate_body(owner)),
        (
            "run-started",
            {"session_id": str(uuid.uuid4()), "run_id": "r", "activity": IDLE, "preview": True},
        ),
        ("turn-started", {"session_id": str(uuid.uuid4()), "text": "做视频", "preview": True}),
    ]
    for path, known in valid:
        hook = await client.post(
            f"/internal/runtime/hooks/{path}",
            json={**known, "added_later": 1},
            headers=AUTHORIZED,
        )
        assert hook.status_code == 204, hook.text
        assert hook.content == b""

    malformed: list[tuple[str, bytes]] = [
        ("gate", b'{"session_id": "not-a-uuid"}'),
        ("run-started", b'{"session_id": "00000000-0000-0000-0000-000000000001"}'),
        ("turn-started", b"not json"),
    ]
    for path, body in malformed:
        hook = await client.post(
            f"/internal/runtime/hooks/{path}", content=body, headers=AUTHORIZED
        )
        assert hook.status_code == 422, hook.text
        assert isinstance(hook.json()["detail"], str)


async def test_the_gate_checks_owner_existence_active_state_and_preview_permission(
    client: httpx.AsyncClient, engine: AsyncEngine
) -> None:
    unknown = await client.post(
        "/internal/runtime/hooks/gate", json=gate_body(uuid.uuid4()), headers=AUTHORIZED
    )
    assert (unknown.status_code, unknown.json()) == (404, {"detail": "用户不存在"})

    owner = await plant_user(engine, "logan")
    active = await client.post(
        "/internal/runtime/hooks/gate", json=gate_body(owner), headers=AUTHORIZED
    )
    assert (active.status_code, active.content) == (204, b"")

    no_manage = await client.post(
        "/internal/runtime/hooks/gate",
        json={**gate_body(owner), "preview": True},
        headers=AUTHORIZED,
    )
    assert no_manage.status_code == 403
    await grant(engine, owner, ["agent:manage"])
    with_manage = await client.post(
        "/internal/runtime/hooks/gate",
        json={**gate_body(owner), "preview": True},
        headers=AUTHORIZED,
    )
    assert with_manage.status_code == 204

    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE iclip.users SET is_active = false WHERE id = :id"), {"id": owner}
        )
    deactivated = await client.post(
        "/internal/runtime/hooks/gate", json=gate_body(owner), headers=AUTHORIZED
    )
    assert (deactivated.status_code, deactivated.json()) == (403, {"detail": "账号已停用"})


def test_run_started_records_the_run_broadcasts_activity_and_ignores_unknown_activity_fields(
    ws_agent_app: FastAPI, pg_url: str
) -> None:
    with TestClient(ws_agent_app) as tc:
        sign_in(tc, pg_url)
        conversation_id = open_conversation(tc)
        marked = tc.put(f"/conversations/{conversation_id}/completion", json={"completed": True})
        assert marked.status_code == 200, marked.text
        before = marked.json()["conversation"]

        with tc.websocket_connect("/ws") as ws:
            assert ws.receive_json()["type"] == "server_hello"
            started = tc.post(
                "/internal/runtime/hooks/run-started",
                json={
                    "session_id": conversation_id,
                    "run_id": "run-from-runtime",
                    "activity": {"busy": True, "pending_interaction": "approval"},
                },
                headers=AUTHORIZED,
            )
            assert started.status_code == 204, started.text
            updated = until(ws, "event.session.updated")

        row = tc.get(f"/conversations/{conversation_id}").json()["conversation"]
        tolerated = tc.post(
            "/internal/runtime/hooks/run-started",
            json={
                "session_id": conversation_id,
                "run_id": "run-from-newer-runtime",
                "activity": {**IDLE, "added_later": 1},
            },
            headers=AUTHORIZED,
        )
        newer = tc.get(f"/conversations/{conversation_id}").json()["conversation"]

    assert updated["session_id"] == conversation_id
    assert updated["payload"]["lastRunId"] == "run-from-runtime"
    assert updated["payload"]["completedAt"] is None
    assert updated["payload"]["activity"] == {
        "busy": True,
        "pendingInteraction": "approval",
        "lastTurnReason": None,
    }
    assert (row["lastRunId"], row["completedAt"]) == ("run-from-runtime", None)
    assert datetime.fromisoformat(row["updatedAt"]) > datetime.fromisoformat(before["updatedAt"])
    assert tolerated.status_code == 204, tolerated.text
    assert newer["lastRunId"] == "run-from-newer-runtime"


async def test_run_started_handles_preview_and_deleted_conversations(
    client: httpx.AsyncClient, pg_url: str
) -> None:
    unknown_body = {"session_id": str(uuid.uuid4()), "run_id": "run-preview", "activity": IDLE}
    plain = await client.post(
        "/internal/runtime/hooks/run-started", json=unknown_body, headers=AUTHORIZED
    )
    preview = await client.post(
        "/internal/runtime/hooks/run-started",
        json={**unknown_body, "preview": True},
        headers=AUTHORIZED,
    )
    assert (plain.status_code, preview.status_code) == (404, 204)

    await login_as_editor(client, pg_url)
    conversation_id = await new_conversation(client, AGENT_ID)
    assert (await client.delete(f"/conversations/{conversation_id}")).status_code == 204
    deleted = await client.post(
        "/internal/runtime/hooks/run-started",
        json={"session_id": conversation_id, "run_id": "run-late", "activity": IDLE},
        headers=AUTHORIZED,
    )
    assert deleted.status_code == 404


async def test_turn_started_names_asynchronously_once_and_skips_preview_and_deleted(
    app: FastAPI, client: httpx.AsyncClient, pg_url: str, title_gate: asyncio.Event
) -> None:
    await set_default_llm(config_services_of(app))
    await login_as_editor(client, pg_url)
    conversation_id = await new_conversation(client, AGENT_ID)
    before = (await client.get(f"/conversations/{conversation_id}")).json()["conversation"]
    body = {"session_id": conversation_id, "text": "给新款连衣裙做一条 15 秒的短视频"}

    preview_conv = await new_conversation(client, AGENT_ID)
    preview_turn = await client.post(
        "/internal/runtime/hooks/turn-started",
        json={"session_id": preview_conv, "text": body["text"], "preview": True},
        headers=AUTHORIZED,
    )
    await app.state.turn_naming.wait()
    assert preview_turn.status_code == 204
    assert (await client.get(f"/conversations/{preview_conv}")).json()["conversation"][
        "title"
    ] == "新对话"

    title_gate.clear()
    first = await client.post("/internal/runtime/hooks/turn-started", json=body, headers=AUTHORIZED)
    pending = (await client.get(f"/conversations/{conversation_id}")).json()["conversation"]
    title_gate.set()
    await app.state.turn_naming.wait()
    named = (await client.get(f"/conversations/{conversation_id}")).json()["conversation"]
    assert first.status_code == 204
    assert pending["title"] == before["title"]
    assert named["title"] == "连衣裙短视频"

    renamed = await client.patch(f"/conversations/{conversation_id}", json={"title": "我改的"})
    assert renamed.status_code == 200, renamed.text
    second = await client.post(
        "/internal/runtime/hooks/turn-started", json=body, headers=AUTHORIZED
    )
    await app.state.turn_naming.wait()
    kept = (await client.get(f"/conversations/{conversation_id}")).json()["conversation"]
    assert second.status_code == 204
    assert kept["title"] == "我改的"

    assert (await client.delete(f"/conversations/{conversation_id}")).status_code == 204
    deleted = await client.post(
        "/internal/runtime/hooks/turn-started", json=body, headers=AUTHORIZED
    )
    assert deleted.status_code == 204, deleted.text
