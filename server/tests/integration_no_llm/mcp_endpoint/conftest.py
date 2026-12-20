from __future__ import annotations

from typing import Final

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.config import CatalogImagesSection, CatalogStyleSection, SsoSection
from tests.helpers import tasks as task_api
from tests.helpers.app import OBJECT_STORE_KEYS, TEST_OBJECT_STORE, make_runtime_config
from tests.helpers.catalog import (
    CATALOG_IMAGES_URL,
    CATALOG_STYLE_URL,
    FakeCatalog,
    FakeCatalogStyle,
    RecordingFetch,
    style_found,
)
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.mcp_endpoint import BOOT, BUCKET_BASE, SITE
from tests.helpers.runtime_backed import build_backed_app

DEMO_IMAGE: Final = "/catalog-images/ERP/2401/demo.webp"


@pytest.fixture
def bucket() -> MemoryObjectStore:
    return MemoryObjectStore(base=BUCKET_BASE)


@pytest.fixture
def catalog() -> FakeCatalog:
    """商品图接口：``A1001`` 有一张可转存为封面的图，颜色只有 BLACK；HTTP 建单用的款号有 BLACK、NAVY。"""

    return FakeCatalog(
        styles={
            "A1001": [(BOOT, "BLACK")],
            task_api.STYLE_NO: [(DEMO_IMAGE, "BLACK"), (DEMO_IMAGE, "NAVY")],
        }
    )


@pytest.fixture
def mcp_app(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    bucket: MemoryObjectStore,
    catalog: FakeCatalog,
) -> FastAPI:
    """款号资料里 ``A1001`` 带品牌与 CT；提交与查颜色都按 ``catalog`` 的颜色。"""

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
        catalog_images_transport=httpx.MockTransport(catalog),
        catalog_style_transport=httpx.MockTransport(styles),
        task_style_colors=None,
    )
