from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator, Mapping
from datetime import datetime

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.config import CatalogImagesSection, CatalogStyleSection
from iclip.domains.products.service import CATALOG_IMAGE_NAMESPACE
from iclip.domains.tasks.models import BUSINESS_TIMEZONE
from iclip.platform.object_store.store import ObjectStoreUnavailable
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
from tests.helpers.runtime_backed import build_backed_app
from tests.helpers.tasks import URL, People, act, drafted, people_of, producing, submitted

BUCKET_BASE = "https://cdn.example.test"
BOOT = "/catalog-images/ERP/2304/boot-front.webp"
HEEL = "/catalog-images/ERP/2304/boot-heel.webp"
SANDAL = "/catalog-images/ERP/3301/sandal.webp"
MINE = "https://cdn.example.test/iclip/agent/uploads/mine.png"


def stored(path: str) -> str:
    return f"{BUCKET_BASE}/iclip/agent/uploads/{uuid.uuid5(CATALOG_IMAGE_NAMESPACE, path)}.png"


def _products(
    *style_nos: str, images: dict[str, list[str]] | None = None
) -> list[dict[str, object]]:
    return [
        {"styleNo": style_no, "color": "BLACK", "imageUrls": (images or {}).get(style_no, [])}
        for style_no in style_nos
    ]


@pytest.fixture
def styles() -> FakeCatalogStyle:
    return FakeCatalogStyle(
        styles={
            "A1001": style_found(
                "A1001",
                {"id": 2, "brandName": "DREAM PAIRS"},
                {"code": "EXC", "name": "Example Comfort"},
            ),
            "B2002": style_found("B2002", {"id": 7, "brandName": "Other Brand"}, None),
        }
    )


@pytest.fixture
def images() -> FakeCatalog:
    return FakeCatalog(
        styles={"A1001": [(BOOT, "BLACK"), (HEEL, "BLACK")], "B2002": [(SANDAL, "RED")]}
    )


@pytest.fixture
def fetch() -> RecordingFetch:
    return RecordingFetch()


class _Store(MemoryObjectStore):
    down = False

    async def put_public_object(
        self,
        *,
        object_key: str,
        content: bytes,
        content_type: str,
        metadata: Mapping[str, str] | None = None,
    ) -> str:
        if self.down:
            raise ObjectStoreUnavailable("对象存储连接被重置")
        return await super().put_public_object(
            object_key=object_key, content=content, content_type=content_type, metadata=metadata
        )


@pytest.fixture
def store() -> _Store:
    return _Store(base=BUCKET_BASE)


@pytest.fixture
async def app(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    styles: FakeCatalogStyle,
    images: FakeCatalog,
    fetch: RecordingFetch,
    store: _Store,
) -> AsyncGenerator[FastAPI]:
    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    config = make_runtime_config(object_store=TEST_OBJECT_STORE).model_copy(
        update={
            "catalog_images": CatalogImagesSection(url=CATALOG_IMAGES_URL),
            "catalog_style": CatalogStyleSection(url=CATALOG_STYLE_URL),
        }
    )
    yield build_backed_app(
        config,
        engine=engine,
        object_store=store,
        image_fetcher=fetch,
        catalog_images_transport=httpx.MockTransport(images),
        catalog_style_transport=httpx.MockTransport(styles),
    )


@pytest.fixture
async def people(app: FastAPI, pg_url: str) -> AsyncGenerator[People]:
    async with people_of(app, pg_url) as found:
        yield found


def _local_day(stamp: str) -> datetime:
    return datetime.fromisoformat(stamp).astimezone(BUSINESS_TIMEZONE)


