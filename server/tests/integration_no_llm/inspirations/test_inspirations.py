from __future__ import annotations

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.products.catalog_pg import PgStyleDirectory
from tests.helpers.auth import register_and_login, set_roles_in_db
from tests.helpers.inspirations import seed_video, urls_of
from tests.helpers.pdm import seed_pdm_style

URL = "/inspirations/videos/search"
STYLE = "DEMO-STYLE-1"
RUNNING = 901
BOOTS = 902
EMPTY_CAT = 903
DEMO_BRAND = "B1"
RIVAL_BRAND = "B2"


async def search(client: httpx.AsyncClient, **body: object) -> httpx.Response:
    return await client.post(URL, json={"styleNos": [STYLE], **body})


async def test_style_directory_filters_and_search_fallbacks_thresholds_dedup_and_sorting(
    client: httpx.AsyncClient,
    business_engine: AsyncEngine,
    catalog_engine: AsyncEngine,
    migrated_pg: str,
) -> None:
    assert (await search(client)).status_code == 401
    await register_and_login(client)
    await set_roles_in_db(migrated_pg, "logan@example.com", ["viewer"])

    # Request bounds and closed sort enum
    assert (await search(client, sort_by="video_revenue_amt")).status_code == 422
    assert (await client.post(URL, json={"styleNos": []})).status_code == 422
    assert (
        await client.post(URL, json={"styleNos": [f"S{i}" for i in range(21)]})
    ).status_code == 422
    assert (await search(client, limit=101)).status_code == 422
    assert (await search(client, filters={"minOrders": -1})).status_code == 422

    # Unknown style is none, not an error
    unknown = await search(client)
    assert unknown.status_code == 200
    assert unknown.json() == {
        "videoUrls": [],
        "matches": [{"styleNo": STYLE, "matchLevel": "none"}],
    }

    # PgStyleDirectory filtering: empty input, inactive/deleted, missing category/brand, batch resolve
    directory = PgStyleDirectory(catalog_engine)
    assert await directory.resolve([]) == {}
    await seed_pdm_style(catalog_engine, style_no="GONE", entity_id=2, is_active=False)
    await seed_pdm_style(catalog_engine, style_no="DELETED", entity_id=3, deleted=True)
    await seed_pdm_style(catalog_engine, style_no="NO-CATEGORY", entity_id=4, category_id=None)
    await seed_pdm_style(catalog_engine, style_no="NO-BRAND", entity_id=5, brand_code=None)
    await seed_pdm_style(catalog_engine, style_no="EMPTY-BRAND", entity_id=6, brand_code="")
    await seed_pdm_style(catalog_engine, style_no="BLANK-BRAND", entity_id=7, brand_code="  ")
    assert (
        await directory.resolve(
            ["GONE", "DELETED", "NO-CATEGORY", "NO-BRAND", "EMPTY-BRAND", "BLANK-BRAND", "NOPE"]
        )
        == {}
    )

    # Seed styles covering exact, sameBrandCategory, sameCategory, and empty-category none
    await seed_pdm_style(
        catalog_engine, style_no=STYLE, entity_id=10, category_id=RUNNING, brand_code=DEMO_BRAND
    )
    await seed_pdm_style(
        catalog_engine,
        style_no="NO-OWN-DEMO",
        entity_id=11,
        category_id=RUNNING,
        brand_code=DEMO_BRAND,
    )
    await seed_pdm_style(
        catalog_engine,
        style_no="NO-OWN-DEMO-2",
        entity_id=12,
        category_id=RUNNING,
        brand_code=DEMO_BRAND,
    )
    await seed_pdm_style(
        catalog_engine,
        style_no="NO-OWN-RIVAL",
        entity_id=13,
        category_id=BOOTS,
        brand_code=RIVAL_BRAND,
    )
    await seed_pdm_style(
        catalog_engine,
        style_no="NO-CAT-VIDEOS",
        entity_id=14,
        category_id=EMPTY_CAT,
        brand_code=DEMO_BRAND,
    )
    resolved = await directory.resolve([STYLE, "NO-OWN-RIVAL", "MISSING"])
    assert set(resolved) == {STYLE, "NO-OWN-RIVAL"}
    assert (resolved["NO-OWN-RIVAL"].category_id, resolved["NO-OWN-RIVAL"].brand_code) == (
        BOOTS,
        RIVAL_BRAND,
    )

    await seed_video(
        business_engine,
        video_id="101",
        style_no=STYLE,
        category_id=RUNNING,
        brand_code=DEMO_BRAND,
        orders=20,
        views=1,
        revenue="10.5",
    )
    await seed_video(
        business_engine,
        video_id="102",
        style_no=STYLE,
        category_id=RUNNING,
        brand_code=DEMO_BRAND,
        orders=50,
        views=90,
        revenue="900.25",
    )
    await seed_video(
        business_engine,
        video_id="201",
        style_no="OTHER-DEMO",
        category_id=RUNNING,
        brand_code=DEMO_BRAND,
        orders=30,
    )
    await seed_video(
        business_engine,
        video_id="202",
        style_no="OTHER-RIVAL-RUN",
        category_id=RUNNING,
        brand_code=RIVAL_BRAND,
        orders=999,
    )
    await seed_video(
        business_engine,
        video_id="301",
        style_no="OTHER-BOOTS",
        category_id=BOOTS,
        brand_code=DEMO_BRAND,
        orders=15,
    )

    # Exact match, sameBrandCategory prefers own brand over higher-order rival, sameCategory, none
    exact = (await search(client)).json()
    assert exact["matches"] == [{"styleNo": STYLE, "matchLevel": "exact"}]
    assert exact["videoUrls"] == urls_of(["102", "101"])

    same_bc = (await client.post(URL, json={"styleNos": ["NO-OWN-DEMO"]})).json()
    assert same_bc["matches"] == [{"styleNo": "NO-OWN-DEMO", "matchLevel": "sameBrandCategory"}]
    assert same_bc["videoUrls"] == urls_of(["102", "201", "101"])

    same_cat = (await client.post(URL, json={"styleNos": ["NO-OWN-RIVAL"]})).json()
    assert same_cat["matches"] == [{"styleNo": "NO-OWN-RIVAL", "matchLevel": "sameCategory"}]
    assert same_cat["videoUrls"] == urls_of(["301"])

    for style_no in ("NO-CAT-VIDEOS", "NO-CATEGORY"):
        empty = (await client.post(URL, json={"styleNos": [style_no]})).json()
        assert empty == {"videoUrls": [], "matches": [{"styleNo": style_no, "matchLevel": "none"}]}

    # Thresholds filter results without downgrading matchLevel
    filtered = (await search(client, filters={"minOrders": 30, "minRevenue": "100"})).json()
    assert filtered["videoUrls"] == urls_of(["102"])
    for style_no, level in ((STYLE, "exact"), ("NO-OWN-DEMO", "sameBrandCategory")):
        empty_high = (
            await client.post(URL, json={"styleNos": [style_no], "filters": {"minOrders": 10000}})
        ).json()
        assert empty_high["matches"] == [{"styleNo": style_no, "matchLevel": level}]
        assert empty_high["videoUrls"] == []

    # Shared top-N deduplication across exact/fallback scopes and repeated styles
    combined = (
        await client.post(
            URL,
            json={"styleNos": [STYLE, "NO-OWN-DEMO", "NO-OWN-RIVAL", STYLE], "limit": 2},
        )
    ).json()
    assert combined["videoUrls"] == urls_of(["102", "201"])
    assert combined["matches"] == [
        {"styleNo": STYLE, "matchLevel": "exact"},
        {"styleNo": "NO-OWN-DEMO", "matchLevel": "sameBrandCategory"},
        {"styleNo": "NO-OWN-RIVAL", "matchLevel": "sameCategory"},
    ]
    shared = (await client.post(URL, json={"styleNos": ["NO-OWN-DEMO", "NO-OWN-DEMO-2"]})).json()
    assert shared["videoUrls"] == urls_of(["102", "201", "101"])
    assert shared["matches"] == [
        {"styleNo": "NO-OWN-DEMO", "matchLevel": "sameBrandCategory"},
        {"styleNo": "NO-OWN-DEMO-2", "matchLevel": "sameBrandCategory"},
    ]

    # Sort keys
    by_views = (await search(client, sort_by="views", limit=1)).json()
    assert by_views["videoUrls"] == urls_of(["102"])
    for sort_by in ("impressions", "views", "clicks", "orders", "revenue"):
        res = await search(client, sort_by=sort_by)
        assert res.status_code == 200 and set(res.json()["videoUrls"]) == set(
            urls_of(["101", "102"])
        )


async def test_without_the_product_catalog_returns_exact_but_cannot_fall_back(
    app_without_catalog: FastAPI, business_engine: AsyncEngine, migrated_pg: str
) -> None:
    await seed_video(business_engine, video_id="1201", style_no=STYLE)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app_without_catalog), base_url="http://test"
    ) as client:
        await register_and_login(client)
        await set_roles_in_db(migrated_pg, "logan@example.com", ["viewer"])
        found = await client.post(URL, json={"styleNos": [STYLE, "UNKNOWN"]})

    assert found.status_code == 200
    assert found.json() == {
        "videoUrls": urls_of(["1201"]),
        "matches": [
            {"styleNo": STYLE, "matchLevel": "exact"},
            {"styleNo": "UNKNOWN", "matchLevel": "none"},
        ],
    }
