"""对外 MCP 入口的测试辅助：在本站上走一遍 OAuth 授权拿到令牌，再按 JSON-RPC 调工具。"""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import uuid
from typing import Any, Final
from urllib.parse import parse_qs, urlsplit

import httpx
from fastapi import FastAPI
from mcp_types import CLIENT_CAPABILITIES_META_KEY, PROTOCOL_VERSION_META_KEY

from iclip.domains.products.service import CATALOG_IMAGE_NAMESPACE

SITE: Final = "https://app.test"
RESOURCE: Final = f"{SITE}/api/mcp"
REDIRECT: Final = "http://127.0.0.1:33418/callback"
MODERN_VERSION: Final = "2026-07-28"
BUCKET_BASE: Final = "https://cdn.example.test"
"""MCP 入口测试里对象存储的公网地址前缀。"""
BOOT: Final = "/catalog-images/ERP/2304/boot-front.webp"
"""商品图库替身里 ``A1001`` 的那张图。"""


def stored_cover(path: str) -> str:
    """商品图库里 ``path`` 那张图转存为封面后的地址。"""

    return f"{BUCKET_BASE}/iclip/agent/uploads/{uuid.uuid5(CATALOG_IMAGE_NAMESPACE, path)}.png"


def site(app: FastAPI, **headers: str) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=SITE, headers=headers)


def pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode()).digest()
    return verifier, base64.urlsafe_b64encode(digest).decode().rstrip("=")


async def post_registration(client: httpx.AsyncClient, redirect_uri: str) -> httpx.Response:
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


async def register(client: httpx.AsyncClient) -> str:
    registered = await post_registration(client, REDIRECT)
    assert registered.status_code == 201, registered.text
    return str(registered.json()["client_id"])


async def authorize(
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


async def request_id(
    client: httpx.AsyncClient, client_id: str, challenge: str, *, redirect_uri: str = REDIRECT
) -> str:
    started = await authorize(client, client_id, challenge, redirect_uri=redirect_uri)
    assert started.status_code == 302, started.text
    location = started.headers["location"]
    assert location.startswith(f"{SITE}/oauth/consent/")
    return location.rsplit("/", 1)[1]


def query(url: str) -> dict[str, list[str]]:
    return parse_qs(urlsplit(url).query)


async def grant(client: httpx.AsyncClient, user: httpx.AsyncClient) -> dict[str, Any]:
    """注册客户端、由已登录的 ``user`` 同意授权并换成令牌；返回令牌答复加上 ``client_id``。"""

    client_id = await register(client)
    verifier, challenge = pkce()
    pending = await request_id(client, client_id, challenge)
    approved = await user.post(f"/oauth/requests/{pending}:approve")
    assert approved.status_code == 200, approved.text
    code = query(approved.json()["redirectUrl"])["code"][0]
    exchanged = await client.post(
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


async def rpc(
    client: httpx.AsyncClient, token: str, method: str, params: dict[str, Any] | None = None
) -> dict[str, Any]:
    """以令牌发一次 JSON-RPC 请求（如 ``tools/list``、``resources/read``），返回答复的整个 JSON。"""

    response = await client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}},
        headers={
            "Accept": "application/json, text/event-stream",
            "Authorization": f"Bearer {token}",
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


async def call_tool(
    client: httpx.AsyncClient,
    token: str,
    name: str,
    arguments: dict[str, Any],
    *,
    modern: bool = False,
) -> httpx.Response:
    params: dict[str, Any] = {"name": name, "arguments": arguments}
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
            "Mcp-Name": name,
        }
    return await client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": params},
        headers=headers,
    )


def answered(response: httpx.Response) -> dict[str, Any]:
    """成功结果的 ``structuredContent``；文本内容须是同一个对象的 JSON。"""

    assert response.status_code == 200, response.text
    result = response.json()["result"]
    assert result["isError"] is False, result
    assert json.loads(result["content"][0]["text"]) == result["structuredContent"]
    return result["structuredContent"]


def with_view(response: httpx.Response) -> tuple[dict[str, Any], dict[str, Any]]:
    """出卡工具的成功结果：``(structuredContent, _meta.view)``，文本与 ``structuredContent`` 的要求同 ``answered``。"""

    structured = answered(response)
    return structured, response.json()["result"]["_meta"]["view"]


def viewed(response: httpx.Response) -> dict[str, Any]:
    """视图工具的成功结果：完整视图在 ``structuredContent``，文本只是一句话，不含视图数据。"""

    assert response.status_code == 200, response.text
    result = response.json()["result"]
    assert result["isError"] is False, result
    (content,) = result["content"]
    assert not content["text"].startswith(("{", "[")), content["text"]
    assert "http" not in content["text"], content["text"]
    return result["structuredContent"]


def refused(response: httpx.Response) -> tuple[str, dict[str, Any]]:
    """报错结果的 ``(文本, _meta.error)``。"""

    assert response.status_code == 200, response.text
    result = response.json()["result"]
    assert result["isError"] is True, result
    return result["content"][0]["text"], result.get("_meta", {}).get("error", {})


class Tools:
    """以一个令牌调工具：``ok`` 要求成功并返回结构化结果，``error`` 要求报错并返回文本与错误信息。"""

    def __init__(self, client: httpx.AsyncClient, token: str) -> None:
        self._client = client
        self._token = token

    async def call(self, name: str, **arguments: Any) -> httpx.Response:
        return await call_tool(self._client, self._token, name, arguments)

    async def ok(self, name: str, **arguments: Any) -> dict[str, Any]:
        return answered(await self.call(name, **arguments))

    async def error(self, name: str, **arguments: Any) -> tuple[str, dict[str, Any]]:
        return refused(await self.call(name, **arguments))

    async def card(self, name: str, **arguments: Any) -> tuple[dict[str, Any], dict[str, Any]]:
        """出卡工具：``(structuredContent, _meta.view)``。"""

        return with_view(await self.call(name, **arguments))

    async def view(self, name: str, **arguments: Any) -> dict[str, Any]:
        """视图工具：完整视图。"""

        return viewed(await self.call(name, **arguments))

    async def rpc(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return await rpc(self._client, self._token, method, params)


__all__ = [
    "BOOT",
    "BUCKET_BASE",
    "MODERN_VERSION",
    "REDIRECT",
    "RESOURCE",
    "SITE",
    "Tools",
    "answered",
    "authorize",
    "call_tool",
    "grant",
    "pkce",
    "post_registration",
    "query",
    "refused",
    "register",
    "request_id",
    "rpc",
    "site",
    "stored_cover",
    "with_view",
]