async def test_submit_fills_brand_ct_cover_and_title_from_the_first_product(
    people: People, images: FakeCatalog
) -> None:
    task = await submitted(people.creator, products=_products("a1001", "B2002"))
    first, second = task["products"]
    assert first == {
        "styleNo": "A1001",
        "color": "BLACK",
        "imageUrls": [],
        "brand": {"id": 2, "name": "DREAM PAIRS"},
        "ct": {"code": "EXC", "name": "Example Comfort"},
        "coverUrl": stored(BOOT),
    }
    assert (second["brand"], second["ct"], second["coverUrl"]) == (
        {"id": 7, "name": "Other Brand"},
        None,
        stored(SANDAL),
    )
    day = _local_day(task["submittedAt"])
    quarter = (day.month - 1) // 3 + 1
    assert task["title"] == (
        f"{day:%Y%m%d}-Q{quarter}-DREAM PAIRS-A1001-TikTok-{task['number']}-US"
    )
    assert {request.url.params["code"] for request in images.requests} == {"A1001", "B2002"}


async def test_products_with_their_own_images_skip_the_catalog_image_lookup(
    people: People, images: FakeCatalog
) -> None:
    task = await submitted(
        people.creator, products=_products("A1001", "B2002", images={"A1001": [MINE]})
    )
    assert [product["coverUrl"] for product in task["products"]] == [MINE, stored(SANDAL)]
    assert task["products"][0]["brand"] == {"id": 2, "name": "DREAM PAIRS"}
    assert {request.url.params["code"] for request in images.requests} == {"B2002"}


async def test_unknown_style_leaves_fields_empty_and_title_skips_brand(people: People) -> None:
    task = await submitted(people.creator, products=_products("C9999"), platform=None)
    assert {key: task["products"][0][key] for key in ("brand", "ct", "coverUrl")} == {
        "brand": None,
        "ct": None,
        "coverUrl": None,
    }
    day = _local_day(task["submittedAt"])
    assert task["title"] == f"{day:%Y%m%d}-Q{(day.month - 1) // 3 + 1}-C9999-{task['number']}-US"


async def test_upstream_failures_still_submit_with_empty_fields(
    people: People, styles: FakeCatalogStyle, images: FakeCatalog
) -> None:
    styles.failure = "status"
    images.failure = "status"
    task = await submitted(people.creator, products=_products("A1001"))
    product = task["products"][0]
    assert (product["brand"], product["ct"], product["coverUrl"]) == (None, None, None)
    assert "DREAM PAIRS" not in task["title"]


async def test_cover_import_failure_still_submits_without_cover(
    people: People, fetch: RecordingFetch
) -> None:
    fetch.body = b"not an image"
    task = await submitted(people.creator, products=_products("A1001"))
    product = task["products"][0]
    assert (product["brand"]["name"], product["coverUrl"]) == ("DREAM PAIRS", None)
    assert fetch.calls


async def test_object_store_outage_fails_the_submit_and_keeps_the_draft(
    people: People, store: _Store
) -> None:
    store.down = True
    draft = await drafted(people.creator, products=_products("A1001"))
    with pytest.raises(ObjectStoreUnavailable):
        await people.creator.post(f"{URL}/{draft['id']}/submit")
    kept = (await people.creator.get(f"{URL}/{draft['id']}")).json()["task"]
    assert (kept["status"], kept["title"], kept["products"][0]["brand"]) == ("draft", None, None)

    store.down = False
    assert (await act(people.creator, draft["id"], "submit"))["status"] == "submitted"


@pytest.fixture
async def unconfigured(base_env: None, engine: AsyncEngine) -> AsyncGenerator[FastAPI]:
    yield build_backed_app(make_runtime_config(), engine=engine)


async def test_unconfigured_sources_still_submit(unconfigured: FastAPI, pg_url: str) -> None:
    async with people_of(unconfigured, pg_url) as people:
        task = await submitted(people.creator, products=_products("A1001"))
    product = task["products"][0]
    assert (task["status"], product["brand"], product["ct"], product["coverUrl"]) == (
        "submitted",
        None,
        None,
        None,
    )


