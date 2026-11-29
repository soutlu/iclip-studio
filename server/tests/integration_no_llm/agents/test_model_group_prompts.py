"""发消息与自动起标题按对话属主的配置组：看后端发给运行时的请求里带的 ``model_group``。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from agent_runtime.config.model_providers.schemas import CredentialCreateIn
from fastapi import FastAPI
from pydantic_ai.models.test import TestModel
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.helpers.agents import AgentSeed, model_builder, seed_agents
from tests.helpers.app import (
    TEST_MODEL_NAME,
    make_client,
    make_runtime_config,
    new_conversation,
    settled,
)
from tests.helpers.auth import login_as_editor, set_direct_permissions_in_db
from tests.helpers.model_groups import MKT, set_model_group_in_db, with_model_groups
from tests.helpers.model_providers import GOOD_KEY, KeyCheckingProbe
from tests.helpers.runtime_backed import build_backed_app, config_services_of

AGENT_ID = "storyboard"
PROMPT = {"prompt_id": "prm_grouped", "content": [{"type": "text", "text": "做一条春季新款视频"}]}


@pytest.fixture
def runtime_requests() -> list[httpx.Request]:
    return []


@pytest.fixture
async def app(
    base_env: None, engine: AsyncEngine, tmp_path: Path, runtime_requests: list[httpx.Request]
) -> FastAPI:
    built = build_backed_app(
        with_model_groups(make_runtime_config(), [MKT]),
        engine=engine,
        build_model=model_builder({TEST_MODEL_NAME: TestModel()}),
        credential_probe=KeyCheckingProbe({GOOD_KEY}),
        skill_cache_dir=tmp_path / "skills",
        runtime_requests=runtime_requests,
    )
    services = config_services_of(built)
    seeded = await seed_agents(services, engine, (AgentSeed(AGENT_ID),))
    await services.model_providers.create_credential(
        seeded.provider_id,
        CredentialCreateIn(name="市场部", fields={"api_key": GOOD_KEY}, model_group=MKT),
        created_by=seeded.author,
    )
    return built


def sent_groups(requests: list[httpx.Request], path: str) -> list[Any]:
    return [
        json.loads(request.content).get("model_group")
        for request in requests
        if request.method == "POST" and request.url.path == path
    ]


async def test_prompt_title_preview_and_retired_model_group_routing(
    app: FastAPI, pg_url: str, runtime_requests: list[httpx.Request]
) -> None:
    async with make_client(app) as client:
        owner = await login_as_editor(client, pg_url)
        await set_direct_permissions_in_db(pg_url, "logan@example.com", ["agent:manage"])

        # Grouped (mkt) and default (None) carry owner's model_group on both prompts and titles
        for idx, group in enumerate((MKT, None)):
            runtime_requests.clear()
            await set_model_group_in_db(pg_url, owner, group)
            cid = await new_conversation(client, AGENT_ID)
            sent = await client.post(
                f"/conversations/{cid}/prompts",
                json={**PROMPT, "prompt_id": f"prm_grouped_{idx}"},
            )
            assert sent.status_code == 200, sent.text
            await settled(client, cid)
            await app.state.turn_naming.wait()
            assert sent_groups(runtime_requests, f"/v1/sessions/{cid}/prompts") == [group]
            assert sent_groups(runtime_requests, "/v1/titles") == [group]

        # Preview prompt carries previewer's group
        runtime_requests.clear()
        await set_model_group_in_db(pg_url, owner, MKT)
        preview_id = (await client.post(f"/agents/{AGENT_ID}/previews")).json()["id"]
        sent_prev = await client.post(
            f"/conversations/{preview_id}/prompts",
            json={**PROMPT, "prompt_id": "prm_preview"},
        )
        assert sent_prev.status_code == 200, sent_prev.text
        await settled(client, preview_id)
        assert sent_groups(runtime_requests, f"/v1/sessions/{preview_id}/prompts") == [MKT]

        # Retired group is refused with 409 without calling runtime
        runtime_requests.clear()
        cid_ret = await new_conversation(client, AGENT_ID)
        await set_model_group_in_db(pg_url, owner, "retired")
        refused = await client.post(
            f"/conversations/{cid_ret}/prompts", json={**PROMPT, "prompt_id": "prm_retired"}
        )
        assert (refused.status_code, refused.json()["code"]) == (409, "model_group_unavailable")
        assert "retired" in refused.json()["detail"]
        assert sent_groups(runtime_requests, f"/v1/sessions/{cid_ret}/prompts") == []
