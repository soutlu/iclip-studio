from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncGenerator, Callable
from dataclasses import dataclass, field
from typing import NoReturn

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncEngine
from structlog.testing import capture_logs

from iclip.common.colors import ANY_COLOR
from iclip.domains.identity.models import Principal
from iclip.domains.products.catalog_images import CatalogImageClient
from iclip.domains.products.catalog_style import CatalogStyleClient, StyleBrand, StyleCt
from iclip.domains.products.models import StyleSnapshot
from iclip.domains.products.service import (
    CATALOG_IMAGE_NAMESPACE,
    SNAPSHOT_DEADLINE_SECONDS,
    CatalogImageService,
    SnapshotGap,
    StyleSnapshotService,
)
from iclip.domains.uploads.infra_sql import SqlUploadRepository
from iclip.domains.uploads.models import Inheritance
from iclip.domains.uploads.service import UploadService
from tests.helpers.catalog import (
    CATALOG_IMAGES_URL,
    CATALOG_STYLE_URL,
    FakeCatalog,
    FakeCatalogStyle,
    RecordingFetch,
    original_url,
    style_found,
)
from tests.helpers.fork_lineage import make_user
from tests.helpers.uploads import FakeBucket

BUCKET_BASE = "https://cdn.example.test"
BOOT = "/catalog-images/ERP/2304/boot-front.webp"
HEEL = "/catalog-images/ERP/2304/boot-heel.webp"
SANDAL = "/catalog-images/ERP/3301/sandal.webp"

EXAMPLE_BRAND = StyleBrand(id=2, name="Example Brand")
OTHER_BRAND = StyleBrand(id=7, name="Other Brand")
EXAMPLE_CT = StyleCt(code="EXC", name="Example Comfort")


def stored(path: str) -> str:
    return f"{BUCKET_BASE}/iclip/agent/uploads/{uuid.uuid5(CATALOG_IMAGE_NAMESPACE, path)}.png"


async def _no_conversation(_principal: Principal, _conversation_id: uuid.UUID, /) -> NoReturn:
    raise AssertionError("封面转存不挂对话")


class _NoLineage:
    async def ancestry(self, conversation_id: uuid.UUID) -> Inheritance:
        raise AssertionError("封面转存不列上传")

    async def readable(self, principal: Principal, conversation_id: uuid.UUID) -> bool:
        raise AssertionError("封面转存不列上传")


@dataclass
class World:
    catalog: FakeCatalogStyle
    images: FakeCatalog
    fetch: RecordingFetch
    principal: Principal
    styles: CatalogStyleClient
    covers: CatalogImageService
    styles_on: bool = True
    covers_on: bool = True
    hanging: set[tuple[str, str]] = field(default_factory=set[tuple[str, str]])
    """``("style" | "images", 款号)``：让对应上游对该款号一直不答复，模拟超时。"""

    def snapshots(
        self, *, deadline_seconds: float = SNAPSHOT_DEADLINE_SECONDS
    ) -> StyleSnapshotService:
        return StyleSnapshotService(
            self.styles if self.styles_on else None,
            self.covers if self.covers_on else None,
            deadline_seconds=deadline_seconds,
        )


@pytest.fixture
async def world(engine: AsyncEngine) -> AsyncGenerator[World]:
    catalog = FakeCatalogStyle(
        styles={
            "A1001": style_found(
                "A1001",
                {"id": 2, "brandName": "Example Brand"},
                {"code": "EXC", "name": "Example Comfort"},
            ),
            "B2002": style_found("B2002", {"id": 7, "brandName": "Other Brand"}, None),
            "C3003": style_found("C3003", None, None),
        }
    )
    images = FakeCatalog(
        styles={"A1001": [(BOOT, "BLACK"), (HEEL, "BLACK")], "C3003": [(SANDAL, "RED")]}
    )
    hanging: set[tuple[str, str]] = set()

    async def style_answer(request: httpx.Request) -> httpx.Response:
        if ("style", request.url.params["style"]) in hanging:
            await asyncio.Event().wait()
        return catalog(request)

    async def images_answer(request: httpx.Request) -> httpx.Response:
        if ("images", request.url.params["code"]) in hanging:
            await asyncio.Event().wait()
        return images(request)

    fetch = RecordingFetch()
    style_client = CatalogStyleClient(
        CATALOG_STYLE_URL, transport=httpx.MockTransport(style_answer)
    )
    image_client = CatalogImageClient(
        CATALOG_IMAGES_URL, transport=httpx.MockTransport(images_answer)
    )
    uploads = UploadService(
        FakeBucket(base=BUCKET_BASE),
        SqlUploadRepository(engine),
        fetch=fetch,
        conversation_writable=_no_conversation,
        lineage=_NoLineage(),
    )
    principal = Principal(
        kind="user",
        user_id=await make_user(engine),
        permissions=frozenset({"tasks:write"}),
        audit_label="tester",
        username="tester",
    )
    try:
        yield World(
            catalog=catalog,
            images=images,
            fetch=fetch,
            principal=principal,
            styles=style_client,
            covers=CatalogImageService(image_client, uploads.import_image),
            hanging=hanging,
        )
    finally:
        await style_client.aclose()
        await image_client.aclose()


