from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from procrastinate.testing import InMemoryConnector
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.platform.media.codec import SOFTWARE
from tests.helpers.app import OBJECT_STORE_KEYS, make_client
from tests.helpers.auth import set_roles_in_db
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.hit_cases import (
    hit_case_rows,
    plant_conversation,
    plant_hit_case,
    plant_job,
    plant_material,
)
from tests.helpers.references import FakeModelCalls, config_with_studio, model_pipeline
from tests.helpers.references import plant_user as plant_named_user
from tests.helpers.runtime_backed import build_backed_app
from tests.helpers.tagging import tag_id

PASSWORD = "password-123"
HIT_CASES = "/library/hit-cases"


@pytest.fixture
def connector() -> InMemoryConnector:
    return InMemoryConnector()


@pytest.fixture
def studio_app(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    connector: InMemoryConnector,
) -> FastAPI:
    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    breakdowns, tagger = model_pipeline(FakeModelCalls())
    return build_backed_app(
        config_with_studio(),
        engine=engine,
        object_store=MemoryObjectStore(),
        queue_connector=connector,
        reference_breakdowns=breakdowns,
        library_tagger=tagger,
        media_codec=SOFTWARE,
    )


@pytest.fixture
async def http(studio_app: FastAPI) -> AsyncGenerator[httpx.AsyncClient]:
    async with make_client(studio_app) as client:
        yield client


async def login_as(client: httpx.AsyncClient, pg_url: str, username: str, role: str) -> None:
    email = f"{username}@example.com"
    created = await client.post(
        "/auth/register", json={"email": email, "password": PASSWORD, "username": username}
    )
    if created.status_code == 201:
        await set_roles_in_db(pg_url, email, [role])
    logged_in = await client.post("/auth/login", data={"username": username, "password": PASSWORD})
    assert logged_in.status_code == 204, logged_in.text


def tagging_jobs(connector: InMemoryConnector) -> list[dict[str, Any]]:
    return [job for job in connector.jobs.values() if job["task_name"] == "tagging.run_tagging"]


async def set_tag_status(engine: AsyncEngine, job_id: uuid.UUID, status: str) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE iclip.library_entries SET tag_status = :status"
                " WHERE kind = 'hit_case' AND job_id = :id"
            ),
            {"status": status, "id": job_id},
        )


async def hit_case_count(client: httpx.AsyncClient, *path: str) -> int:
    node: dict[str, Any] = {"children": (await client.get("/library-tags")).json()["dimensions"]}
    for name in path:
        (node,) = [one for one in node["children"] if one["name"] == name]
    return int(node["counts"]["hitCases"])


