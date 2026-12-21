from __future__ import annotations

import asyncio
import uuid
from typing import Any

import httpx
import pytest
import structlog
from agent_runtime.plugins.base import PluginRegistry
from fastapi import FastAPI
from pydantic_ai.capabilities import Capability
from pydantic_ai.tools import Tool
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from iclip.domains.identity.acting import ActAs
from iclip.domains.identity.infra_sql import SqlUserRepository
from iclip.domains.identity.models import Principal
from iclip.domains.identity.rbac import ACT_AS_PERMISSION
from iclip.platform.db.engine import build_engine
from tests.helpers.agents import CONVERSABLE_SEEDS, SEEDER, AgentSeed, seed_agents
from tests.helpers.app import make_client, settled
from tests.helpers.auth import register_and_login, set_roles_in_db
from tests.helpers.pg import connected
from tests.helpers.plugins import FixedPlugin
from tests.helpers.runtime_backed import config_services_of
from tests.helpers.tasks import create as create_task


@pytest.fixture
def agent_seeds() -> tuple[AgentSeed, ...]:
    return CONVERSABLE_SEEDS


def people(listing: dict[str, Any]) -> list[str]:
    return [user["username"] for user in listing["items"] if user["username"] != SEEDER]


ACT_AS_GRANTS = ["agent:run", "agent:read", "tasks:read", "tasks:write", "users:act_as"]
PLAIN_GRANTS = ["agent:run", "agent:read", "tasks:read", "tasks:write"]


async def issue_key(
    root: httpx.AsyncClient, pg_url: str, permissions: list[str], *, name: str = "partner-app"
) -> tuple[str, str]:
    created = await root.post("/api-keys", json={"name": name, "permissions": permissions})
    assert created.status_code == 201, created.text
    me = (await root.get("/users/me")).json()["user"]["id"]
    return me, created.json()["apiKey"]["token"]


def machine(app: FastAPI, token: str) -> httpx.AsyncClient:
    client = make_client(app)
    client.headers["Authorization"] = f"Bearer {token}"
    return client


async def job_owner(pg_url: str, conversation_id: str) -> str:
    async with connected(pg_url) as conn:
        row = await conn.execute(
            text(
                "SELECT owner_user_id FROM agent_runtime.agent_jobs"
                " WHERE conversation_id = :conversation_id"
            ),
            {"conversation_id": conversation_id},
        )
        return str(row.scalar_one())