async def test_snapshot_keeps_brand_ct_and_a_cover_stored_once(world: World) -> None:
    snapshots = world.snapshots()
    first = await snapshots.snapshot(
        world.principal, ["A1001", "B2002"], cover_for=[("A1001", "BLACK"), ("B2002", "RED")]
    )
    assert first == {
        "A1001": StyleSnapshot(brand=EXAMPLE_BRAND, ct=EXAMPLE_CT, covers={"BLACK": stored(BOOT)}),
        # 该款没有商品图
        "B2002": StyleSnapshot(brand=OTHER_BRAND, ct=None, covers={}),
    }
    # 取首图只查一次原图，用查到的原图地址下载
    assert sorted(
        (request.url.params["code"], request.url.params["original"])
        for request in world.images.requests
    ) == [("A1001", "true"), ("B2002", "true")]
    assert world.fetch.calls == [original_url(BOOT)]

    again = await snapshots.snapshot(world.principal, ["A1001"], cover_for=[("A1001", "BLACK")])
    assert again == {"A1001": first["A1001"]}
    assert world.fetch.calls == [original_url(BOOT)]


async def test_only_style_nos_asked_for_a_cover_query_catalog_images(world: World) -> None:
    found = await world.snapshots().snapshot(
        world.principal, ["A1001", "C3003"], cover_for=[("C3003", "RED")]
    )
    assert found == {
        "A1001": StyleSnapshot(brand=EXAMPLE_BRAND, ct=EXAMPLE_CT, covers={}),
        "C3003": StyleSnapshot(brand=None, ct=None, covers={"RED": stored(SANDAL)}),
    }
    assert [request.url.params["code"] for request in world.images.requests] == ["C3003"]

    world.images.requests.clear()
    without = await world.snapshots().snapshot(world.principal, ["A1001"], cover_for=())
    assert without == {"A1001": StyleSnapshot(brand=EXAMPLE_BRAND, ct=EXAMPLE_CT, covers={})}
    assert world.images.requests == [] and world.fetch.calls == [original_url(SANDAL)]


async def test_a_color_without_its_own_picture_gets_no_cover(world: World) -> None:
    found = await world.snapshots().snapshot(
        world.principal, ["A1001"], cover_for=[("A1001", "Wine Red"), ("A1001", ANY_COLOR)]
    )
    covers = {ANY_COLOR: stored(BOOT)}
    assert found == {"A1001": StyleSnapshot(brand=EXAMPLE_BRAND, ct=EXAMPLE_CT, covers=covers)}
    assert world.fetch.calls == [original_url(BOOT)]


async def test_repeated_style_nos_are_queried_once(world: World) -> None:
    snapshots = world.snapshots()
    assert await snapshots.snapshot(world.principal, [], cover_for=()) == {}
    world.images.styles["A1001"].append((SANDAL, "RED"))
    found = await snapshots.snapshot(
        world.principal, ["A1001", "A1001"], cover_for=[("A1001", "black"), ("A1001", "RED")]
    )
    covers = {"black": stored(BOOT), "RED": stored(SANDAL)}
    assert found == {"A1001": StyleSnapshot(brand=EXAMPLE_BRAND, ct=EXAMPLE_CT, covers=covers)}
    assert (len(world.catalog.requests), len(world.images.requests)) == (1, 1)


