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
from tests.helpers.agents import TEST_PROVIDER, AgentSeed, model_builder, seed_agents, seed_provider
from tests.helpers.app import TEST_MODEL_NAME, make_client, make_runtime_config, new_conversation
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.mcp import TOKEN, LocalMcp, local_mcp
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
async def mcp() -> AsyncIterator[LocalMcp]:
    async with local_mcp() as server:
        yield server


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


async def publish_mounting(
    client: httpx.AsyncClient, agent_id: str, server_id: str, *, listed: bool, category: str | None
) -> None:
    """建一个挂着 ``server_id`` 的 ``add`` 工具的 agent 并发布。"""

    created = await client.post(
        "/agents", json={"id": agent_id, "name": agent_id, "category": category}
    )
    assert created.status_code == 201, created.text
    saved = await client.put(
        f"/agents/{agent_id}/draft",
        json={
            "config": {
                "schema_version": 1,
                "model": {"provider": TEST_PROVIDER, "name": TEST_MODEL_NAME},
                "tools": [{"type": "mcp", "server": server_id, "tools": ["add"]}],
            },
            "skillIds": [],
            "lockVersion": created.json()["draft"]["lockVersion"],
        },
    )
    assert saved.status_code == 200, saved.text
    published = await client.post(
        f"/agents/{agent_id}/versions", json={"lockVersion": saved.json()["draft"]["lockVersion"]}
    )
    assert published.status_code == 201, published.text
    if listed:
        shown = await client.patch(f"/agents/{agent_id}", json={"listed": True})
        assert shown.status_code == 200, shown.text


async def test_mcp_connections_oauth_agent_draft_filters_and_conversation_guards(
    app: FastAPI,
    engine: AsyncEngine,
    client: httpx.AsyncClient,
    member: httpx.AsyncClient,
    migrated_pg: str,
    auth_server: FakeAuthServer,
) -> None:
    await login_as_root(client, migrated_pg)
    await create(client, per_user("calc"))
    await create(client, {**per_user("shared"), "authMode": "shared"})

    # OAuth authorize, callback URL protection, complete, isolation, disconnect
    assert await states(member) == {"calc": "none"}
    started = await member.post(
        "/mcp-connections/calc/authorize",
        params={"redirectUri": "https://evil.test/steal"},
        headers={"Origin": "http://test", "Referer": "https://evil.test/page"},
        json={"redirectUri": "https://evil.test/steal"},
    )
    assert started.status_code == 200, started.text
    sent = authorization_query(started.json()["authorizationUrl"])["redirect_uri"]
    assert sent == CALLBACK
    assert list(auth_server.redirect_uris.values()) == [[CALLBACK]]
    assert (await client.get("/mcp-servers:callback-url")).json() == {"callbackUrl": sent}
    assert (await member.get("/mcp-servers:callback-url")).status_code == 403

    expired = await member.post("/mcp-connections/complete", json={"state": "nope", "code": "x"})
    assert (expired.status_code, expired.json()["code"]) == (409, "mcp_sign_in_expired")

    state, code = auth_server.consent(started.json()["authorizationUrl"], email="mia@corp.test")
    done = await member.post(
        "/mcp-connections/complete", json={"state": state, "code": code, "iss": ISSUER}
    )
    assert done.status_code == 200
    assert done.json() == {"serverId": "calc", "name": "calc", "account": "mia@corp.test"}

    (mine,) = (await member.get("/mcp-connections")).json()["items"]
    assert (mine["state"], mine["account"]) == ("connected", "mia@corp.test")
    assert "surveys:read" in mine["scopes"] and mine["connectedAt"] is not None
    assert await states(client) == {"calc": "none"}
    assert (await member.delete("/mcp-connections/calc")).status_code == 204
    assert await states(member) == {"calc": "none"}

    # Agent & draft filter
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
    assert saved.status_code == 200 and saved.json()["draft"]["config"]["tools"] == tools
    assert await states(client, agentId="director", draft="true") == {"other": "none"}
    assert (
        await member.get("/mcp-connections", params={"agentId": "director", "draft": "true"})
    ).status_code == 403
    nobody = await member.get("/mcp-connections", params={"agentId": "nobody"})
    unpublished = await member.get("/mcp-connections", params={"agentId": "director"})
    assert nobody.status_code == unpublished.status_code == 404
    assert unpublished.content == nobody.content

    # Conversation scoping & query parameter mutual exclusion
    await seed_agents(config_services_of(app), engine, (AgentSeed(WRITER),))
    theirs = await new_conversation(member, WRITER)
    preview = str((await client.post(f"/agents/{WRITER}/previews")).json()["id"])
    assert (await client.get(f"/conversations/{theirs}")).status_code == 200
    for asker, cid in ((client, theirs), (member, preview), (member, str(uuid.uuid4()))):
        assert (
            await asker.get("/mcp-connections", params={"conversationId": cid})
        ).status_code == 404
    for extra in ({"agentId": WRITER}, {"draft": "true"}):
        assert (
            await member.get(
                "/mcp-connections", params={"conversationId": str(uuid.uuid4()), **extra}
            )
        ).status_code == 422


async def test_agents_outside_the_roster_read_as_missing_without_manage(
    app: FastAPI,
    engine: AsyncEngine,
    client: httpx.AsyncClient,
    member: httpx.AsyncClient,
    migrated_pg: str,
    mcp: LocalMcp,
) -> None:
    await login_as_root(client, migrated_pg)
    await seed_provider(config_services_of(app), engine)
    # 按用户登录的服务要管理员本人连上才能测试；这里先按共享方式测出工具，再切成按用户登录。
    await create(
        client,
        {
            "id": "calc",
            "name": "calc",
            "url": mcp.http_url,
            "transport": "streamable_http",
            "headers": [{"name": "Authorization", "value": TOKEN}],
        },
    )
    assert (await client.post("/mcp-servers/calc/check")).json()["ok"] is True
    switched = await client.patch("/mcp-servers/calc", json={"authMode": "per_user"})
    assert switched.status_code == 200, switched.text
    await create(client, per_user("unused"))
    await publish_mounting(client, "helper", "calc", listed=True, category=None)
    await publish_mounting(client, "hidden", "calc", listed=False, category=None)
    await publish_mounting(client, "crm-helper", "calc", listed=True, category="crm")

    issued = await client.post("/api-keys", json={"name": "runner", "permissions": ["agent:run"]})
    assert issued.status_code == 201, issued.text
    async with make_client(app) as machine:
        machine.headers["Authorization"] = f"Bearer {issued.json()['apiKey']['token']}"
        missing = (await client.get("/mcp-connections", params={"agentId": "nobody"})).content
        for caller in (member, machine):
            assert await states(caller, agentId="helper") == {"calc": "none"}
            for agent_id in ("hidden", "crm-helper", "nobody"):
                refused = await caller.get("/mcp-connections", params={"agentId": agent_id})
                assert refused.status_code == 404, (agent_id, refused.text)
                assert refused.content == missing, agent_id

    for agent_id in ("hidden", "crm-helper"):
        assert await states(client, agentId=agent_id) == {"calc": "none"}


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
