from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from dataclasses import dataclass, field
from io import BytesIO

import httpx
import pytest
from fastapi import FastAPI
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.config import CatalogImagesSection
from iclip.domains.products.service import CATALOG_IMAGE_NAMESPACE
from tests.helpers.app import OBJECT_STORE_KEYS, TEST_OBJECT_STORE, make_client, make_runtime_config
from tests.helpers.auth import login_as_editor, register_and_login
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.runtime_backed import build_backed_app

CATALOG_URL = "https://catalog.example.test/images"
BUCKET_BASE = "https://cdn.example.test"
BOOT = "/catalog-images/ERP/2304/boot-front.webp"
HEEL = "/catalog-images/ERP/2304/boot-heel.webp"
SOLE = "/catalog-images/ERP/2304/boot-sole.webp"


def preview_url(path: str, signature: int) -> str:
    return f"https://images.example.test{path}?x-oss-process=image%2Fresize%2Cw_640&Signature={signature}"


def original_url(path: str) -> str:
    return f"https://images.example.test{path}"


def picture() -> bytes:
    out = BytesIO()
    Image.new("RGB", (600, 800), "white").save(out, format="PNG")
    return out.getvalue()


@dataclass
class FakeCatalog:
    """商品图接口：按款号原样查；默认答缩略图地址且每次签名不同，带 ``original=true`` 答原图地址，
    两者路径相同；``failure`` 给了就照它失败。"""

    styles: dict[str, list[tuple[str, str]]]
    failure: str | None = None
    requests: list[httpx.Request] = field(default_factory=list[httpx.Request])

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.failure == "timeout":
            raise httpx.ReadTimeout("timed out", request=request)
        if self.failure == "status":
            return httpx.Response(500, text="upstream down")
        if self.failure == "body":
            return httpx.Response(200, json={"items": [{"colorName": "BLACK"}]})
        original = request.url.params.get("original") == "true"
        items = [
            {
                "skcCode": "ignored",
                "colorCode": "01",
                "colorName": color,
                "category": {"name": "ignored"},
                "imageUrl": original_url(path)
                if original
                else preview_url(path, len(self.requests)),
                "expiresAt": "2026-12-10T00:15:00Z",
            }
            for path, color in self.styles.get(request.url.params["code"], [])
        ]
        return httpx.Response(200, json={"items": items})


@dataclass
class RecordingFetch:
    body: bytes = field(default_factory=picture)
    calls: list[str] = field(default_factory=list[str])

    async def __call__(self, url: str, *, max_bytes: int) -> bytes:
        self.calls.append(url)
        return self.body


@pytest.fixture
def catalog() -> FakeCatalog:
    return FakeCatalog(styles={"A1001": [(BOOT, "BLACK"), (HEEL, "BLACK"), (SOLE, "KHAKI")]})


@pytest.fixture
def fetch() -> RecordingFetch:
    return RecordingFetch()


@pytest.fixture
async def app(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    catalog: FakeCatalog,
    fetch: RecordingFetch,
) -> AsyncGenerator[FastAPI]:
    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    config = make_runtime_config(object_store=TEST_OBJECT_STORE).model_copy(
        update={"catalog_images": CatalogImagesSection(url=CATALOG_URL)}
    )
    yield build_backed_app(
        config,
        engine=engine,
        object_store=MemoryObjectStore(base=BUCKET_BASE),
        image_fetcher=fetch,
        catalog_images_transport=httpx.MockTransport(catalog),
    )