async def test_act_as_key_task_conversation_workspace_and_run_controls(
    app: FastAPI, migrated_pg: str
) -> None:
    async with make_client(app) as root:
        logan_id = await register_and_login(root)
        await set_roles_in_db(migrated_pg, "logan@example.com", ["root"])
        _, act_token = await issue_key(root, migrated_pg, ACT_AS_GRANTS, name="act")
        _, plain_token = await issue_key(root, migrated_pg, PLAIN_GRANTS, name="plain")

        # Browser session may only name itself
        assert (
            await root.post(
                "/conversations", json={"agentId": "storyboard", "userName": "Sara.Hong"}
            )
        ).status_code == 422
        assert (
            await root.post("/conversations", json={"agentId": "storyboard", "userName": "logan"})
        ).status_code == 201

        # Key without act_as keeps record under key owner
        async with machine(app, plain_token) as plain_gw:
            assert (
                await plain_gw.post(
                    "/conversations", json={"agentId": "storyboard", "userName": "Sara.Hong"}
                )
            ).status_code == 201
        assert len((await root.get("/conversations/search")).json()["items"]) == 2
        assert people((await root.get("/users")).json()) == ["logan"]

        # Pre-registered user is reused instead of creating duplicate placeholder
        async with make_client(app) as reg:
            reg_id = await register_and_login(reg, username="Reg.User", email="reg@example.com")

        async with machine(app, act_token) as gateway:
            # 1) Task + conversation under placeholder Sara.Hong; the requester cannot attach
            # a conversation to her own task, and opening one never claims it
            task = await create_task(gateway, userName="Sara.Hong", submit=True)
            assert task.status_code == 201, task.text
            task_id = task.json()["task"]["id"]
            creator = task.json()["task"]["creator"]["id"]
            assert creator != logan_id

            refused = await gateway.post(
                "/conversations",
                json={"agentId": "storyboard", "taskId": task_id, "userName": "Sara.Hong"},
            )
            assert refused.status_code == 403, refused.text
            opened = await gateway.post(
                "/conversations", json={"agentId": "storyboard", "userName": "Sara.Hong"}
            )
            assert opened.status_code == 201, opened.text
            cid = opened.json()["conversation"]["id"]
            after_task = (await gateway.get(f"/tasks/{task_id}")).json()["task"]
            assert (after_task["status"], after_task["producer"]) == ("submitted", None)
            assert (await gateway.get(f"/conversations/{cid}/workspace/files")).status_code == 200

            # 2) Workspace write requires naming conversation owner
            async with connected(migrated_pg) as conn:
                await conn.execute(
                    text(
                        "INSERT INTO agent_runtime.workspace_files "
                        "(namespace, path, content, version, created_at, updated_at) "
                        "VALUES (:ns, '提纲.md', '三幕', 1, now(), now())"
                    ),
                    {"ns": f"{creator}/{cid}"},
                )
            edit = {"path": "提纲.md", "content": "四幕", "expectedVersion": 1}
            assert (
                await gateway.put(f"/conversations/{cid}/workspace/file", json=edit)
            ).status_code == 403
            assert (
                await gateway.put(
                    f"/conversations/{cid}/workspace/file", json={**edit, "userName": "Kim.Lee"}
                )
            ).status_code == 403
            written = await gateway.put(
                f"/conversations/{cid}/workspace/file", json={**edit, "userName": "Sara.Hong"}
            )
            assert written.status_code == 200 and written.json()["file"]["version"] == 2

            # 3) Prompt + run controls for placeholder and registered user
            for uname, expected_owner, target_cid in (
                ("Sara.Hong", creator, cid),
                (
                    "Reg.User",
                    reg_id,
                    (
                        await gateway.post(
                            "/conversations", json={"agentId": "storyboard", "userName": "Reg.User"}
                        )
                    ).json()["conversation"]["id"],
                ),
            ):
                sent = await gateway.post(
                    f"/conversations/{target_cid}/prompts",
                    json={
                        "prompt_id": f"prm_{uname}",
                        "content": [{"type": "text", "text": "你是谁"}],
                        "user_name": uname,
                    },
                )
                assert sent.status_code == 200, sent.text
                await settled(gateway, target_cid)
                assert await job_owner(migrated_pg, target_cid) == expected_owner

            base = f"/conversations/{cid}"
            sara = {"user_name": "Sara.Hong"}
            steer = {"prompt_ids": ["prm_Sara.Hong"]}
            assert (await gateway.post(f"{base}:abort")).status_code == 404
            assert (
                await gateway.post(f"{base}:abort", json={"user_name": "Kim.Lee"})
            ).status_code == 404
            assert (await gateway.post(f"{base}:abort", json=sara)).status_code == 204
            assert (await gateway.post(f"{base}/prompts/prm_Sara.Hong:abort")).status_code == 404
            assert (
                await gateway.post(f"{base}/prompts/prm_Sara.Hong:abort", json=sara)
            ).status_code == 409
            assert (await gateway.post(f"{base}/prompts:steer", json=steer)).status_code == 404
            assert (
                await gateway.post(f"{base}/prompts:steer", json={**steer, **sara})
            ).status_code == 409
            assert (await gateway.post(f"{base}/turns/t1:regenerate")).status_code == 404
            assert (await gateway.post(f"{base}/turns/t1:regenerate", json=sara)).status_code == 200
            await settled(gateway, cid)

        users = (await root.get("/users")).json()
        placeholder = next(u for u in users["items"] if u["username"] == "Sara.Hong")
        assert (placeholder["id"], placeholder["roles"]) == (creator, [])
        assert sorted(people(users)) == ["Kim.Lee", "Reg.User", "Sara.Hong", "logan"]


class TestActAsAnswersAnApproval:
    @pytest.fixture
    def agent_seeds(self) -> tuple[AgentSeed, ...]:
        return (AgentSeed("storyboard", plugins=("approval",)),)

    @pytest.fixture
    def runtime_plugins(self) -> PluginRegistry:
        def approved_action() -> str:
            return "已执行"

        capability = Capability[Any](
            id="approval", tools=[Tool(approved_action, requires_approval=True)]
        )
        return {"approval": FixedPlugin.bind(name="approval", capabilities=(capability,))}

    async def test_only_the_named_owner_can_answer_it(self, app: FastAPI, migrated_pg: str) -> None:
        async with make_client(app) as root:
            await register_and_login(root)
            await set_roles_in_db(migrated_pg, "logan@example.com", ["root"])
            _, token = await issue_key(root, migrated_pg, ACT_AS_GRANTS)
            async with machine(app, token) as gateway:
                cid = (
                    await gateway.post(
                        "/conversations", json={"agentId": "storyboard", "userName": "Sara.Hong"}
                    )
                ).json()["conversation"]["id"]
                assert (
                    await gateway.post(
                        f"/conversations/{cid}/prompts",
                        json={
                            "prompt_id": "prm_app",
                            "content": [{"type": "text", "text": "你是谁"}],
                            "user_name": "Sara.Hong",
                        },
                    )
                ).status_code == 200
                pending: list[str] = []
                for _ in range(200):
                    pending = (await gateway.get(f"/conversations/{cid}/transcript")).json()[
                        "pending_interactions"
                    ]
                    if pending:
                        break
                    await asyncio.sleep(0.02)
                assert pending
                url = f"/conversations/{cid}/interactions/{pending[0]}"
                assert (await gateway.post(url, json={"approved": True})).status_code == 404
                assert (
                    await gateway.post(url, json={"approved": True, "user_name": "Sara.Hong"})
                ).status_code == 204
                await settled(gateway, cid)


