from __future__ import annotations

import uuid
from collections.abc import AsyncIterator, Mapping
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from pydantic_ai.models import Model
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.config import SsoSection
from tests.helpers.agents import AgentSeed, model_builder, seed_agents
from tests.helpers.app import make_client, make_runtime_config, new_conversation
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.mcp_oauth import ISSUER, MCP_ORIGIN, FakeAuthServer, authorization_query
from tests.helpers.model_providers import GOOD_KEY, KeyCheckingProbe
from tests.helpers.runtime_backed import build_backed_app, config_services_of

APP_ORIGIN = "https://app.test"
CALLBACK = f"{APP_ORIGIN}/mcp/callback"
WRITER = "writer"


@pytest.fixture
def auth_server() -> FakeAuthServer:
    return FakeAuthServer()


@pytest.fixture
def sso_on() -> bool:
    return True


@pytest.fixture
def app(
    base_env: None,
    engine: AsyncEngine,
    auth_server: FakeAuthServer,
    sso_on: bool,
    models: Mapping[str, Model],
    tmp_path: Path,
) -> FastAPI:
    sso = (
        SsoSection(
            app_name="iclip",
            base_url="https://sso.test",
            redirect_url=f"{APP_ORIGIN}/auth/sso/landing",
        )
        if sso_on
        else None
    )
    return build_backed_app(
        make_runtime_config().model_copy(update={"sso": sso}),
        engine=engine,
        build_model=model_builder(models),
        credential_probe=KeyCheckingProbe({GOOD_KEY}),
        skill_cache_dir=tmp_path / "skills",
        oauth_transport=auth_server.transport,
    )


@pytest.fixture
async def member(app: FastAPI, migrated_pg: str) -> AsyncIterator[httpx.AsyncClient]:
    async with make_client(app) as other:
        await login_as_editor(other, migrated_pg, username="mia")
        yield other


async def login_as_root(client: httpx.AsyncClient, pg_url: str) -> None:
    await register_and_login(client, username="root", email="root@example.com")
    await set_roles_in_db(pg_url, "root@example.com", ["root"])


def per_user(server_id: str, url: str | None = None, **extra: Any) -> dict[str, Any]:
    return {
        "id": server_id,
        "name": server_id,
        "url": url or f"{MCP_ORIGIN}/{server_id}",
        "transport": "streamable_http",
        "authMode": "per_user",
        **extra,
    }


async def create(client: httpx.AsyncClient, body: dict[str, Any]) -> dict[str, Any]:
    created = await client.post("/mcp-servers", json=body)
    assert created.status_code == 201, created.text
    return created.json()


async def states(client: httpx.AsyncClient, **params: str) -> dict[str, str]:
    listed = await client.get("/mcp-connections", params=params)
    assert listed.status_code == 200, listed.text
    return {one["serverId"]: one["state"] for one in listed.json()["items"]}


async def test_member_connects_as_themselves_with_the_configured_callback(
    client: httpx.AsyncClient,
    member: httpx.AsyncClient,
    migrated_pg: str,
    auth_server: FakeAuthServer,
) -> None:
    await login_as_root(client, migrated_pg)
    await create(client, per_user("calc"))
    await create(client, {**per_user("shared"), "authMode": "shared"})

    assert await states(member) == {"calc": "none"}

    started = await member.post(
        "/mcp-connections/calc/authorize",
        params={"redirectUri": "https://evil.test/steal"},
        # Origin 要过写请求的来源检查，只能是请求自己的 Host；它与配置的回调地址不同。
        headers={"Origin": "http://test", "Referer": "https://evil.test/page"},
        json={"redirectUri": "https://evil.test/steal"},
    )
    assert started.status_code == 200, started.text
    sent = authorization_query(started.json()["authorizationUrl"])["redirect_uri"]
    assert sent == CALLBACK
    assert list(auth_server.redirect_uris.values()) == [[CALLBACK]]
    shown = await client.get("/mcp-servers:callback-url")
    assert shown.status_code == 200, shown.text
    assert shown.json() == {"callbackUrl": sent}
    assert (await member.get("/mcp-servers:callback-url")).status_code == 403

    # 运行时拒绝的错误码原样透传给前端
    expired = await member.post("/mcp-connections/complete", json={"state": "nope", "code": "x"})
    assert expired.status_code == 409
    assert expired.json()["code"] == "mcp_sign_in_expired"

    state, code = auth_server.consent(started.json()["authorizationUrl"], email="mia@corp.test")
    done = await member.post(
        "/mcp-connections/complete", json={"state": state, "code": code, "iss": ISSUER}
    )
    assert done.status_code == 200, done.text
    assert done.json() == {"serverId": "calc", "name": "calc", "account": "mia@corp.test"}

    listed = await member.get("/mcp-connections")
    (mine,) = listed.json()["items"]
    assert (mine["state"], mine["account"]) == ("connected", "mia@corp.test")
    assert "surveys:read" in mine["scopes"] and mine["connectedAt"] is not None
    assert await states(client) == {"calc": "none"}

    assert (await member.delete("/mcp-connections/calc")).status_code == 204
    assert await states(member) == {"calc": "none"}


