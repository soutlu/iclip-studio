from __future__ import annotations

import base64
import hashlib
import secrets
from typing import Any, Final
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi import FastAPI
from mcp_types import CLIENT_CAPABILITIES_META_KEY, PROTOCOL_VERSION_META_KEY
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine
from structlog.contextvars import merge_contextvars
from structlog.testing import capture_logs

from iclip.config import SsoSection
from tests.helpers import tasks as task_api
from tests.helpers.app import make_runtime_config
from tests.helpers.auth import login_as_editor, set_display_name_in_db, set_roles_in_db
from tests.helpers.pg import connected
from tests.helpers.runtime_backed import build_backed_app

SITE: Final = "https://app.test"
RESOURCE: Final = f"{SITE}/api/mcp"
REDIRECT: Final = "http://127.0.0.1:33418/callback"
MODERN_VERSION: Final = "2026-07-28"


@pytest.fixture
def mcp_app(base_env: None, engine: AsyncEngine) -> FastAPI:
    sso = SsoSection(
        app_name="iclip",
        base_url="https://sso.test",
        redirect_url=f"{SITE}/auth/sso/landing",
    )
    return build_backed_app(make_runtime_config().model_copy(update={"sso": sso}), engine=engine)


def _site(app: FastAPI, **headers: str) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=SITE, headers=headers)


def _pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode()).digest()
    return verifier, base64.urlsafe_b64encode(digest).decode().rstrip("=")


async def _post_registration(client: httpx.AsyncClient, redirect_uri: str) -> httpx.Response:
    return await client.post(
        "/register",
        json={
            "redirect_uris": [redirect_uri],
            "client_name": "桌面客户端",
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
        },
    )


async def _register(client: httpx.AsyncClient) -> str:
    registered = await _post_registration(client, REDIRECT)
    assert registered.status_code == 201, registered.text
    return str(registered.json()["client_id"])


async def _authorize(
    client: httpx.AsyncClient,
    client_id: str,
    challenge: str,
    *,
    resource: str = RESOURCE,
    redirect_uri: str = REDIRECT,
) -> httpx.Response:
    return await client.get(
        "/authorize",
        params={
            "response_type": "code",
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "state": "state-1",
            "scope": "tasks",
            "resource": resource,
        },
    )


async def _request_id(
    client: httpx.AsyncClient, client_id: str, challenge: str, *, redirect_uri: str = REDIRECT
) -> str:
    started = await _authorize(client, client_id, challenge, redirect_uri=redirect_uri)
    assert started.status_code == 302, started.text
    location = started.headers["location"]
    assert location.startswith(f"{SITE}/oauth/consent/")
    return location.rsplit("/", 1)[1]


def _query(url: str) -> dict[str, list[str]]:
    return parse_qs(urlsplit(url).query)


async def _grant(site: httpx.AsyncClient, user: httpx.AsyncClient) -> dict[str, Any]:
    client_id = await _register(site)
    verifier, challenge = _pkce()
    request_id = await _request_id(site, client_id, challenge)
    approved = await user.post(f"/oauth/requests/{request_id}:approve")
    assert approved.status_code == 200, approved.text
    code = _query(approved.json()["redirectUrl"])["code"][0]
    exchanged = await site.post(
        "/token",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": REDIRECT,
            "client_id": client_id,
            "code_verifier": verifier,
            "resource": RESOURCE,
        },
    )
    assert exchanged.status_code == 200, exchanged.text
    return {"client_id": client_id, **exchanged.json()}


async def _call_list_tasks(
    client: httpx.AsyncClient, token: str, *, modern: bool = False
) -> httpx.Response:
    params: dict[str, Any] = {"name": "list_tasks", "arguments": {}}
    headers = {
        "Accept": "application/json, text/event-stream",
        "Authorization": f"Bearer {token}",
    }
    if modern:
        params["_meta"] = {
            PROTOCOL_VERSION_META_KEY: MODERN_VERSION,
            CLIENT_CAPABILITIES_META_KEY: {},
        }
        headers |= {
            "MCP-Protocol-Version": MODERN_VERSION,
            "Mcp-Method": "tools/call",
            "Mcp-Name": "list_tasks",
        }
    return await client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": params},
        headers=headers,
    )


