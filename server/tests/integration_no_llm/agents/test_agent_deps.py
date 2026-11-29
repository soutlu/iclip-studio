from __future__ import annotations

import httpx
import pytest
from agent_runtime.plugins.base import PluginRegistry
from agent_runtime.run_deps import AgentRunDeps
from fastapi import FastAPI
from pydantic_ai import RunContext
from pydantic_ai.capabilities import Capability
from sqlalchemy import text

from tests.helpers.agents import AgentSeed
from tests.helpers.app import make_client, new_conversation, settled
from tests.helpers.auth import register_and_login, set_roles_in_db
from tests.helpers.pg import connected
from tests.helpers.plugins import FixedPlugin

AGENT_ID = "storyboard"


def identity_capability() -> tuple[Capability[AgentRunDeps], ...]:
    def whoami(ctx: RunContext[AgentRunDeps]) -> str:
        return str(ctx.deps.user_id)

    def which_conversation(ctx: RunContext[AgentRunDeps]) -> str:
        return ctx.deps.conversation_id

    def on_behalf_of(ctx: RunContext[AgentRunDeps]) -> str:
        return f"for:{ctx.deps.user_name}"

    return (
        Capability[AgentRunDeps](id="identity", tools=[whoami, which_conversation, on_behalf_of]),
    )


@pytest.fixture
def agent_seeds() -> tuple[AgentSeed, ...]:
    return (AgentSeed(AGENT_ID, plugins=("identity",)),)


@pytest.fixture
def runtime_plugins() -> PluginRegistry:
    return {"identity": FixedPlugin.bind(name="identity", capabilities=identity_capability())}


async def tools_said(
    client: httpx.AsyncClient,
    prompt_id: str,
    *,
    conversation_id: str | None = None,
    user_name: str | None = None,
) -> list[str]:
    conversation_id = conversation_id or await new_conversation(client, AGENT_ID)
    body: dict[str, object] = {
        "prompt_id": prompt_id,
        "content": [{"type": "text", "text": "你是谁"}],
    }
    if user_name is not None:
        body["user_name"] = user_name
    sent = await client.post(f"/conversations/{conversation_id}/prompts", json=body)
    assert sent.status_code == 200, sent.text
    await settled(client, conversation_id)
    page = (await client.get(f"/conversations/{conversation_id}/transcript")).json()
    return [
        str(frame["output"])
        for turn in page["items"]
        for step in turn["steps"]
        for frame in step["frames"]
        if frame["kind"] == "tool" and frame.get("output") is not None
    ]


async def test_browser_runs_carry_distinct_owner_conversation_and_username(
    app: FastAPI, client: httpx.AsyncClient, pg_url: str
) -> None:
    alpha = await register_and_login(client, username="caller-alpha", email="alpha@example.com")
    await set_roles_in_db(pg_url, "alpha@example.com", ["editor"])
    cid = await new_conversation(client, AGENT_ID)
    mine = await tools_said(client, "prm-mine", conversation_id=cid)

    async with make_client(app) as other:
        beta = await register_and_login(other, username="caller-beta", email="beta@example.com")
        await set_roles_in_db(pg_url, "beta@example.com", ["editor"])
        theirs = await tools_said(other, "prm-theirs")

    owners = {alpha, beta}
    assert cid in mine and "for:caller-alpha" in mine
    assert [v for v in mine if v in owners] == [alpha]
    assert [v for v in theirs if v in owners] == [beta]


async def test_api_key_run_uses_named_user_and_deactivated_owner_fails_at_start(
    app: FastAPI, client: httpx.AsyncClient, pg_url: str
) -> None:
    await register_and_login(client, username="service-bot", email="bot@example.com")
    await set_roles_in_db(pg_url, "bot@example.com", ["root"])
    plain = await client.post(
        "/api-keys", json={"name": "relay", "permissions": ["agent:run", "agent:read"]}
    )
    act_as = await client.post(
        "/api-keys",
        json={"name": "act-as", "permissions": ["agent:run", "agent:read", "users:act_as"]},
    )
    assert plain.status_code == act_as.status_code == 201

    async with make_client(app) as machine:
        machine.headers["Authorization"] = f"Bearer {plain.json()['apiKey']['token']}"
        reported = await tools_said(machine, "prm-behalf-key", user_name="designer-zhang")
    assert "for:designer-zhang" in reported and "for:service-bot" not in reported

    async with make_client(app) as actor:
        actor.headers["Authorization"] = f"Bearer {act_as.json()['apiKey']['token']}"
        opened = await actor.post(
            "/conversations", json={"agentId": AGENT_ID, "userName": "designer-zhang"}
        )
        assert opened.status_code == 201
        cid = str(opened.json()["conversation"]["id"])
        async with connected(pg_url) as conn:
            await conn.execute(
                text("UPDATE iclip.users SET is_active = false WHERE username = 'designer-zhang'")
            )
        sent = await actor.post(
            f"/conversations/{cid}/prompts",
            json={
                "prompt_id": "prm-deactivated",
                "content": [{"type": "text", "text": "你是谁"}],
                "user_name": "designer-zhang",
            },
        )
        assert sent.status_code == 200
        await settled(actor, cid)
        page = (await actor.get(f"/conversations/{cid}/transcript")).json()

    async with connected(pg_url) as conn:
        status = str(
            (
                await conn.execute(
                    text("SELECT status FROM agent_runtime.agent_jobs WHERE conversation_id = :c"),
                    {"c": cid},
                )
            ).scalar_one()
        )
    assert status == "failed"
    assert [
        f for t in page["items"] for s in t["steps"] for f in s["frames"] if f["kind"] == "tool"
    ] == []
