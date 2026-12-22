from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator, Mapping
from datetime import date, datetime

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.common.time import business_date
from iclip.config import CatalogImagesSection, CatalogStyleSection
from iclip.domains.products.service import CATALOG_IMAGE_NAMESPACE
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
from tests.helpers.tasks import (
    URL,
    People,
    act,
    create,
    deliver_video,
    drafted,
    people_of,
    producing,
    submitted,
)

BUCKET_BASE = "https://cdn.example.test"
BOOT = "/catalog-images/ERP/2304/boot-front.webp"
HEEL = "/catalog-images/ERP/2304/boot-heel.webp"
SANDAL = "/catalog-images/ERP/3301/sandal.webp"
MINE = "https://cdn.example.test/iclip/agent/uploads/mine.png"


def stored(path: str) -> str:
    return f"{BUCKET_BASE}/iclip/agent/uploads/{uuid.uuid5(CATALOG_IMAGE_NAMESPACE, path)}.png"


BOOT_SIDE = "/catalog-images/ERP/4401/loafer-side.webp"
LOAFER = "/catalog-images/ERP/4401/loafer.webp"
LOAFER_BACK = "/catalog-images/ERP/4401/loafer-back.webp"

# 各款在假商品图接口里有的一种颜色；商品库里没有的款号填「不限颜色」
_COLOR_OF = {"A1001": "BLACK", "B2002": "RED", "C3003": "DARK BROWN"}


def _products(
    *style_nos: str, images: dict[str, list[str]] | None = None
) -> list[dict[str, object]]:
    return [
        {
            "styleNo": style_no,
            "color": _COLOR_OF.get(style_no.upper(), "不限颜色"),
            "imageUrls": (images or {}).get(style_no, []),
        }
        for style_no in style_nos
    ]


def _color_lookups(images: FakeCatalog) -> list[str]:
    """查颜色时的商品图请求（不带 original）里的款号；转存封面查的是原图，不算。"""

    return [
        request.url.params["code"]
        for request in images.requests
        if request.url.params.get("original") != "true"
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
            "C3003": style_found("C3003", None, None),
            # 商品库里有这款，但没有品牌、CT 与商品图
            "D4004": style_found("D4004", None, None),
        }
    )


@pytest.fixture
def images() -> FakeCatalog:
    return FakeCatalog(
        styles={
            "A1001": [(BOOT, "BLACK"), (HEEL, "BLACK")],
            "B2002": [(SANDAL, "RED")],
            "C3003": [(LOAFER, "BLACK"), (BOOT_SIDE, "DARK BROWN"), (LOAFER_BACK, "BLACK")],
        }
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
        # 颜色按上面配置的商品图接口校验
        task_style_colors=None,
    )


def _business_day(stamp: str) -> date:
    return business_date(datetime.fromisoformat(stamp))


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
    day = _business_day(task["submittedAt"])
    assert task["title"] == f"{day:%Y%m%d}_DREAM PAIRS_A1001_TikTok_{task['number']}_US"
    assert {request.url.params["code"] for request in images.requests} == {"A1001", "B2002"}
    # 建单即提交：每个款号的颜色只查一次
    assert sorted(_color_lookups(images)) == ["A1001", "B2002"]


async def test_products_with_their_own_images_skip_the_catalog_image_lookup(
    people: People, images: FakeCatalog
) -> None:
    task = await submitted(
        people.creator, products=_products("A1001", "B2002", images={"A1001": [MINE]})
    )
    assert [product["coverUrl"] for product in task["products"]] == [MINE, stored(SANDAL)]
    assert task["products"][0]["brand"] == {"id": 2, "name": "DREAM PAIRS"}
    covers = [
        request.url.params["code"]
        for request in images.requests
        if request.url.params.get("original") == "true"
    ]
    assert covers == ["B2002"]


async def test_one_style_can_be_ordered_in_several_colors_each_with_its_own_cover(
    people: People, images: FakeCatalog
) -> None:
    task = await submitted(
        people.creator,
        products=[
            {"styleNo": "C3003", "color": color} for color in ("dark brown", "BLACK", "不限颜色")
        ],
    )
    assert [(product["color"], product["coverUrl"]) for product in task["products"]] == [
        ("dark brown", stored(BOOT_SIDE)),
        ("BLACK", stored(LOAFER)),
        ("不限颜色", stored(LOAFER)),
    ]
    assert [request.url.params["code"] for request in images.requests] == ["C3003", "C3003"]

    repeated = await create(
        people.creator,
        products=[{"styleNo": "C3003", "color": "BLACK"}, {"styleNo": "c3003", "color": " black"}],
    )
    assert repeated.status_code == 422
    assert "款号和颜色都相同的商品不能重复" in repeated.json()["detail"]


