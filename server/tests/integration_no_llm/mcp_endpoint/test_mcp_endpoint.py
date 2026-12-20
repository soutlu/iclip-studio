from __future__ import annotations

from typing import Any

import httpx
from fastapi import FastAPI
from sqlalchemy import text
from structlog.contextvars import merge_contextvars
from structlog.testing import capture_logs

from tests.helpers import tasks as task_api
from tests.helpers.auth import login_as_editor, set_display_name_in_db, set_roles_in_db
from tests.helpers.mcp_endpoint import (
    REDIRECT,
    RESOURCE,
    SITE,
    answered,
    authorize,
    call_tool,
    grant,
    pkce,
    post_registration,
    query,
    register,
    request_id,
    site,
)
from tests.helpers.pg import connected


async def _list_video_tasks(
    client: httpx.AsyncClient, token: str, *, modern: bool = False
) -> httpx.Response:
    return await call_tool(client, token, "list_video_tasks", {}, modern=modern)


async def _deactivate(pg_url: str, user_id: str) -> None:
    async with connected(pg_url) as conn:
        await conn.execute(
            text("UPDATE iclip.users SET is_active = false WHERE id = CAST(:id AS uuid)"),
            {"id": user_id},
        )


async def test_mcp_without_credentials_answers_401_pointing_at_resource_metadata(
    mcp_app: FastAPI,
) -> None:
    async with site(mcp_app) as client:
        response = await client.post(
            "/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
        )

    assert response.status_code == 401
    assert (
        f'resource_metadata="{SITE}/.well-known/oauth-protected-resource/api/mcp"'
        in response.headers["www-authenticate"]
    )


async def test_metadata_documents_name_this_site_and_the_mcp_resource(mcp_app: FastAPI) -> None:
    async with site(mcp_app) as client:
        server = (await client.get("/.well-known/oauth-authorization-server")).json()
        resource = (await client.get("/.well-known/oauth-protected-resource/api/mcp")).json()

    assert {key: server[key] for key in ("issuer", "authorization_endpoint", "token_endpoint")} == {
        "issuer": SITE,
        "authorization_endpoint": f"{SITE}/authorize",
        "token_endpoint": f"{SITE}/token",
    }
    assert server["registration_endpoint"] == f"{SITE}/register"
    assert server["scopes_supported"] == ["tasks"]
    assert resource["resource"] == RESOURCE
    assert resource["authorization_servers"] == [SITE]


async def test_registration_refuses_redirects_that_would_run_script(mcp_app: FastAPI) -> None:
    async with site(mcp_app) as client:
        for redirect_uri in (
            "javascript:alert(1)//",
            "JavaScript://x/%0aalert(1)",
            "data:text/html,x",
        ):
            refused = await post_registration(client, redirect_uri)
            assert (refused.status_code, refused.json()["error"]) == (400, "invalid_redirect_uri")
        assert (await post_registration(client, "cursor://anysphere/callback")).status_code == 201


async def test_granted_client_lists_only_own_submitted_tasks_and_refresh_rotates(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
        site(mcp_app) as bob,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        await set_display_name_in_db(migrated_pg, "alice@example.com", "张三")
        await login_as_editor(bob, migrated_pg, username="bob")
        await task_api.drafted(alice)
        queued = await task_api.submitted(alice)
        in_progress = await task_api.producing(alice, bob)
        done = await task_api.delivered(alice, bob)
        withdrawn = await task_api.act(alice, (await task_api.submitted(alice))["id"], "withdraw")
        # alice 认领了 bob 的单：她是制作人但不是下单人，不在她的列表里
        await task_api.act(alice, (await task_api.submitted(bob))["id"], "claim")

        client_id = await register(client)
        _, challenge = pkce()
        foreign = await authorize(client, client_id, challenge, resource="https://other.test/mcp")
        assert query(foreign.headers["location"])["error"] == ["invalid_target"]

        granted = await grant(client, alice)
        assert granted["expires_in"] == 3600 and granted["scope"] == "tasks"

        initialized = await client.post(
            "/mcp",
            json={
                "jsonrpc": "2.0",
                "id": 0,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": {"name": "desktop", "version": "1"},
                },
            },
            headers={
                "Accept": "application/json, text/event-stream",
                "Authorization": f"Bearer {granted['access_token']}",
            },
        )
        assert initialized.status_code == 200, initialized.text
        assert initialized.json()["result"]["serverInfo"]["name"] == "video-tasks"

        for modern in (False, True):
            listed = answered(
                await _list_video_tasks(client, granted["access_token"], modern=modern)
            )
            assert listed["account"] == "张三"
            assert listed["next_cursor"] is None
            # 草稿不在列表里
            rows: list[tuple[Any, ...]] = [
                (task["number"], task["status"], task["stage_label"], task["version"])
                for task in listed["tasks"]
            ]
            assert rows == [
                (withdrawn["number"], "withdrawn", "已撤回", None),
                (done["number"], "delivered", "待验收", 1),
                (in_progress["number"], "producing", "进行中", None),
                (queued["number"], "submitted", "待认领", None),
            ]
            newest = listed["tasks"][0]
            assert (newest["title"], newest["deadline"]) == (
                withdrawn["title"],
                withdrawn["deadline"],
            )

        refresh = {"grant_type": "refresh_token", "client_id": granted["client_id"]}
        rotated = await client.post(
            "/token", data={**refresh, "refresh_token": granted["refresh_token"]}
        )
        assert rotated.status_code == 200, rotated.text
        reused = await client.post(
            "/token", data={**refresh, "refresh_token": granted["refresh_token"]}
        )
        assert reused.status_code == 400 and reused.json()["error"] == "invalid_grant"
        assert (
            answered(await _list_video_tasks(client, rotated.json()["access_token"]))["account"]
            == "张三"
        )
        assert (await _list_video_tasks(client, granted["access_token"])).status_code == 401


