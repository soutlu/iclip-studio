from __future__ import annotations

import os
import secrets
import uuid
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from agent_runtime.harness.step_store_pg import PgStepStore
from fastapi import FastAPI
from pydantic_ai.messages import ModelRequest, ModelResponse, TextPart, UserPromptPart
from pydantic_ai_harness.step_persistence import RunRecord, StepEvent
from sqlalchemy.ext.asyncio import AsyncEngine
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from iclip.domains.conversations.final_cut_project import PreviewGrant, PreviewTokens
from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.ws import SESSION_COOKIE, sign_in_as

URL = "/conversations"
AGENT_ID = "storyboard"
APP_ORIGIN = "http://test"
PREVIEW_ORIGIN = "http://preview.test"

FILE_TYPES = (
    ("index.html", "text/html; charset=utf-8"),
    ("compositions/components/标题.html", "text/html; charset=utf-8"),
    ("assets/style.css", "text/css; charset=utf-8"),
    ("assets/main.js", "text/javascript; charset=utf-8"),
    ("assets/main.mjs", "text/javascript; charset=utf-8"),
    ("assets/data.json", "application/json"),
    ("assets/logo.svg", "image/svg+xml"),
    ("assets/notes.txt", "text/plain; charset=utf-8"),
    ("assets/beats.bin", "application/octet-stream"),
    ("assets/README", "application/octet-stream"),
)


def server_tokens() -> PreviewTokens:
    return PreviewTokens(os.environ["AUTH_SECRET"])


@pytest.fixture
def preview_origin() -> str | None:
    return PREVIEW_ORIGIN


@pytest.fixture
async def preview(app: FastAPI) -> AsyncGenerator[httpx.AsyncClient]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url=PREVIEW_ORIGIN
    ) as client:
        yield client


async def open_conversation(client: httpx.AsyncClient) -> str:
    opened = await client.post(URL, json={"agentId": AGENT_ID})
    assert opened.status_code == 201, opened.text
    return str(opened.json()["conversation"]["id"])


async def open_preview(
    client: httpx.AsyncClient, conversation_id: str, *, origin: str | None = APP_ORIGIN
) -> httpx.Response:
    return await client.post(
        f"{URL}/{conversation_id}/final-cut/preview",
        headers={} if origin is None else {"origin": origin},
    )


async def token_for(client: httpx.AsyncClient, conversation_id: str) -> str:
    opened = await open_preview(client, conversation_id)
    assert opened.status_code == 200, opened.text
    return str(opened.json()["token"])


async def create_file(
    client: httpx.AsyncClient, conversation_id: str, path: str, content: str
) -> httpx.Response:
    return await client.post(
        f"{URL}/{conversation_id}/final-cut/files", json={"path": path, "content": content}
    )


def file_url(token: str, path: str) -> str:
    return f"/final-cut/preview/{token}/files/{path}"


async def login_as_governor(client: httpx.AsyncClient, pg_url: str) -> str:
    user_id = await register_and_login(client, username="gov", email="gov@example.com")
    await set_roles_in_db(pg_url, "gov@example.com", ["root"])
    return user_id


