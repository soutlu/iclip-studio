from __future__ import annotations

import base64
import hashlib
import secrets
import uuid
from datetime import datetime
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

from iclip.config import CatalogImagesSection, CatalogStyleSection, SsoSection
from iclip.domains.products.service import CATALOG_IMAGE_NAMESPACE
from iclip.domains.tasks.models import BUSINESS_TIMEZONE
from tests.helpers import tasks as task_api
from tests.helpers.app import OBJECT_STORE_KEYS, TEST_OBJECT_STORE, make_runtime_config
from tests.helpers.auth import (
    login_as_editor,
    register_and_login,
    set_display_name_in_db,
    set_roles_in_db,
)
from tests.helpers.catalog import (
    CATALOG_IMAGES_URL,
    CATALOG_STYLE_URL,
    FakeCatalog,
    FakeCatalogStyle,
    RecordingFetch,
    style_found,
)
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.pg import connected
from tests.helpers.runtime_backed import build_backed_app

SITE: Final = "https://app.test"
RESOURCE: Final = f"{SITE}/api/mcp"
REDIRECT: Final = "http://127.0.0.1:33418/callback"
MODERN_VERSION: Final = "2026-07-28"
BUCKET_BASE: Final = "https://cdn.example.test"
BOOT: Final = "/catalog-images/ERP/2304/boot-front.webp"
DEMO_IMAGE: Final = "/catalog-images/ERP/2401/demo.webp"


@pytest.fixture
def bucket() -> MemoryObjectStore:
    return MemoryObjectStore(base=BUCKET_BASE)


@pytest.fixture
def mcp_app(
    base_env: None, engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, bucket: MemoryObjectStore
) -> FastAPI:
    """商品图库替身：``A1001`` 的款号资料带品牌与 CT，商品图有一张可转存为封面，颜色只有 BLACK；
    HTTP 建单用的款号有 BLACK、NAVY 两种颜色的图。"""

    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    sso = SsoSection(
        app_name="iclip",
        base_url="https://sso.test",
        redirect_url=f"{SITE}/auth/sso/landing",
    )
    config = make_runtime_config(object_store=TEST_OBJECT_STORE).model_copy(
        update={
            "sso": sso,
            "catalog_images": CatalogImagesSection(url=CATALOG_IMAGES_URL),
            "catalog_style": CatalogStyleSection(url=CATALOG_STYLE_URL),
        }
    )
    styles = FakeCatalogStyle(
        styles={
            "A1001": style_found(
                "A1001",
                {"id": 2, "brandName": "DREAM PAIRS"},
                {"code": "EXC", "name": "Example Comfort"},
            )
        }
    )
    return build_backed_app(
        config,
        engine=engine,
        object_store=bucket,
        image_fetcher=RecordingFetch(),
        catalog_images_transport=httpx.MockTransport(
            FakeCatalog(
                styles={
                    "A1001": [(BOOT, "BLACK")],
                    task_api.STYLE_NO: [(DEMO_IMAGE, "BLACK"), (DEMO_IMAGE, "NAVY")],
                }
            )
        ),
        catalog_style_transport=httpx.MockTransport(styles),
        # 提交时按上面的商品图接口校验颜色
        task_style_colors=None,
    )


def _stored(path: str) -> str:
    return f"{BUCKET_BASE}/iclip/agent/uploads/{uuid.uuid5(CATALOG_IMAGE_NAMESPACE, path)}.png"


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