async def test_a_style_without_facts_leaves_fields_empty_and_title_skips_brand(
    people: People,
) -> None:
    task = await submitted(people.creator, products=_products("D4004"), platform=None)
    assert {key: task["products"][0][key] for key in ("brand", "ct", "coverUrl")} == {
        "brand": None,
        "ct": None,
        "coverUrl": None,
    }
    day = _business_day(task["submittedAt"])
    assert task["title"] == f"{day:%Y%m%d}_D4004_{task['number']}_US"


async def test_a_style_not_in_the_catalog_is_refused_before_its_colors(
    people: People, images: FakeCatalog
) -> None:
    # 编造的款号配具体颜色：报款号不在商品库里，不报颜色查不到，也不去查颜色；多款一次列全
    task_id = uuid.uuid4()
    refused = await create(
        people.creator,
        task_id=task_id,
        submit=True,
        products=[
            {"styleNo": "X1001X", "color": "BLACK"},
            {"styleNo": "A1001", "color": "BLACK"},
            {"styleNo": "Y2002Y", "color": "不限颜色"},
        ],
    )
    assert (refused.status_code, refused.json()["detail"]) == (
        422,
        "商品库里没有款号 X1001X、Y2002Y，请核对款号",
    )
    assert _color_lookups(images) == []
    # 建单即提交被拒时不留下草稿
    assert (await people.creator.get(f"{URL}/{task_id}")).status_code == 404

    # 「不限颜色」同样要查款号；存草稿不查，提交时拒绝，仍是草稿
    draft = await drafted(people.creator, products=[{"styleNo": "x1001x", "color": "不限颜色"}])
    again = await people.creator.post(f"{URL}/{draft['id']}/submit")
    assert (again.status_code, again.json()["detail"]) == (
        422,
        "商品库里没有款号 X1001X，请核对款号",
    )
    kept = (await people.creator.get(f"{URL}/{draft['id']}")).json()["task"]
    assert (kept["status"], kept["title"]) == ("draft", None)


@pytest.mark.parametrize("down", ["style", "images"])
async def test_unreadable_catalog_fails_the_submit_until_it_recovers(
    people: People, styles: FakeCatalogStyle, images: FakeCatalog, down: str
) -> None:
    # 不限颜色、没有产品图：不查颜色，商品图接口只在取封面时调用
    products = [{"styleNo": "A1001", "color": "不限颜色"}]
    draft = await drafted(people.creator, products=products)
    source = styles if down == "style" else images
    source.failure = "status"

    refused = await people.creator.post(f"{URL}/{draft['id']}/submit")
    assert (refused.status_code, refused.json()["detail"]) == (422, "商品资料读取失败，请稍后重试")
    kept = (await people.creator.get(f"{URL}/{draft['id']}")).json()["task"]
    assert (kept["status"], kept["title"]) == ("draft", None)

    task_id = uuid.uuid4()
    direct = await create(people.creator, task_id=task_id, submit=True, products=products)
    assert (direct.status_code, direct.json()["detail"]) == (422, "商品资料读取失败，请稍后重试")
    assert (await people.creator.get(f"{URL}/{task_id}")).status_code == 404

    source.failure = None
    task = await act(people.creator, draft["id"], "submit")
    product = task["products"][0]
    assert (task["status"], product["brand"]["name"], product["coverUrl"]) == (
        "submitted",
        "DREAM PAIRS",
        stored(BOOT),
    )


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
    yield build_backed_app(make_runtime_config(), engine=engine, task_style_colors=None)


async def test_unconfigured_sources_still_submit(unconfigured: FastAPI, pg_url: str) -> None:
    # 没配置商品图查询：不校验颜色，商品库里没有的颜色也能提交
    async with people_of(unconfigured, pg_url) as people:
        task = await submitted(people.creator, products=[{"styleNo": "A1001", "color": "PINK"}])
    product = task["products"][0]
    assert (task["status"], product["color"], product["brand"], product["ct"]) == (
        "submitted",
        "PINK",
        None,
        None,
    )
    assert product["coverUrl"] is None