async def test_preview_host_isolation_tokens_mime_paths_and_vendor_redirects(
    app: FastAPI, client: httpx.AsyncClient, preview: httpx.AsyncClient, pg_url: str
) -> None:
    owner = uuid.UUID(await login_as_editor(client, pg_url))
    mine = await open_conversation(client)
    other = await open_conversation(client)

    # Preview origin cannot forge writes on app host
    forged = await client.post(
        f"{URL}/{mine}/final-cut/files",
        json={"path": "index.html", "content": "预览页里的脚本写的"},
        headers={"origin": PREVIEW_ORIGIN},
    )
    assert forged.status_code == 403 and "detail" in forged.json()
    assert (await client.get(f"{URL}/{mine}/workspace/files")).json()["files"] == []

    # Create all file types + serve with exact content-type & security headers
    for path, _ in FILE_TYPES:
        assert (await create_file(client, mine, path, f"<!-- {path} -->\n内容")).status_code == 201
    assert (await create_file(client, other, "other.html", "第二段")).status_code == 201

    before = datetime.now(UTC)
    opened = await open_preview(client, mine)
    after = datetime.now(UTC)
    assert opened.status_code == 200, opened.text
    ticket = opened.json()
    token = str(ticket["token"])
    other_token = await token_for(client, other)
    assert ticket["origin"] == PREVIEW_ORIGIN
    expires_at = datetime.fromisoformat(ticket["expiresAt"])
    # 过期时间从签发时刻的整秒起算，before 可能落在上一秒，上界只能用响应后的 after
    assert before + timedelta(minutes=59) < expires_at <= after + timedelta(hours=1)
    host = await preview.get(f"/final-cut/preview/{token}/host")
    assert (host.status_code, host.json()) == (200, {"appOrigin": APP_ORIGIN})

    for path, content_type in FILE_TYPES:
        served = await preview.get(file_url(token, path))
        assert served.status_code == 200, (path, served.text)
        assert served.content == f"<!-- {path} -->\n内容".encode()
        assert served.headers["content-type"] == content_type
        assert served.headers["cache-control"] == "no-store"
        assert served.headers["x-content-type-options"] == "nosniff"
        assert served.headers["referrer-policy"] == "no-referrer"

    # Host isolation: preview host rejects app routes, app host rejects preview routes
    session = {"cookie": f"{SESSION_COOKIE}={client.cookies.get(SESSION_COOKIE)}"}
    assert (await client.get("/users/me")).status_code == 200
    for method, path in (
        ("POST", "/auth/login"),
        ("GET", "/users/me"),
        ("GET", URL),
        ("GET", f"{URL}/{mine}/workspace/files"),
        ("POST", f"{URL}/{mine}/final-cut/preview"),
        ("GET", "/healthz"),
        ("GET", "/openapi.json"),
    ):
        assert (await preview.request(method, path, headers=session)).status_code == 404
    assert (await client.get(file_url(token, "index.html"))).status_code == 404
    assert (await client.get(f"/final-cut/preview/{token}/host")).status_code == 404

    # Origin & token tampering / expiry / cross-conversation checks
    for origin in (None, f"{APP_ORIGIN}/path"):
        assert (await open_preview(client, mine, origin=origin)).status_code == 422
    assert (await open_preview(client, mine, origin="null")).status_code == 403

    def minted(expires: datetime) -> str:
        return server_tokens().issue(
            PreviewGrant(
                owner_user_id=owner,
                conversation_id=uuid.UUID(mine),
                app_origin=APP_ORIGIN,
                expires_at=expires,
            )
        )

    now = datetime.now(UTC)
    assert (
        await preview.get(file_url(minted(now + timedelta(minutes=5)), "index.html"))
    ).status_code == 200
    first_body, _, first_sig = token.partition(".")
    second_body, _, _ = other_token.partition(".")
    flipped = ("A" if first_sig[0] != "A" else "B") + first_sig[1:]
    for bad in (
        minted(now - timedelta(seconds=1)),
        f"{second_body}.{first_sig}",
        f"{first_body}.{flipped}",
        PreviewTokens(secrets.token_urlsafe(32)).issue(
            PreviewGrant(
                owner_user_id=owner,
                conversation_id=uuid.UUID(mine),
                app_origin=APP_ORIGIN,
                expires_at=now + timedelta(minutes=5),
            )
        ),
        "not-a-token",
    ):
        assert (await preview.get(file_url(bad, "index.html"))).status_code == 403
        assert (await preview.get(f"/final-cut/preview/{bad}/host")).status_code == 403
    assert (await preview.get(file_url(other_token, "index.html"))).status_code == 404
    assert (await preview.get(file_url(other_token, "other.html"))).text == "第二段"

    # Irregular paths & vendor redirects
    base = f"/final-cut/preview/{token}/files"
    for raw in (
        "missing.html",
        "assets/%2E%2E/index.html",
        "%2e%2e/%2e%2e/secret.txt",
        "/index.html",
        "assets//notes.txt",
        "assets%5Cnotes.txt",
        "%2E/index.html",
        "assets/",
        "vendor/",
    ):
        missing = await preview.get(f"{base}/{raw}")
        assert missing.status_code == 404 and missing.json()["detail"] != "Not Found"

    for suffix, target in (
        ("vendor/runtime/player.js", "/hyperframes/vendor/runtime/player.js"),
        (
            "vendor/字体/思源 黑体.woff2",
            "/hyperframes/vendor/%E5%AD%97%E4%BD%93/%E6%80%9D%E6%BA%90%20%E9%BB%91%E4%BD%93.woff2",
        ),
        (
            "vendor/npm/gsap@3.14.2/dist/gsap.min.js",
            "/hyperframes/vendor/npm/gsap@3.14.2/dist/gsap.min.js",
        ),
    ):
        redirected = await preview.get(f"{base}/{suffix}")
        assert (redirected.status_code, redirected.headers["location"]) == (307, target)