async def test_hit_case_auth_eligibility_curation_tagging_permissions_and_removal(
    studio_app: FastAPI,
    http: httpx.AsyncClient,
    pg_url: str,
    engine: AsyncEngine,
    connector: InMemoryConnector,
) -> None:
    # Anonymous is 401 everywhere
    missing = uuid.uuid4()
    assert (await http.get(HIT_CASES)).status_code == 401
    assert (await http.get(f"{HIT_CASES}/authors")).status_code == 401
    assert (await http.get(f"{HIT_CASES}/{missing}")).status_code == 401
    assert (await http.put(f"{HIT_CASES}/{missing}", json={})).status_code == 401
    assert (await http.delete(f"{HIT_CASES}/{missing}")).status_code == 401

    await login_as(http, pg_url, "maya", "editor")
    nora = await plant_named_user(engine, "nora")
    conversation = await plant_conversation(engine, nora)

    # Ineligible materials return reason and 422 on PUT; missing job is 404
    for job_id, reason in (
        (await plant_job(engine, nora, conversation, kind="image"), "not_material"),
        (await plant_job(engine, nora, None), "no_conversation"),
        (await plant_job(engine, nora, conversation), "no_treatment"),
    ):
        state = await http.get(f"{HIT_CASES}/{job_id}")
        added = await http.put(f"{HIT_CASES}/{job_id}", json={"tagIds": []})
        assert state.status_code == 200 and state.json() == {
            "jobId": str(job_id),
            "eligible": False,
            "ineligibleReason": reason,
            "entry": None,
        }
        assert added.status_code == 422 and added.json()["detail"]
        assert await hit_case_rows(engine, job_id) == (0, 0)
    assert (await http.get(f"{HIT_CASES}/{missing}")).status_code == 404
    assert (await http.put(f"{HIT_CASES}/{missing}", json={})).status_code == 404

    # Deleted conversation still counts as eligible
    del_conv, del_job = await plant_material(engine, nora)
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE iclip.conversations SET deleted_at = now() WHERE id = :id"),
            {"id": del_conv},
        )
    del_state = (await http.get(f"{HIT_CASES}/{del_job}")).json()
    assert (del_state["eligible"], del_state["ineligibleReason"]) == (True, None)

    # Non-value dimension tag is 422 with nothing added
    _, job_id = await plant_material(engine, nora)
    dimension = await tag_id(engine, "平台&渠道")
    amz = await tag_id(engine, "平台&渠道", "AMZ")
    dtc = await tag_id(engine, "平台&渠道", "DTC")
    path = f"{HIT_CASES}/{job_id}"
    assert (await http.put(path, json={"tagIds": [str(dimension)]})).status_code == 422
    assert await hit_case_rows(engine, job_id) == (0, 0)
    assert tagging_jobs(connector) == []

    # Tags & retagging require an existing non-busy entry
    assert (await http.put(f"{path}/tags", json={"tagIds": []})).status_code == 404
    assert (await http.post(f"{path}/tagging")).status_code == 404

    # Adding keeps deduped manual tags, queues once, and is idempotent
    first = await http.put(path, json={"tagIds": [str(amz), str(amz)]})
    again = await http.put(path, json={"tagIds": [str(dtc)]})
    assert first.status_code == 200 and first.json()["eligible"] is True
    entry = first.json()["entry"]
    assert (entry["tagIds"], entry["tagStatus"], entry["tagError"], entry["addedBy"]) == (
        [str(amz)],
        "pending",
        None,
        "maya",
    )
    assert again.status_code == 200 and again.json() == first.json()
    assert len(tagging_jobs(connector)) == 1
    assert await hit_case_rows(engine, job_id) == (1, 1)
    assert await hit_case_count(http, "平台&渠道", "AMZ") == 1

    # Busy entry rejects tag update & retagging with 409; completed entry allows both
    assert (await http.put(f"{path}/tags", json={"tagIds": [str(dtc)]})).status_code == 409
    assert (await http.post(f"{path}/tagging")).status_code == 409
    await set_tag_status(engine, job_id, "completed")
    replaced = await http.put(f"{path}/tags", json={"tagIds": [str(dtc)]})
    assert replaced.status_code == 200 and replaced.json()["entry"]["tagIds"] == [str(dtc)]
    retagged = await http.post(f"{path}/tagging")
    assert retagged.status_code == 200 and retagged.json()["entry"]["tagStatus"] == "pending"
    assert len(tagging_jobs(connector)) == 2

    # Viewer can curate an entry but gets 403 on retagging
    _, viewer_job = await plant_material(engine, nora)
    async with make_client(studio_app) as viewer:
        await login_as(viewer, pg_url, "vera", "viewer")
        assert (await viewer.put(f"{HIT_CASES}/{viewer_job}", json={})).status_code == 200
        await set_tag_status(engine, viewer_job, "completed")
        assert (await viewer.post(f"{HIT_CASES}/{viewer_job}/tagging")).status_code == 403

    # Removing deletes entry & tags, updates counts, and is idempotent
    assert (await http.delete(f"{HIT_CASES}/{viewer_job}")).status_code == 204
    assert (await http.delete(path)).status_code == 204
    assert (await http.delete(path)).status_code == 204
    assert await hit_case_rows(engine, job_id) == (0, 0)
    assert (await http.get(path)).json()["entry"] is None
    assert (await http.get(HIT_CASES)).json()["items"] == []
    assert await hit_case_count(http, "平台&渠道", "AMZ") == 0