def _listed(response: httpx.Response) -> dict[str, Any]:
    assert response.status_code == 200, response.text
    result = response.json()["result"]
    assert result["isError"] is False, result
    return result["structuredContent"]


async def _deactivate(pg_url: str, user_id: str) -> None:
    async with connected(pg_url) as conn:
        await conn.execute(
            text("UPDATE iclip.users SET is_active = false WHERE id = CAST(:id AS uuid)"),
            {"id": user_id},
        )


async def test_mcp_without_credentials_answers_401_pointing_at_resource_metadata(
    mcp_app: FastAPI,
) -> None:
    async with _site(mcp_app) as site:
        response = await site.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})

    assert response.status_code == 401
    assert (
        f'resource_metadata="{SITE}/.well-known/oauth-protected-resource/api/mcp"'
        in response.headers["www-authenticate"]
    )


async def test_metadata_documents_name_this_site_and_the_mcp_resource(mcp_app: FastAPI) -> None:
    async with _site(mcp_app) as site:
        server = (await site.get("/.well-known/oauth-authorization-server")).json()
        resource = (await site.get("/.well-known/oauth-protected-resource/api/mcp")).json()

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
    async with _site(mcp_app) as site:
        for redirect_uri in (
            "javascript:alert(1)//",
            "JavaScript://x/%0aalert(1)",
            "data:text/html,x",
        ):
            refused = await _post_registration(site, redirect_uri)
            assert (refused.status_code, refused.json()["error"]) == (400, "invalid_redirect_uri")
        assert (await _post_registration(site, "cursor://anysphere/callback")).status_code == 201


