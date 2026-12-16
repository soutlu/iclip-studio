from __future__ import annotations

from collections.abc import AsyncGenerator
from dataclasses import dataclass, field
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.config import CatalogStyleSection
from tests.helpers.app import make_client, make_runtime_config
from tests.helpers.auth import login_as_editor, register_and_login
from tests.helpers.runtime_backed import build_backed_app

CATALOG_STYLE_URL = "https://catalog.example.test/catalog-style"


def found(style: str, brand: dict[str, Any] | None, ct: dict[str, Any] | None) -> dict[str, Any]:
    return {
        "style": style,
        "brand": brand,
        "ct": ct,
        "coverUrl": "https://images.example.test/cover.webp?Signature=1",
        "expiresAt": "2026-12-10T00:15:00Z",
    }


@dataclass
class FakeCatalogStyle:
    """款号资料接口：按 ``style`` 原样精确匹配，查不到答 404；``failure`` 给了就照它失败。"""

    styles: dict[str, dict[str, Any]]
    failure: str | None = None
    requests: list[httpx.Request] = field(default_factory=list[httpx.Request])

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.failure == "timeout":
            raise httpx.ReadTimeout("timed out", request=request)
        if self.failure == "status":
            return httpx.Response(503, text="upstream down")
        if self.failure == "not-json":
            return httpx.Response(200, text="<html>gateway</html>")
        if self.failure == "no-brand-name":
            return httpx.Response(200, json=found("A1001", {"id": 2}, None))
        if self.failure == "no-brand-key":
            return httpx.Response(200, json={"style": "A1001", "ct": None})
        body = self.styles.get(request.url.params["style"])
        if body is None:
            return httpx.Response(404, json={"code": "CATALOG_STYLE_NOT_FOUND"})
        return httpx.Response(200, json=body)


@pytest.fixture
def catalog() -> FakeCatalogStyle:
    return FakeCatalogStyle(
        styles={
            "A1001": found(
                "A1001",
                {"id": 2, "brandName": "Example Brand"},
                {"code": "EXC", "name": "Example Comfort"},
            ),
            "B2002": found("B2002", {"id": 7, "brandName": "Other Brand"}, None),
        }
    )


@pytest.fixture
async def app(
    base_env: None, engine: AsyncEngine, catalog: FakeCatalogStyle
) -> AsyncGenerator[FastAPI]:
    config = make_runtime_config().model_copy(
        update={"catalog_style": CatalogStyleSection(url=CATALOG_STYLE_URL)}
    )
    yield build_backed_app(
        config, engine=engine, catalog_style_transport=httpx.MockTransport(catalog)
    )


async def test_requires_login_and_task_write_permission(
    app: FastAPI, catalog: FakeCatalogStyle
) -> None:
    async with make_client(app) as anonymous:
        response = await anonymous.get("/catalog-styles", params={"styleNo": "A1001"})
        assert response.status_code == 401
    async with make_client(app) as viewer:
        await register_and_login(viewer, username="viewer", email="viewer@example.com")
        response = await viewer.get("/catalog-styles", params={"styleNo": "A1001"})
        assert response.status_code == 403
    assert catalog.requests == []


async def test_find_trims_style_no_keeps_case_and_answers_brand_and_ct(
    app: FastAPI, catalog: FakeCatalogStyle, pg_url: str
) -> None:
    async with make_client(app) as client:
        await login_as_editor(client, pg_url)

        both = await client.get("/catalog-styles", params={"styleNo": "  A1001 "})
        assert (both.status_code, both.json()) == (
            200,
            {
                "styleNo": "A1001",
                "brand": {"id": 2, "name": "Example Brand"},
                "ct": {"code": "EXC", "name": "Example Comfort"},
            },
        )
        assert dict(catalog.requests[0].url.params) == {"style": "A1001"}
        assert catalog.requests[0].url.copy_with(query=None) == CATALOG_STYLE_URL

        no_ct = await client.get("/catalog-styles", params={"styleNo": "B2002"})
        assert (no_ct.status_code, no_ct.json()) == (
            200,
            {"styleNo": "B2002", "brand": {"id": 7, "name": "Other Brand"}, "ct": None},
        )

        # 上游按大小写精确匹配：小写款号原样发出，查不到答 200、两者都为 null
        lower = await client.get("/catalog-styles", params={"styleNo": "a1001"})
        assert (lower.status_code, lower.json()) == (
            200,
            {"styleNo": "a1001", "brand": None, "ct": None},
        )
        assert dict(catalog.requests[-1].url.params) == {"style": "a1001"}

        blank = await client.get("/catalog-styles", params={"styleNo": "   "})
        assert (blank.status_code, blank.json()["detail"]) == (422, "款号不能为空")
        assert len(catalog.requests) == 3


async def test_upstream_failures_answer_502(
    app: FastAPI, catalog: FakeCatalogStyle, pg_url: str
) -> None:
    async with make_client(app) as client:
        await login_as_editor(client, pg_url)
        for failure in ("status", "timeout", "not-json", "no-brand-name", "no-brand-key"):
            catalog.failure = failure
            response = await client.get("/catalog-styles", params={"styleNo": "A1001"})
            assert (response.status_code, response.json()) == (
                502,
                {"detail": "品牌与 CT 读取失败"},
            ), failure


@pytest.fixture
async def unconfigured_app(base_env: None, engine: AsyncEngine) -> AsyncGenerator[FastAPI]:
    yield build_backed_app(make_runtime_config(), engine=engine)


async def test_says_catalog_style_is_not_configured(unconfigured_app: FastAPI, pg_url: str) -> None:
    async with make_client(unconfigured_app) as client:
        await login_as_editor(client, pg_url)
        response = await client.get("/catalog-styles", params={"styleNo": "A1001"})
        assert (response.status_code, response.json()) == (
            409,
            {"detail": "未配置品牌与 CT 查询", "code": "catalog_style_unconfigured"},
        )
