from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.mcp import TOKEN, TOOLS, LocalMcp, local_mcp


@pytest.fixture
async def mcp() -> AsyncIterator[LocalMcp]:
    async with local_mcp() as server:
        yield server


def body(mcp: LocalMcp) -> dict[str, Any]:
    return {
        "id": "calc",
        "name": "计算器",
        "url": mcp.http_url,
        "transport": "streamable_http",
        "headers": [{"name": "Authorization", "value": TOKEN}],
    }


async def test_mcp_servers_permissions_crud_masking_and_checks(
    app: FastAPI, client: httpx.AsyncClient, migrated_pg: str, mcp: LocalMcp
) -> None:
    async with make_client(app) as editor:
        await login_as_editor(editor, migrated_pg)
        calls: tuple[tuple[str, str, dict[str, Any] | None], ...] = (
            ("GET", "/mcp-servers", None),
            ("POST", "/mcp-servers", body(mcp)),
            ("POST", "/mcp-servers/check", {"url": mcp.http_url, "transport": "streamable_http"}),
            ("GET", "/mcp-servers/calc", None),
            ("PATCH", "/mcp-servers/calc", {"name": "x"}),
            ("DELETE", "/mcp-servers/calc", None),
            ("POST", "/mcp-servers/calc/check", None),
        )
        for method, url, payload in calls:
            response = await editor.request(method, url, json=payload)
            assert response.status_code == 403, (method, url, response.text)
    assert mcp.calls == []

    await register_and_login(client, username="root", email="root@example.com")
    await set_roles_in_db(migrated_pg, "root@example.com", ["root"])

    context = {"conversation_id": "Conversation-Id", "idempotency_key": "Idempotency-Key"}
    created = await client.post("/mcp-servers", json={**body(mcp), "contextHeaders": context})
    assert created.status_code == 201, created.text
    assert TOKEN not in created.text
    assert created.json()["contextHeaders"] == context
    assert created.json()["headers"] == [{"name": "Authorization", "value": "••••" + TOKEN[-4:]}]
    assert created.json()["timeoutSeconds"] == 30

    unsaved = await client.post(
        "/mcp-servers/check",
        json={
            "serverId": "calc",
            "url": mcp.http_url,
            "transport": "streamable_http",
            "headers": [{"name": "Authorization"}],
        },
    )
    assert unsaved.status_code == 200 and unsaved.json()["ok"] is True

    checked = await client.post("/mcp-servers/calc/check")
    assert checked.status_code == 200
    assert [tool["name"] for tool in checked.json()["tools"]] == list(TOOLS)

    listed = await client.get("/mcp-servers")
    assert listed.status_code == 200 and TOKEN not in listed.text
    (only,) = listed.json()["items"]
    assert only["lastCheck"]["ok"] is True

    renamed = await client.patch("/mcp-servers/calc", json={"name": "小算盘"})
    assert renamed.json()["name"] == "小算盘"
    assert renamed.json()["contextHeaders"] == context
    cleared = await client.patch("/mcp-servers/calc", json={"contextHeaders": {}})
    assert cleared.json()["contextHeaders"] == {}
    waiting = await client.patch("/mcp-servers/calc", json={"waitTools": [TOOLS[0]]})
    assert waiting.json()["waitTools"] == [TOOLS[0]]
    unlisted = await client.patch("/mcp-servers/calc", json={"waitTools": ["missing"]})
    assert unlisted.status_code == 422
    assert (await client.delete("/mcp-servers/calc")).status_code == 204
    missing = await client.get("/mcp-servers/calc")
    assert missing.status_code == 404 and set(missing.json()) == {"detail"}