async def test_hit_case_listing_filters_authors_time_window_pagination_and_card_link(
    http: httpx.AsyncClient, pg_url: str, engine: AsyncEngine
) -> None:
    await login_as(http, pg_url, "maya", "editor")
    nora = await plant_named_user(engine, "nora")
    vera = await plant_named_user(engine, "vera")

    # Invalid filters are 422
    for params in (
        {"since": "invalid"},
        {"until": "invalid"},
        {"since": "2026-01-10T00:00:00"},
        {"until": "2026-01-10T00:00:00"},
        {"since": "2026-01-11T00:00:00Z", "until": "2026-01-10T00:00:00Z"},
        {"since": "2026-01-10T00:00:00Z", "until": "2026-01-10T00:00:00Z"},
        {"userName": "a" * 151},
        {"tags": str(uuid.uuid4())},
    ):
        assert (await http.get(HIT_CASES, params=params)).status_code == 422, params

    # Tag filters, card link, ordering, and pagination
    amz = await tag_id(engine, "平台&渠道", "AMZ")
    dtc = await tag_id(engine, "平台&渠道", "DTC")
    tiktok = await tag_id(engine, "平台&渠道", "TikTok")
    review = await tag_id(engine, "内容结构", "开箱测评型")
    compare = await tag_id(engine, "内容结构", "开箱测评型", "对比测评")
    slipper = await tag_id(engine, "品类", "拖鞋")

    conv_a, a = await plant_material(engine, nora)
    _, b = await plant_material(engine, nora)
    _, c = await plant_material(engine, vera)
    failed = await plant_job(engine, vera, conv_a, status="failed")
    await plant_hit_case(engine, a, tags=[amz, compare], added_minutes_ago=1)
    await plant_hit_case(engine, b, tags=[dtc, review], added_minutes_ago=2)
    await plant_hit_case(engine, c, tags=[tiktok, slipper], added_minutes_ago=3)
    await plant_hit_case(engine, failed, tags=[amz], added_minutes_ago=0)

    async def listed(*tags: uuid.UUID) -> list[str]:
        res = await http.get(HIT_CASES, params={"tags": [str(one) for one in tags]})
        assert res.status_code == 200, res.text
        return [item["jobId"] for item in res.json()["items"]]

    everything = (await http.get(HIT_CASES)).json()
    first = everything["items"][0]
    assert [item["jobId"] for item in everything["items"]] == [str(a), str(b), str(c)]
    assert everything["total"] == 3
    assert (first["cardId"], first["title"], first["face"]["jobId"], first["take"]["id"]) == (
        str(conv_a),
        "凉鞋合集",
        str(a),
        str(a),
    )
    assert (first["tagStatus"], set(first["tagIds"])) == ("completed", {str(amz), str(compare)})
    assert await listed(amz, dtc) == [str(a), str(b)]
    assert await listed(amz, review) == [str(a)]
    assert await listed(review) == [str(a), str(b)]

    detail = (await http.get(f"/library/videos/{first['cardId']}")).json()
    assert str(a) in [v["jobId"] for g in detail["groups"] for v in g["versions"]]

    page_one = (await http.get(HIT_CASES, params={"limit": 2})).json()
    page_two = (
        await http.get(HIT_CASES, params={"limit": 2, "cursor": page_one["nextCursor"]})
    ).json()
    assert [item["jobId"] for item in page_one["items"]] == [str(a), str(b)]
    assert [item["jobId"] for item in page_two["items"]] == [str(c)]
    assert (page_two["total"], page_two["nextCursor"]) == (None, None)

    # Authors follow material owner, not curator or conversation owner
    assert (await http.get(f"{HIT_CASES}/authors")).json() == {
        "items": [{"userName": "nora", "count": 2}, {"userName": "vera", "count": 1}]
    }
    by_vera = (await http.get(HIT_CASES, params={"userName": "vera"})).json()
    assert ([item["jobId"] for item in by_vera["items"]], by_vera["total"]) == ([str(c)], 1)
    assert by_vera["items"][0]["face"]["userName"] == "vera"
    by_curator = (await http.get(HIT_CASES, params={"userName": "maya"})).json()
    assert (by_curator["items"], by_curator["total"]) == ([], 0)

    # Combined author + tags + time window + cursor pagination
    async with engine.begin() as conn:
        await conn.execute(text("TRUNCATE iclip.library_entries CASCADE"))
    conversation = await plant_conversation(engine, nora)
    since = datetime(2026, 1, 10, tzinfo=UTC)
    until = since + timedelta(days=1)

    async def added(owner: uuid.UUID, tag: uuid.UUID, at: datetime) -> uuid.UUID:
        job_id = await plant_job(engine, owner, conversation)
        entry_id = await plant_hit_case(engine, job_id, tags=[tag])
        async with engine.begin() as conn:
            await conn.execute(
                text("UPDATE iclip.library_entries SET created_at = :at WHERE id = :id"),
                {"at": at, "id": entry_id},
            )
        return job_id

    before = await added(nora, amz, since - timedelta(microseconds=1))
    lower = await added(nora, amz, since)
    middle = await added(nora, amz, since + timedelta(hours=12))
    upper = await added(nora, amz, until)
    await added(nora, dtc, since + timedelta(hours=1))
    await added(vera, amz, since + timedelta(hours=2))

    params = {
        "userName": "nora",
        "tags": str(amz),
        "since": "2026-01-10T01:00:00+01:00",
        "until": until.isoformat(),
        "limit": "1",
    }
    p1 = (await http.get(HIT_CASES, params=params)).json()
    assert ([item["jobId"] for item in p1["items"]], p1["total"]) == ([str(middle)], 2)
    p2 = (await http.get(HIT_CASES, params={**params, "cursor": p1["nextCursor"]})).json()
    assert ([item["jobId"] for item in p2["items"]], p2["total"]) == ([str(lower)], None)
    p3 = (await http.get(HIT_CASES, params={**params, "cursor": p2["nextCursor"]})).json()
    assert (p3["items"], p3["nextCursor"]) == ([], None)

    since_only = (
        await http.get(
            HIT_CASES,
            params={"userName": "nora", "tags": str(amz), "since": "2026-01-10T00:00:00Z"},
        )
    ).json()
    assert [item["jobId"] for item in since_only["items"]] == [str(upper), str(middle), str(lower)]
    until_only = (
        await http.get(
            HIT_CASES,
            params={"userName": "nora", "tags": str(amz), "until": until.isoformat()},
        )
    ).json()
    assert [item["jobId"] for item in until_only["items"]] == [str(middle), str(lower), str(before)]


async def test_without_tagging_configured_adding_works_but_nothing_is_tagged(
    client: httpx.AsyncClient, pg_url: str, engine: AsyncEngine
) -> None:
    await login_as(client, pg_url, "maya", "editor")
    nora = await plant_named_user(engine, "nora")
    _, job_id = await plant_material(engine, nora)
    amz = await tag_id(engine, "平台&渠道", "AMZ")

    added = await client.put(f"{HIT_CASES}/{job_id}", json={"tagIds": [str(amz)]})
    retag = await client.post(f"{HIT_CASES}/{job_id}/tagging")

    assert added.status_code == 200, added.text
    assert (added.json()["entry"]["tagStatus"], added.json()["entry"]["tagIds"]) == (
        None,
        [str(amz)],
    )
    assert retag.status_code == 404