async def test_request_bound_for_another_host_is_not_marked_as_returning_to_this_device(
    mcp_app: FastAPI,
) -> None:
    remote = "https://client.example.com/callback"
    async with site(mcp_app) as client:
        registered = await post_registration(client, remote)
        assert registered.status_code == 201, registered.text
        _, challenge = pkce()
        pending = await request_id(
            client, str(registered.json()["client_id"]), challenge, redirect_uri=remote
        )

        assert (await client.get(f"/oauth/requests/{pending}")).json() == {
            "clientName": "桌面客户端",
            "redirectHost": "client.example.com",
            "returnsToThisDevice": False,
        }


async def test_deciding_needs_login_and_each_request_is_used_once(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with site(mcp_app) as client, site(mcp_app) as user:
        await login_as_editor(user, migrated_pg)
        client_id = await register(client)
        _, challenge = pkce()

        approve_id = await request_id(client, client_id, challenge)
        assert (await client.get(f"/oauth/requests/{approve_id}")).json() == {
            "clientName": "桌面客户端",
            "redirectHost": "127.0.0.1",
            "returnsToThisDevice": True,
        }
        assert (await client.post(f"/oauth/requests/{approve_id}:approve")).status_code == 401
        assert (await client.post(f"/oauth/requests/{approve_id}:deny")).status_code == 401
        assert (await user.post(f"/oauth/requests/{approve_id}:approve")).status_code == 200
        assert (await user.get(f"/oauth/requests/{approve_id}")).status_code == 404
        assert (await user.post(f"/oauth/requests/{approve_id}:approve")).status_code == 404

        assert (await user.get("/oauth/requests/no-such-request")).status_code == 404

        expired_id = await request_id(client, client_id, challenge)
        async with connected(migrated_pg) as conn:
            await conn.execute(
                text(
                    "UPDATE iclip.mcp_oauth_requests SET expires_at = now() - interval '1 second'"
                    " WHERE id = :id"
                ),
                {"id": expired_id},
            )
        assert (await user.get(f"/oauth/requests/{expired_id}")).status_code == 404
        assert (await user.post(f"/oauth/requests/{expired_id}:approve")).status_code == 404

        deny_id = await request_id(client, client_id, challenge)
        denied = await user.post(f"/oauth/requests/{deny_id}:deny")
        assert denied.status_code == 200, denied.text
        redirect_url = denied.json()["redirectUrl"]
        assert redirect_url.startswith(REDIRECT)
        assert query(redirect_url) == {"error": ["access_denied"], "state": ["state-1"]}
        assert (await user.post(f"/oauth/requests/{deny_id}:approve")).status_code == 404


async def test_each_credential_only_works_where_it_belongs(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with site(mcp_app) as client, site(mcp_app) as user:
        await login_as_editor(user, migrated_pg)
        await set_roles_in_db(migrated_pg, "logan@example.com", ["root"])
        issued = await user.post("/api-keys", json={"name": "ci", "permissions": ["tasks:read"]})
        assert issued.status_code == 201, issued.text
        granted = await grant(client, user)

        assert (
            await _list_video_tasks(client, issued.json()["apiKey"]["token"])
        ).status_code == 401
        me = await client.get(
            "/users/me", headers={"Authorization": f"Bearer {granted['access_token']}"}
        )
        assert me.status_code == 401
        cookie_only = await user.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
            headers={"Accept": "application/json, text/event-stream"},
        )
        assert cookie_only.status_code == 401


async def test_desktop_client_with_its_own_origin_reaches_mcp_on_the_real_host(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as user,
        site(mcp_app, Origin="https://desktop.example") as desktop,
    ):
        await login_as_editor(user, migrated_pg)
        granted = await grant(client, user)

        listed = answered(await _list_video_tasks(desktop, granted["access_token"]))

    assert listed["tasks"] == []


async def test_endpoint_logs_one_line_per_request_with_client_and_user_but_no_secrets(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as user,
    ):
        user_id = await login_as_editor(user, migrated_pg)
        with capture_logs(processors=[merge_contextvars]) as logs:
            granted = await grant(client, user)
            assert (await _list_video_tasks(client, granted["access_token"])).status_code == 200

    lines = {line["path"]: line for line in logs if line["event"] == "MCP 入口请求"}
    assert {path: lines[path]["status"] for path in ("/token", "/mcp")} == {
        "/token": 200,
        "/mcp": 200,
    }
    for path in ("/token", "/mcp"):
        assert lines[path]["client_id"] == granted["client_id"]
        assert lines[path]["user_id"] == user_id
    logged = repr(logs)
    for secret in (granted["access_token"], granted["refresh_token"]):
        assert secret not in logged


async def test_tokens_stop_working_once_the_user_is_deactivated(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as user,
    ):
        user_id = await login_as_editor(user, migrated_pg)
        granted = await grant(client, user)
        assert (await _list_video_tasks(client, granted["access_token"])).status_code == 200

        await _deactivate(migrated_pg, user_id)

        assert (await _list_video_tasks(client, granted["access_token"])).status_code == 401


async def test_paths_outside_the_endpoint_keep_the_main_app_404(mcp_app: FastAPI) -> None:
    async with site(mcp_app) as client:
        for path in ("/no-such-path", "/mcp/extra", "/tokens", "/.well-known/other"):
            response = await client.get(path)
            assert (response.status_code, response.json()) == (404, {"detail": "Not Found"}), path
