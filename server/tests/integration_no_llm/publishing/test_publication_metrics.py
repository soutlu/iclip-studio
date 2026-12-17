from __future__ import annotations

import asyncio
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
from structlog.testing import capture_logs

from iclip.config import BufferSection
from iclip.domains.publishing.infra_sql import SqlPublicationRepository
from iclip.domains.publishing.models import METRICS_TIMEZONE, Publication, PublicationStatus
from iclip.domains.publishing.queue import PublishingQueue
from tests.helpers.app import make_client, make_runtime_config
from tests.helpers.auth import login_as_editor
from tests.helpers.buffer import (
    BUFFER_API_KEY,
    BUFFER_ORGANIZATION_ID,
    FakeBuffer,
    buffer_post,
)
from tests.helpers.pg import connected, truncate_clean
from tests.helpers.runtime_backed import build_backed_app

PUBLICATIONS = "/publications"

# Buffer 答复里观察到的一条 TikTok 帖子：触达为 0 而播放大于 0；另加一个不认识的指标
OBSERVED = {
    "reactions": 2,
    "comments": 1,
    "engagementRate": 4.84,
    "views": 62,
    "shares": 0,
    "reach": 0,
    "totalTimeWatched": 8.93,
    "averageTimeWatched": 7.25,
    "saves": 3,
}


@pytest.fixture
def buffer() -> FakeBuffer:
    return FakeBuffer()


@pytest.fixture
def buffer_app(
    base_env: None, engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, buffer: FakeBuffer
) -> FastAPI:
    monkeypatch.setenv("BUFFER_API_KEY", BUFFER_API_KEY)
    return build_backed_app(
        make_runtime_config().model_copy(
            update={"buffer": BufferSection(organization_id=BUFFER_ORGANIZATION_ID)}
        ),
        engine=engine,
        buffer_transport=httpx.MockTransport(buffer),
        queue_connector=InMemoryConnector(),
    )


@pytest.fixture
def queue(buffer_app: FastAPI) -> PublishingQueue:
    found = buffer_app.state.publishing.queue
    assert found is not None
    return found


@pytest.fixture
async def reader(buffer_app: FastAPI, pg_url: str) -> AsyncGenerator[httpx.AsyncClient]:
    async with make_client(buffer_app) as client:
        await login_as_editor(client, pg_url, username="rita")
        yield client


@pytest.fixture
def now() -> datetime:
    # Buffer 的时刻到毫秒，去掉微秒好让读回的时刻与写进去的一致
    return datetime.now(UTC).replace(microsecond=0)


async def plant(
    engine: AsyncEngine,
    *,
    post_id: str | None,
    published_at: datetime,
    status: PublicationStatus = "published",
) -> str:
    """直接写一条发布记录，交回它的交付版本 id。取数只看发布记录，不需要真的需求单。"""

    moment = datetime.now(UTC)
    delivery_id = uuid.uuid4()
    written = await SqlPublicationRepository(engine).insert(
        Publication(
            id=uuid.uuid4(),
            delivery_id=delivery_id,
            task_id=uuid.uuid4(),
            platform="tiktok",
            account="fake_account",
            caption="",
            ai_generated=True,
            status=status,
            channel_id=None,
            provider_post_id=post_id,
            external_url=None,
            published_at=published_at,
            scheduled_at=None,
            post_requested_at=None,
            error=None,
            created_by=uuid.uuid4(),
            created_at=moment,
            updated_at=moment,
        )
    )
    assert written
    return str(delivery_id)


async def read(client: httpx.AsyncClient, delivery_id: str) -> dict[str, Any]:
    response = await client.get(PUBLICATIONS, params={"deliveryId": [delivery_id]})
    assert response.status_code == 200, response.text
    (item,) = response.json()["items"]
    return item


async def _workers(pg_url: str) -> int:
    async with connected(pg_url) as conn:
        return int(
            (await conn.execute(text("SELECT count(*) FROM procrastinate_workers"))).scalar_one()
        )