async def test_granted_client_lists_only_own_tasks_and_refresh_rotates(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        _site(mcp_app) as site,
        _site(mcp_app) as alice,
        _site(mcp_app) as bob,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        await set_display_name_in_db(migrated_pg, "alice@example.com", "张三")
        await login_as_editor(bob, migrated_pg, username="bob")
        draft = await task_api.drafted(alice)
        queued = await task_api.submitted(alice)
        in_progress = await task_api.producing(alice, bob)
        done = await task_api.delivered(alice, bob)
        withdrawn = await task_api.act(alice, (await task_api.submitted(alice))["id"], "withdraw")
        # alice 认领了 bob 的单：她是制作人但不是下单人，不在她的列表里
        await task_api.act(alice, (await task_api.submitted(bob))["id"], "claim")

        client_id = await _register(site)
        _, challenge = _pkce()
        foreign = await _authorize(site, client_id, challenge, resource="https://other.test/mcp")
        assert _query(foreign.headers["location"])["error"] == ["invalid_target"]

        granted = await _grant(site, alice)
        assert granted["expires_in"] == 3600 and granted["scope"] == "tasks"

        initialized = await site.post(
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
        assert initialized.json()["result"]["serverInfo"]["name"] == "iclip"

        for modern in (False, True):
            listed = _listed(await _call_list_tasks(site, granted["access_token"], modern=modern))
            assert listed["account"] == "张三"
            assert [(task["id"], task["status"]) for task in listed["tasks"]] == [
                (withdrawn["id"], "已撤回"),
                (done["id"], "已交付"),
                (in_progress["id"], "进行中"),
                (queued["id"], "待认领"),
                (draft["id"], "草稿"),
            ]
            newest = listed["tasks"][0]
            assert set(newest) == {"id", "number", "title", "status", "deadline", "created_at"}
            assert (newest["number"], newest["title"], newest["deadline"]) == (
                withdrawn["number"],
                withdrawn["title"],
                withdrawn["deadline"],
            )
            assert listed["tasks"][-1]["title"] is None

        refresh = {"grant_type": "refresh_token", "client_id": granted["client_id"]}
        rotated = await site.post(
            "/token", data={**refresh, "refresh_token": granted["refresh_token"]}
        )
        assert rotated.status_code == 200, rotated.text
        reused = await site.post(
            "/token", data={**refresh, "refresh_token": granted["refresh_token"]}
        )
        assert reused.status_code == 400 and reused.json()["error"] == "invalid_grant"
        assert (
            _listed(await _call_list_tasks(site, rotated.json()["access_token"]))["account"]
            == "张三"
        )
        assert (await _call_list_tasks(site, granted["access_token"])).status_code == 401


async def test_request_bound_for_another_host_is_not_marked_as_returning_to_this_device(
    mcp_app: FastAPI,
) -> None:
    remote = "https://client.example.com/callback"
    async with _site(mcp_app) as site:
        registered = await _post_registration(site, remote)
        assert registered.status_code == 201, registered.text
        _, challenge = _pkce()
        request_id = await _request_id(
            site, str(registered.json()["client_id"]), challenge, redirect_uri=remote
        )

        assert (await site.get(f"/oauth/requests/{request_id}")).json() == {
            "clientName": "桌面客户端",
            "redirectHost": "client.example.com",
            "returnsToThisDevice": False,
        }


async def test_deciding_needs_login_and_each_request_is_used_once(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with _site(mcp_app) as site, _site(mcp_app) as user:
        await login_as_editor(user, migrated_pg)
        client_id = await _register(site)
        _, challenge = _pkce()

        approve_id = await _request_id(site, client_id, challenge)
        assert (await site.get(f"/oauth/requests/{approve_id}")).json() == {
            "clientName": "桌面客户端",
            "redirectHost": "127.0.0.1",
            "returnsToThisDevice": True,
        }
        assert (await site.post(f"/oauth/requests/{approve_id}:approve")).status_code == 401
        assert (await site.post(f"/oauth/requests/{approve_id}:deny")).status_code == 401
        assert (await user.post(f"/oauth/requests/{approve_id}:approve")).status_code == 200
        assert (await user.get(f"/oauth/requests/{approve_id}")).status_code == 404
        assert (await user.post(f"/oauth/requests/{approve_id}:approve")).status_code == 404

        assert (await user.get("/oauth/requests/no-such-request")).status_code == 404

        expired_id = await _request_id(site, client_id, challenge)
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

        deny_id = await _request_id(site, client_id, challenge)
        denied = await user.post(f"/oauth/requests/{deny_id}:deny")
        assert denied.status_code == 200, denied.text
        redirect_url = denied.json()["redirectUrl"]
        assert redirect_url.startswith(REDIRECT)
        assert _query(redirect_url) == {"error": ["access_denied"], "state": ["state-1"]}
        assert (await user.post(f"/oauth/requests/{deny_id}:approve")).status_code == 404


async def test_each_credential_only_works_where_it_belongs(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with _site(mcp_app) as site, _site(mcp_app) as user:
        await login_as_editor(user, migrated_pg)
        await set_roles_in_db(migrated_pg, "logan@example.com", ["root"])
        issued = await user.post("/api-keys", json={"name": "ci", "permissions": ["tasks:read"]})
        assert issued.status_code == 201, issued.text
        granted = await _grant(site, user)

        assert (await _call_list_tasks(site, issued.json()["apiKey"]["token"])).status_code == 401
        me = await site.get(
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
        _site(mcp_app) as site,
        _site(mcp_app) as user,
        _site(mcp_app, Origin="https://desktop.example") as desktop,
    ):
        await login_as_editor(user, migrated_pg)
        granted = await _grant(site, user)

        listed = _listed(await _call_list_tasks(desktop, granted["access_token"]))

    assert listed["tasks"] == []


async def test_endpoint_logs_one_line_per_request_with_client_and_user_but_no_secrets(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        _site(mcp_app) as site,
        _site(mcp_app) as user,
    ):
        user_id = await login_as_editor(user, migrated_pg)
        with capture_logs(processors=[merge_contextvars]) as logs:
            granted = await _grant(site, user)
            assert (await _call_list_tasks(site, granted["access_token"])).status_code == 200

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
        _site(mcp_app) as site,
        _site(mcp_app) as user,
    ):
        user_id = await login_as_editor(user, migrated_pg)
        granted = await _grant(site, user)
        assert (await _call_list_tasks(site, granted["access_token"])).status_code == 200

        await _deactivate(migrated_pg, user_id)

        assert (await _call_list_tasks(site, granted["access_token"])).status_code == 401


async def test_paths_outside_the_endpoint_keep_the_main_app_404(mcp_app: FastAPI) -> None:
    async with _site(mcp_app) as site:
        for path in ("/no-such-path", "/mcp/extra", "/tokens", "/.well-known/other"):
            response = await site.get(path)
            assert (response.status_code, response.json()) == (404, {"detail": "Not Found"}), path
