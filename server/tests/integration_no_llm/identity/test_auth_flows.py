from __future__ import annotations

import httpx
import pytest
from fastapi import FastAPI

from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor

PASSWORD = "password-123"
SECURE_NAME = "__Host-iclip_session"
PLAIN_NAME = "iclip_session"
ALLOWED_ORIGIN = "https://allowed.example"
SIBLING_ORIGIN = "http://sibling.test"


def parse_set_cookie(response: httpx.Response) -> tuple[str, str, dict[str, str]]:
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


async def test_register_login_plain_cookie_logout_and_sso_disabled(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    assert (await client.get("/auth/sso/authorize")).status_code == 404
    assert (
        await client.post(
            "/auth/register", json={"email": "b@example.com", "password": "short", "username": "b"}
        )
    ).status_code == 400

    logged_in = await _register_and_login_response(client)
    name, token, attributes = parse_set_cookie(logged_in)
    assert name == PLAIN_NAME and attributes["path"] == "/"
    assert "secure" not in attributes and "domain" not in attributes
    assert app.openapi()["components"]["securitySchemes"]["SessionCookie"]["name"] == PLAIN_NAME

    async with make_client(app) as other:
        assert (
            await other.get("/users/me", headers={"cookie": f"{SECURE_NAME}={token}"})
        ).status_code == 401

    user = (await client.get("/users/me")).json()["user"]
    assert (user["username"], user["roles"], user["directPermissions"], user["departments"]) == (
        "logan",
        ["viewer"],
        [],
        [],
    )
    assert set(user["permissions"]) == {
        "collections:read",
        "tasks:read",
        "tasks:write",
        "uploads:write",
        "inspirations:read",
        "generation:read",
        "agent:read",
    }
    assert "displayName" in user and "display_name" not in user

    assert (
        await client.post(
            "/auth/register",
            json={"email": "other@example.com", "password": PASSWORD, "username": "logan"},
        )
    ).status_code == 400
    assert (await client.post("/auth/logout")).status_code == 204
    assert (await client.get("/users/me")).status_code == 401
    assert (
        await client.post("/auth/login", data={"username": "logan", "password": "nope-nope"})
    ).status_code == 400
    assert (
        await client.post(
            "/auth/login", data={"username": "logan@example.com", "password": PASSWORD}
        )
    ).status_code == 204
    assert (await client.get("/users/me")).status_code == 200


@pytest.mark.parametrize("cookie_secure", [True], ids=["secure"])
async def test_secure_mode_sets_a_host_prefixed_cookie_and_ignores_the_plain_name(
    app: FastAPI,
) -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://test"
    ) as client:
        name, token, attributes = parse_set_cookie(await _register_and_login_response(client))
        assert (name, attributes["path"]) == (SECURE_NAME, "/")
        assert "secure" in attributes and "httponly" in attributes and "domain" not in attributes
        assert (await client.get("/users/me")).status_code == 200

        async with make_client(app) as other:
            assert (
                await other.get("/users/me", headers={"cookie": f"{PLAIN_NAME}={token}"})
            ).status_code == 401

        logged_out = await client.post("/auth/logout")
        assert logged_out.status_code == 204
        out_name, _, out_attrs = parse_set_cookie(logged_out)
        assert (out_name, out_attrs["max-age"], out_attrs["path"]) == (SECURE_NAME, "0", "/")
        assert "secure" in out_attrs and "domain" not in out_attrs
        assert (await client.get("/users/me")).status_code == 401

    assert app.openapi()["components"]["securitySchemes"]["SessionCookie"] == {
        "type": "apiKey",
        "in": "cookie",
        "name": SECURE_NAME,
    }


@pytest.mark.parametrize("cors_allow_origins", [(ALLOWED_ORIGIN,)], ids=["allowlisted"])
async def test_write_origin_allows_same_allowlisted_or_absent_and_blocks_cross_origin_writes(
    client: httpx.AsyncClient, pg_url: str
) -> None:
    await login_as_editor(client, pg_url)
    assert (await client.get("/users/me", headers={"origin": SIBLING_ORIGIN})).status_code == 200

    path = "/conversations/00000000-0000-0000-0000-000000000000"
    for method in ("POST", "PUT", "PATCH", "DELETE"):
        assert (await client.request(method, path)).status_code != 403
        refused = await client.request(method, path, headers={"origin": SIBLING_ORIGIN})
        assert refused.status_code == 403 and "detail" in refused.json()

    for blocked in (SIBLING_ORIGIN, "null"):
        assert (await client.post("/auth/logout", headers={"origin": blocked})).status_code == 403
        assert (await client.get("/users/me")).status_code == 200

    for allowed in ("http://test", None, ALLOWED_ORIGIN):
        headers = {} if allowed is None else {"origin": allowed}
        assert (await client.post("/auth/logout", headers=headers)).status_code == 204
        assert (await client.get("/users/me")).status_code == 401
        assert (
            await client.post("/auth/login", data={"username": "logan", "password": PASSWORD})
        ).status_code == 204