async def test_colors_match_the_catalog_ignoring_case_and_keep_the_written_form(
    people: People,
) -> None:
    task = await submitted(
        people.creator,
        products=[
            {"styleNo": "A1001", "color": "black"},
            {"styleNo": "C3003", "color": "Dark Brown"},
            {"styleNo": "B2002", "color": "不限颜色"},
        ],
    )
    assert [product["color"] for product in task["products"]] == [
        "black",
        "Dark Brown",
        "不限颜色",
    ]


async def test_a_color_not_in_the_catalog_is_refused_with_the_style_colors(
    people: People, images: FakeCatalog
) -> None:
    task_id = uuid.uuid4()
    refused = await create(
        people.creator,
        task_id=task_id,
        submit=True,
        products=[{"styleNo": "A1001", "color": "BLACK"}, {"styleNo": "C3003", "color": "Red"}],
    )
    assert (refused.status_code, refused.json()["detail"]) == (
        422,
        "第 2 款商品 C3003 没有颜色「Red」，可选颜色：BLACK、DARK BROWN",
    )
    # 建单即提交被拒时不留下草稿
    assert (await people.creator.get(f"{URL}/{task_id}")).status_code == 404

    draft = await drafted(people.creator, products=[{"styleNo": "c3003", "color": "Red"}])
    again = await people.creator.post(f"{URL}/{draft['id']}/submit")
    assert (again.status_code, again.json()["detail"]) == (
        422,
        "第 1 款商品 C3003 没有颜色「Red」，可选颜色：BLACK、DARK BROWN",
    )
    kept = (await people.creator.get(f"{URL}/{draft['id']}")).json()["task"]
    assert kept["status"] == "draft"


async def test_a_style_without_catalog_colors_only_takes_any_color(people: People) -> None:
    refused = await create(
        people.creator, submit=True, products=[{"styleNo": "D4004", "color": "BLACK"}]
    )
    assert (refused.status_code, refused.json()["detail"]) == (
        422,
        "第 1 款商品 D4004 在商品库里没有可选颜色，确认不限颜色后再填「不限颜色」",
    )
    task = await submitted(people.creator, products=[{"styleNo": "D4004", "color": "不限颜色"}])
    assert task["status"] == "submitted"


async def test_unreadable_colors_fail_the_submit_without_a_draft(
    people: People, images: FakeCatalog
) -> None:
    draft = await drafted(people.creator, products=_products("A1001"))
    images.failure = "status"
    task_id = uuid.uuid4()
    direct = await create(people.creator, task_id=task_id, submit=True, products=_products("A1001"))
    assert (direct.status_code, direct.json()["detail"]) == (422, "商品颜色读取失败，请稍后重试")
    assert (await people.creator.get(f"{URL}/{task_id}")).status_code == 404

    refused = await people.creator.post(f"{URL}/{draft['id']}/submit")
    assert (refused.status_code, refused.json()["detail"]) == (422, "商品颜色读取失败，请稍后重试")
    kept = (await people.creator.get(f"{URL}/{draft['id']}")).json()["task"]
    assert kept["status"] == "draft"


async def test_any_color_everywhere_skips_the_color_lookup(
    people: People, images: FakeCatalog
) -> None:
    products = [
        {"styleNo": "A1001", "color": "不限颜色", "imageUrls": [MINE]},
        {"styleNo": "D4004", "color": "不限颜色"},
    ]
    task = await submitted(people.creator, products=products)
    assert task["status"] == "submitted"
    assert _color_lookups(images) == []


async def test_saving_a_draft_does_not_check_colors(people: People, images: FakeCatalog) -> None:
    draft = await drafted(people.creator, products=[{"styleNo": "A1001", "color": "PINK"}])
    assert draft["products"][0]["color"] == "PINK"
    assert _color_lookups(images) == []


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
            "businessLine": "mkt",
            "description": "换了图",
            "deadline": draft["deadline"],
            "expectedUpdatedAt": draft["updatedAt"],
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


async def test_image_replacement_refusals(people: People, store: _Store) -> None:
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

    await deliver_video(people.producer, store, task["id"])
    assert (await people.producer.put(path, json=body)).status_code == 409
    await act(people.producer, task["id"], "withdraw-delivery")
    assert (await people.producer.put(path, json=body)).status_code == 200

    others_draft = await drafted(people.stranger)
    assert (
        await people.producer.put(f"{URL}/{others_draft['id']}/products/0/images", json=body)
    ).status_code == 404
    assert (
        await people.producer.put(f"{URL}/{uuid.uuid4()}/products/0/images", json=body)
    ).status_code == 404