@pytest.fixture
def pms_transport() -> httpx.MockTransport | None:
    return None


class TestSsoPlaceholderAdoptionAndSameName:
    @pytest.fixture
    def sso_transport(self) -> httpx.MockTransport:
        sessions = {
            "jwt-sara": {
                "innerUserId": 7,
                "unionId": "u-7",
                "name": "Sara.Hong",
                "email": "sara.hong@corp.test",
            },
            "jwt-same": {
                "innerUserId": 8,
                "unionId": "u-8",
                "name": "Sara.Hong",
                "email": "b@corp.test",
            },
        }
        return httpx.MockTransport(
            lambda req: httpx.Response(
                200,
                json={
                    "result": "OK",
                    "userSession": {**sessions[req.url.params["jwt"]], "avatarUrl": ""},
                },
            )
        )

    async def test_sso_adopts_placeholder_and_leaves_same_name_real_account_alone(
        self, sso_app: FastAPI, migrated_pg: str
    ) -> None:
        engine = build_engine(migrated_pg)
        try:
            await seed_agents(config_services_of(sso_app), engine, CONVERSABLE_SEEDS)
        finally:
            await engine.dispose()
        async with make_client(sso_app) as root:
            await register_and_login(root)
            await set_roles_in_db(migrated_pg, "logan@example.com", ["root"])
            _, token = await issue_key(root, migrated_pg, ACT_AS_GRANTS)
            async with machine(sso_app, token) as gateway:
                assert (
                    await gateway.post(
                        "/conversations",
                        json={
                            "agentId": "storyboard",
                            "title": "替他开的",
                            "userName": "Sara.Hong",
                        },
                    )
                ).status_code == 201

        async with make_client(sso_app) as sara:
            assert (
                await sara.get("/auth/sso/callback", params={"jwt": "jwt-sara"})
            ).status_code == 204
            me = (await sara.get("/users/me")).json()["user"]
            assert (me["username"], me["email"], me["roles"]) == (
                "Sara.Hong",
                "sara.hong@corp.test",
                ["requester"],
            )
            # Requesters cannot read conversations; grant viewer to check ownership moved to her
            await set_roles_in_db(migrated_pg, "sara.hong@corp.test", ["viewer"])
            assert [
                i["title"] for i in (await sara.get("/conversations/search")).json()["items"]
            ] == ["替他开的"]

        async with make_client(sso_app) as newcomer:
            assert (
                await newcomer.get("/auth/sso/callback", params={"jwt": "jwt-same"})
            ).status_code == 204
            other = (await newcomer.get("/users/me")).json()["user"]
            assert other["email"] == "b@corp.test" and other["id"] != me["id"]

        async with make_client(sso_app) as root:
            await root.post("/auth/login", data={"username": "logan", "password": "password-123"})
            assert (await root.get("/users")).json()["total"] == 4


async def test_act_as_blank_names_and_log_context(engine: AsyncEngine) -> None:
    users = SqlUserRepository(async_sessionmaker(engine, expire_on_commit=False))
    act_as = ActAs(users)
    browser = Principal(
        kind="user",
        user_id=uuid.uuid4(),
        permissions=frozenset({"agent:run"}),
        audit_label="logan",
        username="logan",
    )
    plain_key = Principal(
        kind="api_key",
        user_id=uuid.uuid4(),
        permissions=frozenset({"agent:run"}),
        audit_label="logan#partner-app",
        api_key_id=uuid.uuid4(),
        username="logan",
        key_name="partner-app",
    )
    act_as_key = Principal(
        kind="api_key",
        user_id=plain_key.user_id,
        permissions=frozenset({ACT_AS_PERMISSION}),
        audit_label="logan#partner-app",
        api_key_id=plain_key.api_key_id,
        username="logan",
        key_name="partner-app",
    )
    structlog.contextvars.clear_contextvars()
    try:
        assert await act_as(browser, "logan") is browser
        assert await act_as(plain_key, "Sara.Hong") is plain_key
        for blank in (None, "", "   "):
            assert await act_as(act_as_key, blank) is act_as_key
        assert structlog.contextvars.get_contextvars() == {}
        assert (await users.list_page(offset=0, limit=10))[1] == 0

        structlog.contextvars.bind_contextvars(principal="logan#partner-app")
        acting = await act_as(act_as_key, "Sara.Hong")
        assert (acting.username, acting.audit_label) == ("Sara.Hong", "Sara.Hong#partner-app")
        assert structlog.contextvars.get_contextvars() == {
            "principal": "logan#partner-app",
            "acting_as": "Sara.Hong",
        }
    finally:
        structlog.contextvars.clear_contextvars()
