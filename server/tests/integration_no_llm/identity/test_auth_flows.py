from __future__ import annotations

import httpx
import pytest
from fastapi import FastAPI

from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor, register_and_login

PASSWORD = "password-123"
SECURE_NAME = "__Host-iclip_session"
PLAIN_NAME = "iclip_session"
ALLOWED_ORIGIN = "https://allowed.example"
# make_client 的 Host 是 test；同站的另一个子域名。
SIBLING_ORIGIN = "http://sibling.test"


def parse_set_cookie(response: httpx.Response) -> tuple[str, str, dict[str, str]]:
    """解析响应里唯一的一条 ``Set-Cookie``：名字、值与属性（属性名小写，没有值的属性取空串）。"""

    headers = response.headers.get_list("set-cookie")
    assert len(headers) == 1, headers
    pair, *attributes = (part.strip() for part in headers[0].split(";"))
    name, _, value = pair.partition("=")
    parsed: dict[str, str] = {}
    for attribute in attributes:
        key, _, attribute_value = attribute.partition("=")
        parsed[key.lower()] = attribute_value
    return name, value, parsed


async def _register_and_login_response(client: httpx.AsyncClient) -> httpx.Response:
    created = await client.post(
        "/auth/register",
        json={"email": "logan@example.com", "password": PASSWORD, "username": "logan"},
    )
    assert created.status_code == 201, created.text
    logged_in = await client.post("/auth/login", data={"username": "logan", "password": PASSWORD})
    assert logged_in.status_code == 204, logged_in.text
    return logged_in


async def test_register_login_email_me_logout_and_validation_rules(
    client: httpx.AsyncClient,
) -> None:
    short = await client.post(
        "/auth/register",
        json={"email": "b@example.com", "password": "short", "username": "b"},
    )
    assert short.status_code == 400

    user_id = await register_and_login(client)
    me = await client.get("/users/me")
    assert me.status_code == 200
    user = me.json()["user"]
    assert user["id"] == user_id
    assert user["username"] == "logan"
    assert user["roles"] == ["viewer"]
    assert user["directPermissions"] == []
    assert set(user["permissions"]) == {
        "collections:read",
        "tasks:read",
        "inspirations:read",
        "generation:read",
        "agent:read",
    }
    assert "displayName" in user and "display_name" not in user
    assert user["departments"] == []

    dup = await client.post(
        "/auth/register",
        json={"email": "other@example.com", "password": PASSWORD, "username": "logan"},
    )
    assert dup.status_code == 400

    assert (await client.post("/auth/logout")).status_code == 204
    assert (await client.get("/users/me")).status_code == 401

    bad = await client.post("/auth/login", data={"username": "logan", "password": "nope-nope"})
    assert bad.status_code == 400
    assert (await client.get("/users/me")).status_code == 401

    ok = await client.post(
        "/auth/login", data={"username": "logan@example.com", "password": PASSWORD}
    )
    assert ok.status_code == 204
    assert (await client.get("/users/me")).status_code == 200


@pytest.mark.parametrize("cookie_secure", [True], ids=["secure"])
async def test_secure_mode_sets_a_host_prefixed_cookie_and_ignores_the_plain_name(
    app: FastAPI,
) -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://test"
    ) as client:
        name, token, attributes = parse_set_cookie(await _register_and_login_response(client))
        assert name == SECURE_NAME
        assert attributes["path"] == "/"
        assert "secure" in attributes
        assert "httponly" in attributes
        assert "domain" not in attributes
        assert (await client.get("/users/me")).status_code == 200

        async with make_client(app) as other:
            me = await other.get("/users/me", headers={"cookie": f"{PLAIN_NAME}={token}"})
            assert me.status_code == 401, "开 cookie_secure 后不带前缀的旧名字不算登录"

        logged_out = await client.post("/auth/logout")
        assert logged_out.status_code == 204, logged_out.text
        name, _, attributes = parse_set_cookie(logged_out)
        assert name == SECURE_NAME
        assert attributes["max-age"] == "0"
        assert attributes["path"] == "/"
        assert "secure" in attributes
        assert "domain" not in attributes
        assert (await client.get("/users/me")).status_code == 401

    scheme = app.openapi()["components"]["securitySchemes"]["SessionCookie"]
    assert scheme == {"type": "apiKey", "in": "cookie", "name": SECURE_NAME}


async def test_plain_mode_sets_the_unprefixed_cookie_without_secure(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    name, token, attributes = parse_set_cookie(await _register_and_login_response(client))

    assert name == PLAIN_NAME
    assert attributes["path"] == "/"
    assert "secure" not in attributes
    assert "domain" not in attributes
    assert (await client.get("/users/me")).status_code == 200
    async with make_client(app) as other:
        me = await other.get("/users/me", headers={"cookie": f"{SECURE_NAME}={token}"})
        assert me.status_code == 401, "不开 cookie_secure 时只认不带前缀的名字"
    scheme = app.openapi()["components"]["securitySchemes"]["SessionCookie"]
    assert scheme["name"] == PLAIN_NAME


@pytest.mark.parametrize("cors_allow_origins", [(ALLOWED_ORIGIN,)], ids=["allowlisted"])
async def test_write_origin_allows_same_allowlisted_or_absent_and_blocks_cross_origin_writes(
    client: httpx.AsyncClient, pg_url: str
) -> None:
    await login_as_editor(client, pg_url)

    assert (await client.get("/users/me", headers={"origin": SIBLING_ORIGIN})).status_code == 200

    path = "/conversations/00000000-0000-0000-0000-000000000000"
    for method in ("POST", "PUT", "PATCH", "DELETE"):
        unchecked = await client.request(method, path)
        assert unchecked.status_code != 403, "不带 Origin 时路由自己不答 403"
        refused = await client.request(method, path, headers={"origin": SIBLING_ORIGIN})
        assert refused.status_code == 403, (method, refused.text)
        assert "detail" in refused.json()

    for blocked_origin in (SIBLING_ORIGIN, "null"):
        logout = await client.post("/auth/logout", headers={"origin": blocked_origin})
        assert logout.status_code == 403, (blocked_origin, logout.text)
        assert (await client.get("/users/me")).status_code == 200, "被拒的写请求没有生效"

    for allowed_origin in ("http://test", None, ALLOWED_ORIGIN):
        headers = {} if allowed_origin is None else {"origin": allowed_origin}
        logout = await client.post("/auth/logout", headers=headers)
        assert logout.status_code == 204, (allowed_origin, logout.text)
        assert (await client.get("/users/me")).status_code == 401
        relogin = await client.post("/auth/login", data={"username": "logan", "password": PASSWORD})
        assert relogin.status_code == 204, relogin.text
