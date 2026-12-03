"""翻译接口装进整个应用以后：登录与角色、对话权限、输入校验与模型出错的 HTTP 响应。"""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncGenerator
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.conversations.final_cut_translation import (
    MAX_TRANSLATION_TEXT_CHARS,
    MAX_TRANSLATION_TOTAL_CHARS,
)
from tests.helpers.agents import AgentSeed, seed_agents
from tests.helpers.app import make_client, make_runtime_config
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.model_groups import MKT, set_model_group_in_db, with_model_groups
from tests.helpers.model_providers import GOOD_KEY, KeyCheckingProbe
from tests.helpers.references import (
    FakeModelCalls,
    ark_translator,
    model_unavailable,
    responses_body,
)
from tests.helpers.runtime_backed import build_backed_app, config_services_of

URL = "/conversations"
ENTRIES = [{"id": "c2", "text": "第二句"}, {"id": "c1", "text": "第一句\n换行"}]


@pytest.fixture
def ark() -> FakeModelCalls:
    return FakeModelCalls()


@pytest.fixture
async def translate_app(
    base_env: None, engine: AsyncEngine, ark: FakeModelCalls, tmp_path: Path
) -> FastAPI:
    built = build_backed_app(
        with_model_groups(make_runtime_config(), [MKT]),
        engine=engine,
        credential_probe=KeyCheckingProbe({GOOD_KEY}),
        skill_cache_dir=tmp_path / "skills",
        final_cut_translator=ark_translator(ark),
    )
    await seed_agents(config_services_of(built), engine, (AgentSeed("storyboard"),))
    return built


@pytest.fixture
async def client(translate_app: FastAPI) -> AsyncGenerator[httpx.AsyncClient]:
    async with make_client(translate_app) as http:
        yield http


async def open_conversation(client: httpx.AsyncClient) -> str:
    opened = await client.post(URL, json={"agentId": "storyboard"})
    assert opened.status_code == 201, opened.text
    return str(opened.json()["conversation"]["id"])


async def translate(client: httpx.AsyncClient, conversation_id: str) -> httpx.Response:
    return await client.post(
        f"{URL}/{conversation_id}/final-cut/translations",
        json={"targetLocale": "de", "entries": ENTRIES},
    )


async def test_translation_order_model_groups_validation_and_upstream_errors(
    client: httpx.AsyncClient, ark: FakeModelCalls, pg_url: str
) -> None:
    owner = await login_as_editor(client, pg_url)
    mine = await open_conversation(client)

    # Request order preserved, workspace untouched, default group then MKT group
    raw = json.dumps(
        {
            "translations": [
                {"id": "c1", "text": "Erster Satz\nUmbruch"},
                {"id": "c2", "text": "Zweiter Satz"},
            ]
        }
    )
    ark.tag = httpx.Response(200, json=responses_body(raw))
    answered = await translate(client, mine)
    assert answered.status_code == 200, answered.text
    assert answered.json() == {
        "translations": [
            {"id": "c2", "text": "Zweiter Satz"},
            {"id": "c1", "text": "Erster Satz\nUmbruch"},
        ]
    }
    assert "德语" in ark.tag_requests[0]["input"][0]["content"][0]["text"]
    assert (await client.get(f"{URL}/{mine}/workspace/files")).json()["files"] == []

    await set_model_group_in_db(pg_url, owner, MKT)
    assert (await translate(client, mine)).status_code == 200
    assert [call["model_group"] for call in ark.calls] == [None, MKT]

    # Invalid batches return readable 422 without calling model
    before_calls = len(ark.tag_requests)
    duplicate = await client.post(
        f"{URL}/{mine}/final-cut/translations",
        json={"targetLocale": "en", "entries": [{"id": "a", "text": "一"}] * 2},
    )
    assert duplicate.status_code == 422 and "a" in duplicate.json()["detail"]
    count, rest = divmod(MAX_TRANSLATION_TOTAL_CHARS, MAX_TRANSLATION_TEXT_CHARS)
    oversized = [{"id": f"e{n}", "text": "字" * MAX_TRANSLATION_TEXT_CHARS} for n in range(count)]
    oversized.append({"id": "last", "text": "字" * (rest + 1)})
    too_long = await client.post(
        f"{URL}/{mine}/final-cut/translations",
        json={"targetLocale": "en", "entries": oversized},
    )
    assert (
        too_long.status_code == 422
        and str(MAX_TRANSLATION_TOTAL_CHARS) in too_long.json()["detail"]
    )
    assert len(ark.tag_requests) == before_calls

    # Upstream errors map to status & code without leaking upstream text
    for reply, status, code in (
        (model_unavailable(), 409, "model_unavailable"),
        (httpx.Response(503, text="busy"), 502, "model_call_failed"),
        (httpx.Response(400, text="rejected"), 502, "model_failed"),
        (
            httpx.Response(
                200,
                json=responses_body(json.dumps({"translations": [{"id": "c1", "text": "only"}]})),
            ),
            502,
            "model_failed",
        ),
    ):
        ark.tag = reply
        failed = await translate(client, mine)
        assert failed.status_code == status, failed.text
        answer = failed.json()
        assert set(answer) == {"detail", "code"} and answer["code"] == code
        assert "only" not in answer["detail"] and "busy" not in answer["detail"]


async def test_only_the_owner_of_a_live_conversation_translates(
    translate_app: FastAPI, client: httpx.AsyncClient, ark: FakeModelCalls, pg_url: str
) -> None:
    await login_as_editor(client, pg_url)
    mine = await open_conversation(client)
    doomed = await open_conversation(client)
    assert (await client.delete(f"{URL}/{doomed}")).status_code == 204

    assert (await translate(client, doomed)).status_code == 404
    assert (await translate(client, str(uuid.uuid4()))).status_code == 404
    async with make_client(translate_app) as stranger:
        await login_as_editor(stranger, pg_url, username="mallory")
        assert (await translate(stranger, mine)).status_code == 404
    async with make_client(translate_app) as governor:
        await register_and_login(governor, username="gov", email="gov@example.com")
        await set_roles_in_db(pg_url, "gov@example.com", ["root"])
        assert (await translate(governor, mine)).status_code == 403
        assert (await translate(governor, doomed)).status_code == 403

    assert ark.tag_requests == [], "没有权限的请求不调模型"