def _as_is(world: World) -> None:
    del world


def _style_fails(world: World) -> None:
    world.catalog.failure = "status"


def _route_404(world: World) -> None:
    world.catalog.failure = "route-404"


def _images_fail(world: World) -> None:
    world.images.failure = "status"


def _not_a_picture(world: World) -> None:
    world.fetch.body = b"not a picture"


def _styles_off(world: World) -> None:
    world.styles_on = False


def _covers_off(world: World) -> None:
    world.covers_on = False


BRAND_ONLY = StyleSnapshot(brand=EXAMPLE_BRAND, ct=EXAMPLE_CT, covers={})


@pytest.mark.parametrize(
    ("style_no", "breaks", "expected", "warning"),
    [
        pytest.param(
            "C3003",
            _as_is,
            StyleSnapshot(brand=None, ct=None, covers={ANY_COLOR: stored(SANDAL)}),
            None,
            id="style-without-brand-and-ct",
        ),
        pytest.param("Z9999", _as_is, "missing", None, id="style-not-found"),
        # 商品库里没有这个款号就是 missing，封面那一项读不到也一样
        pytest.param("Z9999", _images_fail, "missing", None, id="style-not-found-images-fail"),
        pytest.param(
            "A1001",
            _style_fails,
            "unreadable",
            "款号资料读取失败，这款记为读不到",
            id="style-upstream-error",
        ),
        pytest.param(
            "A1001",
            _route_404,
            "unreadable",
            "款号资料接口答 404，但正文不是没有这个款号",
            id="style-404-without-the-code",
        ),
        pytest.param(
            "A1001",
            _images_fail,
            BRAND_ONLY,
            "商品图读取失败，快照不含封面",
            id="images-upstream-error",
        ),
        pytest.param(
            "A1001",
            _not_a_picture,
            BRAND_ONLY,
            "封面转存失败，快照不含封面",
            id="store-fails",
        ),
        pytest.param(
            "A1001",
            _styles_off,
            StyleSnapshot(brand=None, ct=None, covers={ANY_COLOR: stored(BOOT)}),
            "未配置款号资料查询，快照不含品牌与 CT",
            id="styles-unconfigured",
        ),
        pytest.param(
            "A1001",
            _covers_off,
            BRAND_ONLY,
            "未配置商品图查询，快照不含封面",
            id="covers-unconfigured",
        ),
    ],
)
async def test_only_unreadable_style_facts_mark_the_style_and_the_rest_leave_fields_empty(
    world: World,
    style_no: str,
    breaks: Callable[[World], None],
    expected: StyleSnapshot | SnapshotGap,
    warning: str | None,
) -> None:
    breaks(world)
    with capture_logs() as logs:
        found = await world.snapshots().snapshot(
            world.principal, [style_no], cover_for=[(style_no, ANY_COLOR)]
        )
    assert found == {style_no: expected}
    warnings = [line["event"] for line in logs if line["log_level"] == "warning"]
    assert warning is None or warning in warnings
    assert "example.test" not in repr(logs)


async def test_style_facts_unfinished_at_the_deadline_are_unreadable(world: World) -> None:
    # 一直不答复的：B2002 的商品图，只是没有封面；C3003 的款号资料，整款读不到；Z9999 的商品图，商品库里
    # 没有这款，仍是 missing
    world.images.styles["B2002"] = [(HEEL, "WHITE")]
    world.hanging.update({("images", "B2002"), ("style", "C3003"), ("images", "Z9999")})

    with capture_logs() as logs:
        async with asyncio.timeout(5):
            found = await world.snapshots(deadline_seconds=1.0).snapshot(
                world.principal,
                ["A1001", "B2002", "C3003", "Z9999"],
                cover_for=[(one, ANY_COLOR) for one in ("A1001", "B2002", "C3003", "Z9999")],
            )
    assert found == {
        "A1001": StyleSnapshot(
            brand=EXAMPLE_BRAND, ct=EXAMPLE_CT, covers={ANY_COLOR: stored(BOOT)}
        ),
        "B2002": StyleSnapshot(brand=OTHER_BRAND, ct=None, covers={}),
        "C3003": "unreadable",
        "Z9999": "missing",
    }
    assert "款号快照超时，未完成的查询记为读不到" in [line["event"] for line in logs]