async def test_with_only_buffer_configured_the_metrics_worker_runs_in_the_app_lifespan(
    base_env: None, engine: AsyncEngine, migrated_pg: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("BUFFER_API_KEY", BUFFER_API_KEY)
    async with connected(migrated_pg) as conn:
        await truncate_clean(conn, ("procrastinate_jobs", "procrastinate_workers"), cascade=True)
    app = build_backed_app(
        make_runtime_config().model_copy(
            update={"buffer": BufferSection(organization_id=BUFFER_ORGANIZATION_ID)}
        ),
        engine=engine,
        buffer_transport=httpx.MockTransport(FakeBuffer()),
    )

    async with app.router.lifespan_context(app):
        for _ in range(100):
            if await _workers(migrated_pg) == 1:
                break
            await asyncio.sleep(0.05)
        assert await _workers(migrated_pg) == 1, "lifespan 里起着取数 worker"
    assert await _workers(migrated_pg) == 0


async def test_new_buffer_data_becomes_a_snapshot_taken_at_its_refresh_time(
    engine: AsyncEngine,
    buffer: FakeBuffer,
    queue: PublishingQueue,
    reader: httpx.AsyncClient,
    now: datetime,
) -> None:
    sent, updated = now - timedelta(days=2), now - timedelta(days=1)
    delivery = await plant(engine, post_id="post-fake-1", published_at=sent)
    buffer.posts["post-fake-1"] = buffer_post(sent, updated, OBSERVED)

    assert await queue.refresh_metrics() == 1

    (request,) = buffer.requests
    assert request.headers["Authorization"] == f"Bearer {BUFFER_API_KEY}"
    item = await read(reader, delivery)
    assert datetime.fromisoformat(item["metrics"]["capturedAt"]) == updated
    values = item["metrics"]["values"]
    assert values == {
        "reactions": 2,
        "comments": 1,
        "engagementRate": 4.84,
        "views": 62,
        "shares": 0,
        "totalTimeWatched": 8.93,
        "averageTimeWatched": 7.25,
    }
    assert all(type(values[key]) is int for key in ("reactions", "comments", "views", "shares"))
    assert [day["day"] for day in item["daily"]] == [
        updated.astimezone(METRICS_TIMEZONE).date().isoformat()
    ]


async def test_the_same_refresh_time_is_not_stored_again_and_a_later_one_is(
    engine: AsyncEngine,
    buffer: FakeBuffer,
    queue: PublishingQueue,
    reader: httpx.AsyncClient,
    now: datetime,
) -> None:
    sent, updated = now - timedelta(days=2), now - timedelta(days=1)
    delivery = await plant(engine, post_id="post-fake-1", published_at=sent)
    buffer.posts["post-fake-1"] = buffer_post(sent, updated, {"views": 62})
    assert await queue.refresh_metrics() == 1

    # 刷新时刻没变，数值变了也不覆盖
    buffer.posts["post-fake-1"] = buffer_post(sent, updated, {"views": 80})
    assert await queue.refresh_metrics() == 0
    item = await read(reader, delivery)
    assert (item["metrics"]["values"], len(item["daily"])) == ({"views": 62}, 1)
    assert datetime.fromisoformat(item["metrics"]["capturedAt"]) == updated

    later = updated + timedelta(hours=1)
    buffer.posts["post-fake-1"] = buffer_post(sent, later, {"views": 90})
    assert await queue.refresh_metrics() == 1
    item = await read(reader, delivery)
    assert item["metrics"]["values"] == {"views": 90}
    assert datetime.fromisoformat(item["metrics"]["capturedAt"]) == later


async def test_a_post_buffer_has_not_refreshed_yet_is_not_stored(
    engine: AsyncEngine,
    buffer: FakeBuffer,
    queue: PublishingQueue,
    reader: httpx.AsyncClient,
    now: datetime,
) -> None:
    sent = now - timedelta(hours=3)
    stale = await plant(engine, post_id="post-stale", published_at=sent)
    blank = await plant(engine, post_id="post-blank", published_at=sent)
    buffer.posts["post-stale"] = buffer_post(sent, sent, {"views": 0, "reactions": 0})
    buffer.posts["post-blank"] = buffer_post(sent, None, {"views": 0})

    assert await queue.refresh_metrics() == 0

    assert sorted(buffer.asked) == ["post-blank", "post-stale"]
    for delivery in (stale, blank):
        item = await read(reader, delivery)
        assert (item["metrics"], item["daily"]) == (None, [])


async def test_zero_reach_beside_views_is_left_out_but_a_real_reach_is_kept(
    engine: AsyncEngine,
    buffer: FakeBuffer,
    queue: PublishingQueue,
    reader: httpx.AsyncClient,
    now: datetime,
) -> None:
    sent, updated = now - timedelta(days=2), now - timedelta(days=1)
    no_reach = await plant(engine, post_id="post-zero-reach", published_at=sent)
    real_reach = await plant(engine, post_id="post-real-reach", published_at=sent)
    buffer.posts["post-zero-reach"] = buffer_post(sent, updated, {"views": 62, "reach": 0})
    buffer.posts["post-real-reach"] = buffer_post(sent, updated, {"views": 62, "reach": 40})

    assert await queue.refresh_metrics() == 2

    assert (await read(reader, no_reach))["metrics"]["values"] == {"views": 62}
    assert (await read(reader, real_reach))["metrics"]["values"] == {"views": 62, "reach": 40}


async def test_only_recent_published_posts_with_an_id_are_asked_for(
    engine: AsyncEngine, buffer: FakeBuffer, queue: PublishingQueue, now: datetime
) -> None:
    recent = now - timedelta(days=29)
    await plant(engine, post_id="post-recent", published_at=recent)
    await plant(engine, post_id="post-old", published_at=now - timedelta(days=31))
    await plant(engine, post_id="post-failed", published_at=recent, status="failed")
    await plant(engine, post_id="post-publishing", published_at=recent, status="publishing")
    await plant(engine, post_id=None, published_at=recent)
    buffer.posts["post-recent"] = buffer_post(recent, now - timedelta(days=1), {"views": 5})

    assert await queue.refresh_metrics() == 1

    assert buffer.asked == ["post-recent"]


async def test_one_failing_post_is_logged_and_the_others_are_still_stored(
    engine: AsyncEngine,
    buffer: FakeBuffer,
    queue: PublishingQueue,
    reader: httpx.AsyncClient,
    now: datetime,
) -> None:
    sent, updated = now - timedelta(days=2), now - timedelta(days=1)
    broken = {
        post_id: await plant(engine, post_id=post_id, published_at=sent)
        for post_id in ("post-timeout", "post-graphql", "post-half-view", "post-deleted")
    }
    fine = await plant(engine, post_id="post-fine", published_at=sent)
    buffer.failures.update({"post-timeout": "timeout", "post-graphql": "graphql"})
    buffer.posts["post-half-view"] = buffer_post(sent, updated, {"views": 62.5})
    buffer.posts["post-fine"] = buffer_post(sent, updated, {"views": 62})

    with capture_logs() as logs:
        assert await queue.refresh_metrics() == 1

    assert sorted(buffer.asked) == sorted([*broken, "post-fine"])
    assert (await read(reader, fine))["metrics"]["values"] == {"views": 62}
    for delivery in broken.values():
        item = await read(reader, delivery)
        assert (item["status"], item["metrics"]) == ("published", None)
    warnings = [log for log in logs if log["log_level"] == "warning"]
    assert sorted((log["event"], log.get("error")) for log in warnings) == [
        ("帖子数据不合要求，未记快照", "指标 views 须为整数"),
        ("读取帖子数据失败", "GraphQLError"),
        ("读取帖子数据失败", "NOT_FOUND"),
        ("读取帖子数据失败", "ReadTimeout"),
    ]
    assert BUFFER_API_KEY not in repr(logs) and "not found" not in repr(logs)