async def test_draft_images_save_with_the_form_and_freeze_for_the_creator(
    people: People,
) -> None:
    draft = await drafted(people.creator, products=_products("A1001", images={"A1001": [MINE]}))
    assert draft["products"][0]["imageUrls"] == [MINE]
    assert draft["products"][0]["coverUrl"] == MINE
    other = "https://cdn.example.test/iclip/agent/uploads/other.png"
    saved = await people.creator.put(
        f"{URL}/{draft['id']}",
        json={
            "products": _products("A1001", images={"A1001": [other, MINE, other]}),
            "deliveryType": "remix",
            "productionMethod": "live",
            "description": "换了图",
            "deadline": draft["deadline"],
        },
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["task"]["products"][0]["imageUrls"] == [other, MINE]

    task = await act(people.creator, draft["id"], "submit")
    path = f"{URL}/{task['id']}/products/0/images"
    assert (await people.creator.put(path, json={"imageUrls": []})).status_code == 403
    assert (await people.creator.get(f"{URL}/{task['id']}")).json()["task"]["products"][0][
        "imageUrls"
    ] == [other, MINE]


async def test_producer_replaces_images_while_producing(people: People) -> None:
    task = await producing(
        people.creator, people.producer, products=_products("A1001", images={"A1001": [MINE]})
    )
    path = f"{URL}/{task['id']}/products/0/images"
    added = "https://cdn.example.test/iclip/agent/uploads/added.png"

    grown = await people.producer.put(path, json={"imageUrls": [MINE, added, added]})
    assert grown.status_code == 200, grown.text
    assert grown.json()["task"]["products"][0]["imageUrls"] == [MINE, added]
    assert [event["kind"] for event in grown.json()["task"]["events"]] == ["claimed", "submitted"]

    # 删掉下单人给的图
    trimmed = (await people.producer.put(path, json={"imageUrls": [added]})).json()["task"]
    assert (trimmed["products"][0]["imageUrls"], trimmed["products"][0]["coverUrl"]) == (
        [added],
        added,
    )

    cleared = await people.producer.put(path, json={"imageUrls": []})
    product = cleared.json()["task"]["products"][0]
    # 提交时这款有图，没有转存封面，清空后封面为空
    assert (product["imageUrls"], product["coverUrl"]) == ([], None)


async def test_cover_falls_back_to_the_stored_catalog_cover(people: People) -> None:
    task = await producing(people.creator, people.producer, products=_products("A1001"))
    assert task["products"][0]["coverUrl"] == stored(BOOT)
    path = f"{URL}/{task['id']}/products/0/images"
    with_image = await people.producer.put(path, json={"imageUrls": [MINE]})
    assert with_image.json()["task"]["products"][0]["coverUrl"] == MINE
    without = await people.producer.put(path, json={"imageUrls": []})
    assert without.json()["task"]["products"][0]["coverUrl"] == stored(BOOT)


async def test_image_replacement_refusals(people: People) -> None:
    task = await producing(people.creator, people.producer, products=_products("A1001"))
    path = f"{URL}/{task['id']}/products/0/images"
    body = {"imageUrls": [MINE]}

    assert (await people.stranger.put(path, json=body)).status_code == 403
    missing_position = await people.producer.put(f"{URL}/{task['id']}/products/5/images", json=body)
    assert missing_position.status_code == 404
    too_many = [f"https://cdn.example.test/iclip/agent/uploads/{index}.png" for index in range(17)]
    assert (await people.producer.put(path, json={"imageUrls": too_many})).status_code == 422
    assert (
        await people.producer.put(path, json={"imageUrls": ["file:///etc/passwd"]})
    ).status_code == 422
    sixteen = too_many[:16]
    assert (await people.producer.put(path, json={"imageUrls": sixteen})).status_code == 200

    delivered = await act(
        people.producer, task["id"], "deliver", deliveryUrl="https://example.com/v"
    )
    assert (await people.producer.put(path, json=body)).status_code == 409
    await act(people.producer, delivered["id"], "withdraw-delivery")
    assert (await people.producer.put(path, json=body)).status_code == 200

    others_draft = await drafted(people.stranger)
    assert (
        await people.producer.put(f"{URL}/{others_draft['id']}/products/0/images", json=body)
    ).status_code == 404
    assert (
        await people.producer.put(f"{URL}/{uuid.uuid4()}/products/0/images", json=body)
    ).status_code == 404
