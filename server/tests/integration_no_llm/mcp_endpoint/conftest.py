from __future__ import annotations

from pathlib import Path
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
NAVY_IMAGE: Final = "/catalog-images/ERP/2401/demo-navy.webp"
CATALOG_IMAGES: Final = "https://images.example.test"
"""商品图替身里缩略图所在的源，配置为 ``catalog_images.image_origins``。"""
CARD_FILES: Final = ("drafts.html", "task-list.html", "task-review.html")


@pytest.fixture
def bucket() -> MemoryObjectStore:
    return MemoryObjectStore(base=BUCKET_BASE)


@pytest.fixture
def card_pages(tmp_path: Path) -> Path:
    """放了三张极简卡片页面的目录，每张的正文是自己的文件名。"""

    for name in CARD_FILES:
        (tmp_path / name).write_text(f"<!doctype html><title>{name}</title>", encoding="utf-8")
    return tmp_path


@pytest.fixture
def catalog() -> FakeCatalog:
    """商品图接口：``A1001`` 有一张可转存为封面的图，颜色只有 BLACK；HTTP 建单用的款号有 BLACK、NAVY。"""

    return FakeCatalog(
        styles={
            "A1001": [(BOOT, "BLACK")],
            task_api.STYLE_NO: [(DEMO_IMAGE, "BLACK"), (NAVY_IMAGE, "NAVY")],
        }
    )


@pytest.fixture
def catalog_style() -> FakeCatalogStyle:
    """款号资料接口：``A1001`` 带品牌与 CT；HTTP 建单用的款号与下面列的几个在商品库里，但没有品牌与 CT；
    其余款号商品库里没有。"""

    return FakeCatalogStyle(
        styles={
            "A1001": style_found(
                "A1001",
                {"id": 2, "brandName": "DREAM PAIRS"},
                {"code": "EXC", "name": "Example Comfort"},
            ),
            **{
                style_no: style_found(style_no, None, None)
                for style_no in (
                    task_api.STYLE_NO,
                    "B2002",
                    "ZZ1",
                    "ZZ2",
                    "ZZ3",
                    "ZZ4",
                    "ZZ9",
                    "WAVE-KIT",
                    "PLAIN-KIT",
                    "WAVE-NORTH",
                    "WAVE-SOUTH",
                    "PLAIN-ONE",
                )
            },
        }
    )


@pytest.fixture
def mcp_app(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    bucket: MemoryObjectStore,
    catalog: FakeCatalog,
    catalog_style: FakeCatalogStyle,
    card_pages: Path,
) -> FastAPI:
    """款号资料取自 ``catalog_style``；起草、改草稿商品、提交与查颜色都按 ``catalog`` 的颜色；卡片页面取自
    ``card_pages``。"""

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
            "catalog_images": CatalogImagesSection(
                url=CATALOG_IMAGES_URL, image_origins=(CATALOG_IMAGES,)
            ),
            "catalog_style": CatalogStyleSection(url=CATALOG_STYLE_URL),
        }
    )
    return build_backed_app(
        config,
        engine=engine,
        object_store=bucket,
        image_fetcher=RecordingFetch(),
        catalog_images_transport=httpx.MockTransport(catalog),
        catalog_style_transport=httpx.MockTransport(catalog_style),
        task_style_colors=None,
        mcp_ui_dir=card_pages,
    )
