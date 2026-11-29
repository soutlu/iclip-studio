from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator, Mapping
from pathlib import Path
from typing import Any

import httpx
import pytest
from agent_runtime.assembly.config_services import ConfigServices
from agent_runtime.config.agent_config.schemas import AgentCreateIn, AgentUpdateIn
from agent_runtime.config.model_providers.schemas import CustomModelCreateIn, DefaultModelIn
from fastapi import FastAPI
from pydantic_ai.capabilities import Capability
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart
from pydantic_ai.models import Model
from pydantic_ai.models.function import AgentInfo, FunctionModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.conversations.schemas import DEFAULT_TITLE
from tests.helpers.agents import (
    AgentSeed,
    Seeded,
    agent_config,
    model_builder,
    save_and_publish,
    seed_agents,
)
from tests.helpers.app import TEST_MODEL_NAME, make_client, make_runtime_config, settled
from tests.helpers.auth import login_as_editor
from tests.helpers.model_providers import GOOD_KEY, KeyCheckingProbe
from tests.helpers.pg import connected
from tests.helpers.plugins import FixedPlugin
from tests.helpers.runtime import AGENT_ID
from tests.helpers.runtime_backed import build_backed_app, config_services_of

TITLE_MODEL = "title-model"


def _recording(name: str) -> FunctionModel:
    async def stream(_messages: list[ModelMessage], _info: AgentInfo) -> AsyncIterator[str]:
        yield "好的"

    def answer(_messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        return ModelResponse(parts=[TextPart("分镜脚本")])

    return FunctionModel(answer, stream_function=stream, model_name=name)


@pytest.fixture
def models() -> Mapping[str, Model]:
    return {name: _recording(name) for name in (TEST_MODEL_NAME, TITLE_MODEL)}


def services_of(app: FastAPI) -> ConfigServices:
    return config_services_of(app)


async def open_conversation(client: httpx.AsyncClient, agent_id: str = AGENT_ID) -> str:
    opened = await client.post("/conversations", json={"agentId": agent_id})
    assert opened.status_code == 201, opened.text
    return str(opened.json()["conversation"]["id"])


async def send(
    client: httpx.AsyncClient, conversation_id: str, words: str = "开始"
) -> httpx.Response:
    return await client.post(
        f"/conversations/{conversation_id}/prompts",
        json={
            "prompt_id": f"prm_{uuid.uuid4().hex[:8]}",
            "content": [{"type": "text", "text": words}],
        },
    )


async def run_once(client: httpx.AsyncClient, conversation_id: str) -> None:
    sent = await send(client, conversation_id)
    assert sent.status_code == 200, sent.text
    await settled(client, conversation_id)


async def session_version(pg_url: str, conversation_id: str) -> uuid.UUID | None:
    async with connected(pg_url) as conn:
        return (
            await conn.execute(
                text("SELECT agent_version_id FROM agent_runtime.sessions WHERE id = :id"),
                {"id": conversation_id},
            )
        ).scalar_one_or_none()


async def seed(
    app: FastAPI, engine: AsyncEngine, *seeds: AgentSeed, models: tuple[str, ...] = ()
) -> Seeded:
    seeded = await seed_agents(services_of(app), engine, seeds)
    for name in models:
        await services_of(app).model_providers.add_model(
            seeded.provider_id, CustomModelCreateIn(name=name, type="llm", api="chat")
        )
    return seeded


async def title_of(client: httpx.AsyncClient, conversation_id: str, *, expect: str) -> str:
    title = ""
    for _ in range(100):
        title = (await client.get(f"/conversations/{conversation_id}")).json()["conversation"][
            "title"
        ]
        if title == expect:
            return title
        await asyncio.sleep(0.02)
    return title


async def republish(app: FastAPI, seeded: Seeded, seed_: AgentSeed) -> uuid.UUID:
    services = services_of(app)
    skill_ids = [seeded.skills[skill.name] for skill in seed_.skills]
    version = await save_and_publish(
        services, seeded, seed_.agent_id, agent_config(seed_), skill_ids
    )
    seeded.versions[seed_.agent_id] = version
    return version


async def test_a_fork_keeps_the_source_version_unless_it_switches_agent(
    app: FastAPI, engine: AsyncEngine, pg_url: str
) -> None:
    seeded = await seed(app, engine, AgentSeed(AGENT_ID), AgentSeed("assistant"))
    async with make_client(app) as client:
        await login_as_editor(client, pg_url)
        source = await open_conversation(client)
        await run_once(client, source)
        await republish(app, seeded, AgentSeed(AGENT_ID, instructions="新版"))

        same = await client.post(f"/conversations/{source}:fork", json={"turn": 1})
        switched = await client.post(
            f"/conversations/{source}:fork", json={"turn": 1, "agentId": "assistant"}
        )

    assert same.status_code == switched.status_code == 201, (same.text, switched.text)
    v1 = await session_version(pg_url, source)
    assert await session_version(pg_url, same.json()["conversation"]["id"]) == v1
    assert (
        await session_version(pg_url, switched.json()["conversation"]["id"])
        == seeded.versions["assistant"]
    )


async def test_a_conversation_without_a_session_is_unavailable(
    app: FastAPI, engine: AsyncEngine, pg_url: str
) -> None:
    await seed(app, engine, AgentSeed(AGENT_ID))
    async with make_client(app) as client:
        await login_as_editor(client, pg_url)
        conversation_id = await open_conversation(client)
        async with connected(pg_url) as conn:
            await conn.execute(
                text("UPDATE agent_runtime.sessions SET agent_version_id = NULL WHERE id = :id"),
                {"id": conversation_id},
            )
        sent = await send(client, conversation_id)
        page = await client.get(f"/conversations/{conversation_id}/transcript")

    assert sent.status_code == 409
    assert sent.json()["code"] == "agent_unavailable"
    assert page.status_code == 200, "读历史照常"


async def test_only_listed_published_active_agents_open_conversations_and_reach_the_home_list(
    app: FastAPI, engine: AsyncEngine, pg_url: str
) -> None:
    seeded = await seed(
        app,
        engine,
        AgentSeed("helper", listed=False),
        AgentSeed("director"),
        AgentSeed(AGENT_ID),
        AgentSeed("retired"),
    )
    services = services_of(app)
    await services.agent_config.archive("retired", by=seeded.author)
    await services.agent_config.create(
        AgentCreateIn(id="drafting", name="drafting"), by=seeded.author
    )
    await services.agent_config.update("drafting", AgentUpdateIn(listed=True))

    async with make_client(app) as client:
        await login_as_editor(client, pg_url)
        home = (await client.get("/conversations/agents")).json()
        hidden = await client.post("/conversations", json={"agentId": "helper"})
        missing = await client.post("/conversations", json={"agentId": "nobody"})
        archived = await client.post("/conversations", json={"agentId": "retired"})
        unpublished = await client.post("/conversations", json={"agentId": "drafting"})

    assert [item["id"] for item in home["items"]] == ["director", AGENT_ID]
    assert home["default"] == "director"
    assert (hidden.status_code, missing.status_code) == (422, 422)
    assert (archived.status_code, unpublished.status_code) == (409, 409)
    assert "已归档" in archived.json()["detail"]


async def test_a_plugin_removed_from_the_code_makes_its_versions_unavailable(
    engine: AsyncEngine,
    pg_url: str,
    base_env: None,
    models: Mapping[str, Model],
    tmp_path: Path,
) -> None:
    def build(registry: dict[str, Any]) -> FastAPI:
        return build_backed_app(
            make_runtime_config(),
            engine=engine,
            skill_cache_dir=tmp_path / "skills",
            build_model=model_builder(models),
            credential_probe=KeyCheckingProbe({GOOD_KEY}),
            plugins=registry,
        )

    with_plugin = build(
        {"notes": FixedPlugin.bind(name="notes", capabilities=(Capability[Any](id="notes"),))}
    )
    await seed_agents(services_of(with_plugin), engine, (AgentSeed(AGENT_ID, plugins=("notes",)),))
    without = build({})

    async with make_client(with_plugin) as client:
        await login_as_editor(client, pg_url)
        conversation_id = await open_conversation(client)
    async with make_client(without) as client:
        await client.post("/auth/login", data={"username": "logan", "password": "password-123"})
        refused = await send(client, conversation_id)

    assert refused.status_code == 409
    assert refused.json()["code"] == "agent_unavailable"
    assert "notes" in refused.json()["detail"]


@pytest.mark.parametrize("with_default", [True, False], ids=["设了默认模型", "没设"])
async def test_titles_come_from_the_default_llm(
    app: FastAPI, engine: AsyncEngine, pg_url: str, with_default: bool
) -> None:
    seeded = await seed(app, engine, AgentSeed(AGENT_ID), models=(TITLE_MODEL,))
    if with_default:
        await services_of(app).model_providers.set_default_model(
            "llm", DefaultModelIn(provider_id=seeded.provider_id, model_name=TITLE_MODEL)
        )
    async with make_client(app) as client:
        await login_as_editor(client, pg_url)
        conversation_id = await open_conversation(client)
        await run_once(client, conversation_id)
        title = await title_of(client, conversation_id, expect="分镜脚本")

    assert title == ("分镜脚本" if with_default else DEFAULT_TITLE)
