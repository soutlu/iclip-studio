from __future__ import annotations

from collections.abc import AsyncGenerator

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine
from structlog.testing import capture_logs

from iclip.app.bootstrap import build_app
from iclip.app.errors import RUNTIME_UNAVAILABLE_DETAIL
from tests.helpers.app import RUNTIME_SERVICE_URL, make_client, make_runtime_config
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.runtime_backed import RUNTIME_APP_KEY, build_backed_app

WRONG_KEY = "runtime-wrong-app-key-0123456789-abcdef"
REJECTED = "运行时拒绝了后端的应用密钥或权限，检查 RUNTIME_APP_KEY 与运行时 apps.video 配置"
UNAVAILABLE = "运行时服务答不上"


@pytest.fixture
async def root(client: httpx.AsyncClient, migrated_pg: str) -> str:
    user_id = await register_and_login(client, username="root", email="root@example.com")
    await set_roles_in_db(migrated_pg, "root@example.com", ["root"])
    return user_id


@pytest.fixture
async def direct(app: FastAPI, root: str) -> AsyncGenerator[httpx.AsyncClient]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app.state.runtime_service),
        base_url=f"{RUNTIME_SERVICE_URL}/v1/admin",
        headers={"Authorization": f"Bearer {RUNTIME_APP_KEY}", "X-End-User": root},
    ) as client:
        yield client


def answer_of(response: httpx.Response) -> tuple[int, bytes, str | None]:
    return response.status_code, response.content, response.headers.get("content-type")


async def test_a_404_is_the_runtimes_answer_unchanged(
    client: httpx.AsyncClient, direct: httpx.AsyncClient
) -> None:
    path = "/skills/00000000-0000-0000-0000-0000000000a1"

    relayed = await client.get(path)

    assert relayed.status_code == 404
    assert answer_of(relayed) == answer_of(await direct.get(path))


async def test_a_blocked_publish_carries_the_runtimes_problem_list_unchanged(
    client: httpx.AsyncClient, direct: httpx.AsyncClient
) -> None:
    created = await client.post("/agents", json={"id": "director", "name": "导演"})
    assert created.status_code == 201, created.text
    saved = await client.put(
        "/agents/director/draft",
        json={
            "config": {
                "schema_version": 1,
                "instructions": "",
                "model": {"provider": "nowhere", "name": "nothing"},
                "tools": [],
                "subagents": [],
            },
            "skillIds": [],
            "lockVersion": created.json()["draft"]["lockVersion"],
        },
    )
    assert saved.status_code == 200, saved.text
    body = {"lockVersion": saved.json()["draft"]["lockVersion"]}

    relayed = await client.post("/agents/director/versions", json=body)

    assert relayed.status_code == 422
    assert relayed.json()["problems"]
    assert answer_of(relayed) == answer_of(
        await direct.post("/agents/director/versions", json=body)
    )


async def test_an_export_carries_the_runtimes_filename(
    client: httpx.AsyncClient, direct: httpx.AsyncClient
) -> None:
    created = await client.post(
        "/skills", json={"name": "pdf-tools", "displayName": "PDF 工具", "description": "处理 PDF"}
    )
    assert created.status_code == 201, created.text
    base = f"/skills/{created.json()['id']}"
    assert (await client.post(f"{base}/versions", json={})).status_code == 201

    relayed = await client.get(f"{base}/export")
    straight = await direct.get(f"{base}/export")

    assert relayed.status_code == 200
    assert relayed.headers["content-type"] == straight.headers["content-type"] == "application/zip"
    assert relayed.headers["content-disposition"] == straight.headers["content-disposition"]

    imported = await client.post(
        "/skills/import",
        params={"dryRun": "true"},
        files={"file": ("pdf-tools.zip", relayed.content, "application/zip")},
    )
    checked = await direct.post(
        "/skills/import",
        params={"dryRun": "true"},
        files={"file": ("pdf-tools.zip", relayed.content, "application/zip")},
    )
    assert imported.status_code == 200, imported.text
    assert answer_of(imported) == answer_of(checked)


def _refuse(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("连接被拒绝", request=request)


def _assert_unavailable(answered: httpx.Response) -> None:
    assert answered.status_code == 503
    assert answered.json() == {"detail": RUNTIME_UNAVAILABLE_DETAIL}
    assert WRONG_KEY not in answered.text
    assert RUNTIME_APP_KEY not in answered.text


@pytest.mark.parametrize("mode", ["wrong-key", "unreachable"])
async def test_runtime_rejection_and_unreachability_surface_as_503_without_leaking_keys(
    base_env: None,
    engine: AsyncEngine,
    migrated_pg: str,
    monkeypatch: pytest.MonkeyPatch,
    mode: str,
) -> None:
    if mode == "wrong-key":
        monkeypatch.setenv("RUNTIME_APP_KEY", WRONG_KEY)
        broken_app = build_backed_app(make_runtime_config(), engine=engine)
    else:
        broken_app = build_app(
            make_runtime_config(), engine=engine, runtime_transport=httpx.MockTransport(_refuse)
        )

    async with make_client(broken_app) as editor, make_client(broken_app) as root_client:
        await login_as_editor(editor, migrated_pg)
        await register_and_login(root_client, username="root", email="root@example.com")
        await set_roles_in_db(migrated_pg, "root@example.com", ["root"])

        with capture_logs() as logs:
            listed = await editor.get("/conversations/agents")
            created = await editor.post("/conversations", json={"agentId": "director"})
            relayed = await root_client.get("/skills")

    for answered in (listed, created, relayed):
        _assert_unavailable(answered)
    assert WRONG_KEY not in repr(logs)
    assert RUNTIME_APP_KEY not in repr(logs)
    if mode == "wrong-key":
        rejected = [entry for entry in logs if entry["event"] == REJECTED]
        assert [(entry["log_level"], entry["status"]) for entry in rejected] == [("error", 401)] * 3
        assert not [entry for entry in logs if entry["event"] == UNAVAILABLE]
    else:
        assert len([entry for entry in logs if entry["event"] == UNAVAILABLE]) == 3