async def test_agent_filter_and_the_draft_listing_for_managers(
    client: httpx.AsyncClient, member: httpx.AsyncClient, migrated_pg: str
) -> None:
    await login_as_root(client, migrated_pg)
    await create(client, per_user("calc"))
    await create(client, per_user("other"))
    assert (await client.post("/agents", json={"id": "director", "name": "导演"})).is_success
    tools = [
        {"type": "mcp", "server": "calc", "tools": []},
        {"type": "mcp", "server": "other", "tools": ["add", "send"], "approval_tools": ["send"]},
    ]
    saved = await client.put(
        "/agents/director/draft",
        json={"config": {"schema_version": 1, "tools": tools}, "skillIds": [], "lockVersion": 0},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["draft"]["config"]["tools"] == tools

    assert await states(client, agentId="director", draft="true") == {"other": "none"}
    assert await states(member, agentId="director") == {}
    assert (
        await member.get("/mcp-connections", params={"agentId": "director", "draft": "true"})
    ).status_code == 403
    assert (await member.get("/mcp-connections", params={"agentId": "nobody"})).status_code == 404


async def seed_writer(app: FastAPI, engine: AsyncEngine) -> None:
    await seed_agents(config_services_of(app), engine, (AgentSeed(WRITER),))


async def open_preview(client: httpx.AsyncClient) -> str:
    opened = await client.post(f"/agents/{WRITER}/previews")
    assert opened.status_code == 201, opened.text
    return str(opened.json()["id"])


async def test_other_peoples_conversations_are_not_found(
    app: FastAPI,
    engine: AsyncEngine,
    client: httpx.AsyncClient,
    member: httpx.AsyncClient,
    migrated_pg: str,
) -> None:
    await login_as_root(client, migrated_pg)
    await create(client, per_user("calc"))
    await seed_writer(app, engine)
    theirs = await new_conversation(member, WRITER)
    preview = await open_preview(client)
    assert (await client.get(f"/conversations/{theirs}")).status_code == 200

    for asker, conversation_id in (
        (client, theirs),
        (member, preview),
        (member, str(uuid.uuid4())),
    ):
        refused = await asker.get("/mcp-connections", params={"conversationId": conversation_id})
        assert refused.status_code == 404, refused.text


@pytest.mark.parametrize(
    "extra", [{"agentId": WRITER}, {"draft": "true"}], ids=["agent-id", "draft"]
)
async def test_a_conversation_id_goes_alone(
    member: httpx.AsyncClient, extra: dict[str, str]
) -> None:
    refused = await member.get(
        "/mcp-connections", params={"conversationId": str(uuid.uuid4()), **extra}
    )

    assert refused.status_code == 422, refused.text


@pytest.mark.parametrize("sso_on", [False])
async def test_sign_in_needs_the_configured_front_end_address(
    client: httpx.AsyncClient, member: httpx.AsyncClient, migrated_pg: str
) -> None:
    await login_as_root(client, migrated_pg)
    await create(client, per_user("calc"))

    refused = await member.post("/mcp-connections/calc/authorize")

    assert refused.status_code == 409
    assert refused.json()["code"] == "mcp_callback_unconfigured"
    assert await states(member) == {"calc": "none"}
    assert (await client.get("/mcp-servers:callback-url")).json() == {"callbackUrl": None}
