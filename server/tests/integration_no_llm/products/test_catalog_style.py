from __future__ import annotations

from collections.abc import AsyncGenerator

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.config import CatalogStyleSection
from tests.helpers.app import make_client, make_runtime_config
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.catalog import CATALOG_STYLE_URL, FakeCatalogStyle, style_found
from tests.helpers.runtime_backed import build_backed_app


@pytest.fixture
def catalog() -> FakeCatalogStyle:
    return FakeCatalogStyle(
        styles={
            "A1001": style_found(
                "A1001",
                {"id": 2, "brandName": "Example Brand"},
                {"code": "EXC", "name": "Example Comfort"},
            ),
            "B2002": style_found("B2002", {"id": 7, "brandName": "Other Brand"}, None),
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
    app: FastAPI, catalog: FakeCatalogStyle, pg_url: str
) -> None:
    async with make_client(app) as anonymous:
        response = await anonymous.get("/catalog-styles", params={"styleNo": "A1001"})
        assert response.status_code == 401
    async with make_client(app) as viewer:
        await register_and_login(viewer, username="viewer", email="viewer@example.com")
        await set_roles_in_db(pg_url, "viewer@example.com", ["viewer"])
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

        # 上游按大小写精确匹配：小写款号原样发出，商品库里没有这个款号答 404
        lower = await client.get("/catalog-styles", params={"styleNo": "a1001"})
        assert (lower.status_code, lower.json()) == (
            404,
            {"detail": "商品库里没有款号 a1001，请核对款号", "code": "catalog_style_not_found"},
        )
        assert dict(catalog.requests[-1].url.params) == {"style": "a1001"}

        blank = await client.get("/catalog-styles", params={"styleNo": "   "})
        assert (blank.status_code, blank.json()["detail"]) == (422, "款号不能为空")
        assert len(catalog.requests) == 3


async def test_placeholder_ct_codes_mean_no_ct_and_codes_are_trimmed(
    app: FastAPI, catalog: FakeCatalogStyle, pg_url: str
) -> None:
    brand = {"id": 2, "brandName": "Example Brand"}
    for style_no, code in (("P1", ""), ("P2", "  "), ("P3", "EMPTY"), ("P4", " / ")):
        catalog.styles[style_no] = style_found(style_no, brand, {"code": code, "name": "占位"})
    catalog.styles["T1"] = style_found("T1", brand, {"code": " EXC\t", "name": "Example"})
    async with make_client(app) as client:
        await login_as_editor(client, pg_url)
        for style_no in ("P1", "P2", "P3", "P4"):
            response = await client.get("/catalog-styles", params={"styleNo": style_no})
            assert (response.status_code, response.json()["ct"]) == (200, None), style_no

        trimmed = await client.get("/catalog-styles", params={"styleNo": "T1"})
        assert (trimmed.status_code, trimmed.json()["ct"]) == (
            200,
            {"code": "EXC", "name": "Example"},
        )


async def test_upstream_failures_answer_502(
    app: FastAPI, catalog: FakeCatalogStyle, pg_url: str
) -> None:
    async with make_client(app) as client:
        await login_as_editor(client, pg_url)
        # route-404：不是「没有这个款号」的 404（如地址配错），按读不到处理，不说成款号不对
        for failure in (
            "status",
            "route-404",
            "timeout",
            "not-json",
            "no-brand-name",
            "no-brand-key",
        ):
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