async def test_find_trims_style_no_keeps_case_and_maps_upstream_failures(
    app: FastAPI, catalog: FakeCatalog, pg_url: str
) -> None:
    async with make_client(app) as viewer:
        await register_and_login(viewer, username="viewer", email="viewer@example.com")
        assert (await viewer.get("/catalog-images", params={"styleNo": "A1001"})).status_code == 403
        denied = await viewer.post(
            "/catalog-images:import", json={"styleNo": "A1001", "path": BOOT}
        )
        assert denied.status_code == 403
    assert catalog.requests == []

    async with make_client(app) as client:
        await login_as_editor(client, pg_url)
        found = await client.get("/catalog-images", params={"styleNo": "  A1001 "})
        assert found.status_code == 200, found.text
        assert found.json() == {
            "images": [
                {"path": path, "url": preview_url(path, 1), "colorName": color}
                for path, color in ((BOOT, "BLACK"), (HEEL, "BLACK"), (SOLE, "KHAKI"))
            ]
        }
        # 预览不带 original，用对方默认的缩略图
        assert dict(catalog.requests[0].url.params) == {"type": "ERP", "code": "A1001"}
        assert catalog.requests[0].url.copy_with(query=None) == CATALOG_URL

        lower = await client.get("/catalog-images", params={"styleNo": "a1001"})
        assert lower.json() == {"images": []}
        assert catalog.requests[-1].url.params["code"] == "a1001"

        blank = await client.get("/catalog-images", params={"styleNo": "   "})
        assert (blank.status_code, blank.json()["detail"]) == (422, "款号不能为空")
        assert len(catalog.requests) == 2

        for failure in ("status", "timeout", "body"):
            catalog.failure = failure
            for response in (
                await client.get("/catalog-images", params={"styleNo": "A1001"}),
                await client.post(
                    "/catalog-images:import", json={"styleNo": "A1001", "path": BOOT}
                ),
            ):
                assert (response.status_code, response.json()) == (
                    502,
                    {"detail": "商品图读取失败"},
                ), failure


async def test_import_requeries_and_stores_each_image_once(
    app: FastAPI, catalog: FakeCatalog, fetch: RecordingFetch, pg_url: str
) -> None:
    expected = f"{BUCKET_BASE}/iclip/agent/uploads/{uuid.uuid5(CATALOG_IMAGE_NAMESPACE, BOOT)}.png"
    async with make_client(app) as client:
        await login_as_editor(client, pg_url)
        missing = await client.post(
            "/catalog-images:import", json={"styleNo": "A1001", "path": "/catalog-images/x.webp"}
        )
        assert (missing.status_code, missing.json()["detail"]) == (404, "该款号下没有这张商品图")
        other_style = await client.post(
            "/catalog-images:import", json={"styleNo": "B2002", "path": BOOT}
        )
        assert other_style.status_code == 404
        assert fetch.calls == []

        first = await client.post(
            "/catalog-images:import", json={"styleNo": " A1001 ", "path": BOOT}
        )
        assert (first.status_code, first.json()) == (200, {"url": expected})
        # 转存时带 original=true 重新查，用查到的原图地址原样下载
        assert dict(catalog.requests[-1].url.params) == {
            "type": "ERP",
            "code": "A1001",
            "original": "true",
        }
        assert fetch.calls == [original_url(BOOT)]

    async with make_client(app) as other:
        await login_as_editor(other, pg_url, username="sara")
        again = await other.post("/catalog-images:import", json={"styleNo": "A1001", "path": BOOT})
        assert (again.status_code, again.json()) == (200, {"url": expected})
    assert len(fetch.calls) == 1


@pytest.fixture
async def unconfigured_app(base_env: None, engine: AsyncEngine) -> AsyncGenerator[FastAPI]:
    yield build_backed_app(make_runtime_config(), engine=engine)


async def test_both_endpoints_say_catalog_images_are_not_configured(
    unconfigured_app: FastAPI, pg_url: str
) -> None:
    async with make_client(unconfigured_app) as client:
        await login_as_editor(client, pg_url)
        for response in (
            await client.get("/catalog-images", params={"styleNo": "A1001"}),
            await client.post("/catalog-images:import", json={"styleNo": "A1001", "path": BOOT}),
        ):
            assert (response.status_code, response.json()) == (
                409,
                {"detail": "未配置商品图查询", "code": "catalog_images_unconfigured"},
            )