async def _call_tool(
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


async def _call_list_tasks(
    client: httpx.AsyncClient, token: str, *, modern: bool = False
) -> httpx.Response:
    return await _call_tool(client, token, "list_tasks", {}, modern=modern)


def _listed(response: httpx.Response) -> dict[str, Any]:
    assert response.status_code == 200, response.text
    result = response.json()["result"]
    assert result["isError"] is False, result
    return result["structuredContent"]


def _refused(response: httpx.Response) -> str:
    """工具报错的文字；库会在工具自己的文案前加上 ``Error executing tool <名称>: ``。"""

    assert response.status_code == 200, response.text
    result = response.json()["result"]
    assert result["isError"] is True, result
    return result["content"][0]["text"]


def _order(**overrides: Any) -> dict[str, Any]:
    """一份可以直接提交的 ``create_task`` 参数（MCP 形状）。"""

    return {
        "products": [{"style_no": "A1001", "color": "BLACK"}],
        "delivery_type": "成片",
        "deadline": task_api.future().isoformat(),
        "description": "三十秒的上身效果",
    } | overrides


async def _tasks_created_by(pg_url: str, user_id: str) -> int:
    async with connected(pg_url) as conn:
        found = await conn.execute(
            text("SELECT count(*) FROM iclip.tasks WHERE creator_user_id = CAST(:id AS uuid)"),
            {"id": user_id},
        )
        return int(found.scalar_one())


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
            assert [(task["id"], task["status"], task["stage"]) for task in listed["tasks"]] == [
                (withdrawn["id"], "已撤回", "已撤回"),
                (done["id"], "已交付", "已交付"),
                (in_progress["id"], "进行中", "进行中"),
                (queued["id"], "待认领", "待认领"),
                (draft["id"], "草稿", "草稿"),
            ]
            newest = listed["tasks"][0]
            assert set(newest) == {
                "id",
                "number",
                "title",
                "status",
                "stage",
                "deadline",
                "created_at",
            }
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


async def test_editor_creates_a_submitted_task_and_reads_it_back(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        _site(mcp_app) as site,
        _site(mcp_app) as alice,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        await set_display_name_in_db(migrated_pg, "alice@example.com", "张三")
        token = (await _grant(site, alice))["access_token"]
        deadline = task_api.future().isoformat()

        created = _listed(
            await _call_tool(
                site,
                token,
                "create_task",
                {
                    "products": [
                        {"style_no": " a1001 ", "color": "BLACK"},
                        {"style_no": "zz9", "color": "不限颜色"},
                    ],
                    "delivery_type": "混剪",
                    "deadline": deadline,
                    "description": "三十秒的上身效果",
                    "platform": "TikTok",
                    "duration_seconds": 30,
                    "reference_urls": [
                        "https://example.com/ref.mp4",
                        "https://example.com/ref.mp4",
                    ],
                },
            )
        )
        number = created["number"]
        assert set(created) == {"id", "number", "title", "status"}
        assert created["status"] == "待认领"

        listed = _listed(await _call_list_tasks(site, token))["tasks"]
        assert [(task["id"], task["number"]) for task in listed] == [(created["id"], number)]

        detail = _listed(await _call_tool(site, token, "get_task", {"number": number}))
        submitted = datetime.fromisoformat(detail["submitted_at"]).astimezone(BUSINESS_TIMEZONE)
        assert created["title"] == f"{submitted:%Y%m%d}_DREAM PAIRS_A1001_TikTok_{number}_US"
        assert {key: detail[key] for key in detail if not key.endswith("_at")} == {
            "id": created["id"],
            "number": number,
            "title": created["title"],
            "status": "待认领",
            "stage": "待认领",
            "creator": "张三",
            "producer": None,
            "products": [
                {
                    "style_no": "A1001",
                    "color": "BLACK",
                    "brand": "DREAM PAIRS",
                    "ct": "Example Comfort",
                },
                {"style_no": "ZZ9", "color": "不限颜色", "brand": None, "ct": None},
            ],
            "delivery_type": "混剪",
            "production_method": "AI",
            "deadline": deadline,
            "description": "三十秒的上身效果",
            "country": "US",
            "platform": "TikTok",
            "duration_seconds": 30,
            "reference_urls": ["https://example.com/ref.mp4"],
            "deliveries": [],
        }
        assert detail["claimed_at"] is None

        # 封面以缩小权限后的调用者名义转存；get_task 不返回图片地址，经 HTTP 核对。
        stored = (await alice.get(f"{task_api.URL}/{created['id']}")).json()["task"]
        assert [product["coverUrl"] for product in stored["products"]] == [_stored(BOOT), None]


async def test_viewer_cannot_create_tasks_over_mcp(mcp_app: FastAPI, migrated_pg: str) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        _site(mcp_app) as site,
        _site(mcp_app) as viewer,
    ):
        viewer_id = await register_and_login(viewer, username="vera", email="vera@example.com")
        token = (await _grant(site, viewer))["access_token"]

        refused = _refused(await _call_tool(site, token, "create_task", _order()))

        assert refused == (
            "Error executing tool create_task: "
            "当前账号是查看者，不能创建需求单，请联系管理员调整角色"
        )
        assert await _tasks_created_by(migrated_pg, viewer_id) == 0


async def test_create_task_reports_the_backend_sentence_and_leaves_nothing_behind(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        _site(mcp_app) as site,
        _site(mcp_app) as alice,
    ):
        alice_id = await login_as_editor(alice, migrated_pg, username="alice")
        token = (await _grant(site, alice))["access_token"]
        without_deadline = _order()
        del without_deadline["deadline"]
        duplicated = [
            {"style_no": "a1001", "color": "BLACK"},
            {"style_no": " A1001 ", "color": "RED"},
        ]
        http_duplicate = await task_api.create(
            alice,
            products=[
                {"styleNo": "a1001", "color": "BLACK"},
                {"styleNo": " A1001 ", "color": "RED"},
            ],
        )
        assert http_duplicate.status_code == 422, http_duplicate.text

        for arguments, sentence in (
            (_order(products=[{"style_no": "A1001"}]), "提交前须为第 1 款商品选择颜色"),
            # 颜色不在商品库里：报错列出这款的颜色，对方按其中一个重新提交
            (
                _order(products=[{"style_no": "a1001", "color": "RED"}]),
                "第 1 款商品 A1001 没有颜色「RED」，可选颜色：BLACK、不限颜色",
            ),
            (
                _order(products=[{"style_no": "zz9", "color": "BLACK"}]),
                "第 1 款商品 ZZ9 在商品库里查不到颜色，只能填「不限颜色」",
            ),
            (without_deadline, "提交前须填写期望交付日"),
            (_order(products=duplicated), http_duplicate.json()["detail"]),
        ):
            refused = _refused(await _call_tool(site, token, "create_task", arguments))
            assert refused == f"Error executing tool create_task: {sentence}"

        # 第一版不收产品图：商品里多传的字段要报错，不能丢掉后照常建单。
        with_images = [
            {"style_no": "A1001", "color": "BLACK", "image_urls": ["https://example.com/a.png"]}
        ]
        _refused(await _call_tool(site, token, "create_task", _order(products=with_images)))

        assert http_duplicate.json()["detail"] == "products: 同一张需求单里的商品款号不能重复"
        assert await _tasks_created_by(migrated_pg, alice_id) == 0


async def test_get_task_shows_only_own_tasks_including_drafts(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        _site(mcp_app) as site,
        _site(mcp_app) as alice,
        _site(mcp_app) as bob,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        await login_as_editor(bob, migrated_pg, username="bob")
        own_draft = await task_api.drafted(alice, deadline=None, description="")
        foreign_submitted = await task_api.submitted(bob)
        foreign_draft = await task_api.drafted(bob)
        token = (await _grant(site, alice))["access_token"]

        for number in (foreign_submitted["number"], foreign_draft["number"], 1, 2**63):
            refused = _refused(await _call_tool(site, token, "get_task", {"number": number}))
            assert refused == "Error executing tool get_task: 需求单不存在", number

        draft = _listed(await _call_tool(site, token, "get_task", {"number": own_draft["number"]}))
        assert (draft["id"], draft["status"], draft["title"], draft["deadline"]) == (
            own_draft["id"],
            "草稿",
            None,
            None,
        )
        assert draft["products"] == [
            {"style_no": task_api.STYLE_NO, "color": "BLACK", "brand": None, "ct": None}
        ]


async def test_get_task_gives_the_stored_address_of_a_transferred_reference(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    brief = "https://example.com/brief.pdf"
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        _site(mcp_app) as site,
        _site(mcp_app) as alice,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        draft = await task_api.drafted(
            alice, referenceUrls=["https://vm.tiktok.com/ZMfake01/", brief]
        )
        reference_id = draft["references"][0]["id"]
        stored = f"{BUCKET_BASE}/iclip/agent/task-references/{reference_id}.mp4"
        # 转存由后台队列完成（见需求单参考项的测试），这里直接把那一行写成已转存
        async with connected(migrated_pg) as conn:
            await conn.execute(
                text(
                    "UPDATE iclip.task_references SET status = 'ready', url = :url"
                    " WHERE id = CAST(:id AS uuid)"
                ),
                {"url": stored, "id": reference_id},
            )
        token = (await _grant(site, alice))["access_token"]

        detail = _listed(await _call_tool(site, token, "get_task", {"number": draft["number"]}))

    assert detail["reference_urls"] == [stored, brief]


async def test_get_task_lists_each_delivered_version(
    mcp_app: FastAPI, migrated_pg: str, bucket: MemoryObjectStore
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        _site(mcp_app) as site,
        _site(mcp_app) as alice,
        _site(mcp_app) as bob,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        await login_as_editor(bob, migrated_pg, username="bob")
        task = await task_api.producing(alice, bob)
        signed = await bob.post(
            "/uploads/sign", json={"contentType": "video/mp4", "width": 1080, "height": 1920}
        )
        upload_id = signed.json()["uploadId"]
        await bucket.put_public_object(
            object_key=f"iclip/agent/uploads/{upload_id}.mp4",
            content=b"final-cut",
            content_type="video/mp4",
        )
        upload = (await bob.post(f"/uploads/{upload_id}/confirm")).json()
        await task_api.act(
            bob,
            task["id"],
            "deliver",
            video={"uploadId": upload_id, "fileName": "成片-A.mp4", "durationMs": 15000},
        )
        await task_api.act(alice, task["id"], "request-changes", feedback="背景换成白色")
        await task_api.act(bob, task["id"], "deliver", deliveryUrl="https://drive.example.com/v2")
        token = (await _grant(site, alice))["access_token"]

        async def deliveries() -> tuple[str, list[dict[str, Any]]]:
            detail = _listed(await _call_tool(site, token, "get_task", {"number": task["number"]}))
            for item in detail["deliveries"]:
                assert item.pop("delivered_at")
            return detail["status"], detail["deliveries"]

        first = {
            "version": 1,
            "delivery_url": None,
            "video": {
                "file_name": f"{task['title']}_V1.mp4",
                "url": upload["url"],
                "size_bytes": 9,
                "duration_ms": 15000,
            },
            "outcome": "有修改意见",
            "feedback": "背景换成白色",
        }
        second = {
            "version": 2,
            "delivery_url": "https://drive.example.com/v2",
            "video": None,
            "feedback": None,
        }
        assert await deliveries() == ("已交付", [first, {**second, "outcome": "待验收"}])

        await task_api.act(alice, task["id"], "accept")
        assert await deliveries() == ("已验收", [first, {**second, "outcome": "已验收"}])


async def test_task_with_changes_requested_reads_as_pending_changes_while_still_producing(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        _site(mcp_app) as site,
        _site(mcp_app) as alice,
        _site(mcp_app) as bob,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        await login_as_editor(bob, migrated_pg, username="bob")
        sent_back = await task_api.delivered(alice, bob)
        await task_api.act(alice, sent_back["id"], "request-changes", feedback="换个背景")
        token = (await _grant(site, alice))["access_token"]

        listed = _listed(await _call_list_tasks(site, token))["tasks"]
        detail = _listed(await _call_tool(site, token, "get_task", {"number": sent_back["number"]}))

    assert [(task["id"], task["status"], task["stage"]) for task in listed] == [
        (sent_back["id"], "进行中", "待修改")
    ]
    assert (detail["status"], detail["stage"]) == ("进行中", "待修改")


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