async def test_project_file_creation_edits_permissions_and_fork_preview(
    app: FastAPI,
    client: httpx.AsyncClient,
    preview: httpx.AsyncClient,
    engine: AsyncEngine,
    pg_url: str,
) -> None:
    await login_as_editor(client, pg_url)
    mine = await open_conversation(client)
    doomed = await open_conversation(client)
    assert (await client.delete(f"{URL}/{doomed}")).status_code == 204
    assert (await create_file(client, doomed, "index.html", "x")).status_code == 404

    created = await create_file(client, mine, "compositions/components/x.html", "<p>初稿</p>")
    assert created.status_code == 201
    assert created.json() == {"path": "compositions/components/x.html", "version": 1}
    assert (
        await create_file(client, mine, "compositions/components/x.html", "<p>覆盖</p>")
    ).status_code == 409

    for bad in ("../x.html", "/x.html", "a\\x.html", "a//x.html", "a/./x.html", "a/", ""):
        assert (await create_file(client, mine, bad, "x")).status_code == 422

    workspace_path = "final-cut/compositions/components/x.html"
    read = await client.get(f"{URL}/{mine}/workspace/file", params={"path": workspace_path})
    assert read.json()["file"] == {"path": workspace_path, "content": "<p>初稿</p>", "version": 1}
    edited = await client.put(
        f"{URL}/{mine}/workspace/file",
        json={"path": workspace_path, "content": "<p>二稿</p>", "expectedVersion": 1},
    )
    assert edited.status_code == 200 and edited.json()["file"]["version"] == 2
    assert (await create_file(client, mine, "index.html", "原片")).status_code == 201
    mine_token = await token_for(client, mine)
    assert (await preview.get(file_url(mine_token, "compositions/components/x.html"))).text == (
        "<p>二稿</p>"
    )
    assert [
        item["path"] for item in (await client.get(f"{URL}/{mine}/workspace/files")).json()["files"]
    ] == [workspace_path, "final-cut/index.html"]

    # Seed turn so governor can fork and preview its own edited copy
    store = PgStepStore(engine)
    run_id = f"{AGENT_ID}-{uuid.uuid4().hex[:8]}"
    at = datetime(2026, 9, 1, tzinfo=UTC)
    await store.register_run(RunRecord(run_id=run_id, conversation_id=mine))
    await store.append_event(
        StepEvent(run_id=run_id, conversation_id=mine, kind="run_completed", step_index=1)
    )
    assert await store.save_conversation_head(
        mine,
        [
            ModelRequest(parts=[UserPromptPart("开拍", timestamp=at)], run_id=run_id),
            ModelResponse(parts=[TextPart("好的")], timestamp=at, run_id=run_id),
        ],
        revision=0,
    )

    async with make_client(app) as stranger:
        await login_as_editor(stranger, pg_url, username="mallory")
        assert (await open_preview(stranger, mine)).status_code == 404
        assert (await create_file(stranger, mine, "other.html", "x")).status_code == 404

    async with make_client(app) as governor:
        await login_as_governor(governor, pg_url)
        gov_token = await token_for(governor, mine)
        assert (await preview.get(file_url(gov_token, "index.html"))).text == "原片"
        assert (await create_file(governor, mine, "other.html", "x")).status_code == 403
        own = await open_conversation(governor)
        assert (await governor.delete(f"{URL}/{own}")).status_code == 204
        assert (await create_file(governor, own, "index.html", "x")).status_code == 403

        forked = await governor.post(f"{URL}/{mine}:fork", json={"turn": 1})
        assert forked.status_code == 201, forked.text
        copy = forked.json()["conversation"]["id"]
        rewritten = await governor.put(
            f"{URL}/{copy}/workspace/file",
            json={"path": "final-cut/index.html", "content": "改过的片", "expectedVersion": 1},
        )
        assert rewritten.status_code == 200
        copy_token = await token_for(governor, copy)

    assert (await preview.get(file_url(mine_token, "index.html"))).text == "原片"
    assert (await preview.get(file_url(copy_token, "index.html"))).text == "改过的片"


def test_preview_host_refuses_websocket_upgrades(ws_agent_app: FastAPI, pg_url: str) -> None:
    with TestClient(ws_agent_app) as tc:
        session = sign_in_as(tc, pg_url, username="logan", roles=("editor",))
        with tc.websocket_connect("/ws", headers=session) as ws:
            assert ws.receive_json()["type"] == "server_hello"

        with (
            pytest.raises(WebSocketDisconnect),
            tc.websocket_connect(
                "/ws", headers={**session, "host": "preview.test", "origin": PREVIEW_ORIGIN}
            ),
        ):
            pass


@pytest.mark.parametrize("preview_origin", [None], ids=["unconfigured"])
async def test_without_a_preview_origin_no_token_is_issued_and_no_host_serves_previews(
    client: httpx.AsyncClient, pg_url: str
) -> None:
    owner = uuid.UUID(await login_as_editor(client, pg_url))
    mine = await open_conversation(client)

    refused = await open_preview(client, mine)
    assert refused.status_code == 422 and "预览域名" in refused.json()["detail"]

    minted = server_tokens().issue(
        PreviewGrant(
            owner_user_id=owner,
            conversation_id=uuid.UUID(mine),
            app_origin=APP_ORIGIN,
            expires_at=datetime.now(UTC) + timedelta(minutes=5),
        )
    )
    assert (await client.get(f"/final-cut/preview/{minted}/host")).status_code == 404
