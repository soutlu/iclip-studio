from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.common.errors import Conflict, NotFound, ValidationFailed
from iclip.domains.publishing.infra_sql import SqlPublicationRepository
from iclip.domains.publishing.models import Publication
from iclip.domains.publishing.public import PublicationService, PublicationStatus
from tests.helpers.app import make_client
from tests.helpers.auth import register_and_login, set_roles_in_db
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.task_deliveries import build_uploads_app, upload_file
from tests.helpers.tasks import URL, People, act, people_of, producing

PUBLICATIONS = "/publications"
WITHDRAW_BLOCKED = "视频正在发布、已排期或已发布，无法撤回交付"


@pytest.fixture
def bucket() -> MemoryObjectStore:
    return MemoryObjectStore()


@pytest.fixture
async def uploads_app(
    base_env: None, engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, bucket: MemoryObjectStore
) -> FastAPI:
    return build_uploads_app(engine, monkeypatch, bucket)


@pytest.fixture
async def people(uploads_app: FastAPI, pg_url: str) -> AsyncGenerator[People]:
    async with people_of(uploads_app, pg_url) as found:
        yield found


@pytest.fixture
def publishing(uploads_app: FastAPI) -> PublicationService:
    return uploads_app.state.publishing.service


async def delivered_with_video(people: People, bucket: MemoryObjectStore) -> dict[str, Any]:
    """走真实的认领、上传与交付，交回待验收、带一个视频的需求单。"""

    task = await producing(people.creator, people.producer)
    upload = await upload_file(people.producer, bucket, f"cut-{uuid.uuid4()}".encode())
    return await act(
        people.producer,
        task["id"],
        "deliver",
        video={"uploadId": upload["id"], "fileName": "cut.mp4"},
    )


async def accepted_with_video(people: People, bucket: MemoryObjectStore) -> dict[str, Any]:
    task = await delivered_with_video(people, bucket)
    return await act(people.creator, task["id"], "accept")


def latest(task: dict[str, Any]) -> str:
    return task["deliveries"][-1]["id"]


async def publish(
    service: PublicationService,
    people: People,
    delivery_id: str,
    status: PublicationStatus = "published",
    **extra: Any,
) -> uuid.UUID:
    publication = await service.record_publication(
        delivery_id=uuid.UUID(delivery_id),
        platform="tiktok",
        account="iris_1017_",
        caption="Easy on, sharp all day. #loafers",
        ai_generated=True,
        status=status,
        created_by=uuid.UUID(people.producer_id),
        **extra,
    )
    return publication.id


def at(day: int, hour: int) -> datetime:
    return datetime(2026, 12, day, hour, tzinfo=UTC)


async def listed(client: httpx.AsyncClient, **params: Any) -> list[dict[str, Any]]:
    response = await client.get(PUBLICATIONS, params=params)
    assert response.status_code == 200, response.text
    return response.json()["items"]


async def test_published_video_reads_back_with_latest_metrics_and_daily_increments(
    people: People, bucket: MemoryObjectStore, publishing: PublicationService
) -> None:
    task = await accepted_with_video(people, bucket)
    other = await accepted_with_video(people, bucket)
    first, second = latest(task), latest(other)
    published_at = at(16, 9)
    loafers = await publish(
        publishing,
        people,
        first,
        provider_post_id="post-1",
        external_url="https://social.example.test/post-1",
        published_at=published_at,
    )
    await publish(publishing, people, second, "failed", error="账号连接已断开")

    # UTC+8 12 月 17 日：只有播放、点赞、互动率与观看总时长
    await publishing.record_snapshot(
        loafers,
        {"views": 100, "reactions": 10, "engagementRate": 3.5, "totalTimeWatched": 10.1},
        at(17, 1),
    )
    # UTC 18 日 17 点已是 UTC+8 19 日：隔了一天；评论第一次出现，不算新增
    await publishing.record_snapshot(
        loafers,
        {"views": 150, "reactions": 11, "comments": 4, "totalTimeWatched": 25.0},
        at(18, 17),
    )
    # 同一天再记一次，覆盖当天那条
    latest_at = at(19, 2)
    await publishing.record_snapshot(
        loafers,
        {"views": 160, "reactions": 12, "comments": 4, "totalTimeWatched": 28.3},
        latest_at,
    )

    items = await listed(people.stranger, deliveryId=[second, first])
    assert [(item["deliveryId"], item["taskId"]) for item in items] == [
        (first, task["id"]),
        (second, other["id"]),
    ]
    published, failed = items
    assert await listed(people.stranger, taskId=task["id"]) == [published]
    assert await listed(people.stranger, taskId=other["id"]) == [failed]
    assert {key: published[key] for key in ("taskId", "account", "status", "externalUrl")} == {
        "taskId": task["id"],
        "account": "iris_1017_",
        "status": "published",
        "externalUrl": "https://social.example.test/post-1",
    }
    assert datetime.fromisoformat(published["publishedAt"]) == published_at
    assert datetime.fromisoformat(published["metrics"]["capturedAt"]) == latest_at
    assert published["metrics"]["values"] == {
        "views": 160,
        "reactions": 12,
        "comments": 4,
        "totalTimeWatched": 28.3,
    }
    # 读取时刻随每天那份返回，覆盖后是后一次的时刻
    captured = [datetime.fromisoformat(item["capturedAt"]) for item in published["daily"]]
    assert captured == [at(17, 1), latest_at]
    daily = [
        {key: value for key, value in item.items() if key != "capturedAt"}
        for item in published["daily"]
    ]
    assert daily == [
        {
            "day": "2026-12-17",
            "values": {
                "views": 100,
                "reactions": 10,
                "engagementRate": 3.5,
                "totalTimeWatched": 10.1,
            },
            "added": {"views": 100, "reactions": 10, "totalTimeWatched": 10.1},
            "since": None,
        },
        {
            "day": "2026-12-19",
            "values": {"views": 160, "reactions": 12, "comments": 4, "totalTimeWatched": 28.3},
            "added": {"views": 60, "reactions": 2, "totalTimeWatched": 18.2},
            "since": "2026-12-17",
        },
    ]
    assert (failed["status"], failed["error"], failed["metrics"], failed["daily"]) == (
        "failed",
        "账号连接已断开",
        None,
        [],
    )

    assert await listed(people.stranger, deliveryId=[second]) == [failed]
    assert await listed(people.stranger, deliveryId=[str(uuid.uuid4())]) == []
    assert await listed(people.stranger, taskId=str(uuid.uuid4())) == []


async def test_only_an_accepted_version_with_a_video_can_be_published(
    people: People, bucket: MemoryObjectStore, publishing: PublicationService
) -> None:
    task = await delivered_with_video(people, bucket)
    pending = latest(task)
    with pytest.raises(Conflict, match="只有验收通过的版本可以发布"):
        await publish(publishing, people, pending)

    await act(people.creator, task["id"], "request-changes", feedback="换个背景")
    with pytest.raises(Conflict, match="只有验收通过的版本可以发布"):
        await publish(publishing, people, pending)

    second = await act(
        people.producer,
        task["id"],
        "deliver",
        video={
            "uploadId": (await upload_file(people.producer, bucket, b"second-cut"))["id"],
            "fileName": "cut.mp4",
        },
    )
    await act(people.creator, task["id"], "accept")
    await publish(publishing, people, latest(second))
    assert [item["deliveryId"] for item in await listed(people.stranger, taskId=task["id"])] == [
        latest(second)
    ]

    link_only = await producing(people.creator, people.producer)
    await act(people.producer, link_only["id"], "deliver", deliveryUrl="https://example.com/v")
    accepted = await act(people.creator, link_only["id"], "accept")
    with pytest.raises(Conflict, match="该版本没有视频，不能发布"):
        await publish(publishing, people, latest(accepted))


async def test_recording_rejects_duplicates_missing_versions_and_unknown_metrics(
    people: People, bucket: MemoryObjectStore, publishing: PublicationService
) -> None:
    task = await accepted_with_video(people, bucket)
    delivery = latest(task)
    publication = await publish(publishing, people, delivery, "publishing")

    with pytest.raises(Conflict):
        await publish(publishing, people, delivery)
    with pytest.raises(NotFound):
        await publish(publishing, people, str(uuid.uuid4()))
    with pytest.raises(ValidationFailed):
        await publishing.record_snapshot(publication, {"plays": 1}, at(17, 1))
    with pytest.raises(ValidationFailed):
        await publishing.record_snapshot(publication, {"views": -1}, at(17, 1))
    with pytest.raises(NotFound):
        await publishing.record_snapshot(uuid.uuid4(), {"views": 1}, at(17, 1))

    items = await listed(people.stranger, taskId=task["id"])
    assert [(item["status"], item["daily"]) for item in items] == [("publishing", [])]


async def test_list_needs_exactly_one_filter_and_at_most_100_videos(people: People) -> None:
    client = people.stranger
    task_id = str(uuid.uuid4())
    too_many = [str(uuid.uuid4()) for _ in range(101)]
    for params in (
        {},
        {"taskId": task_id, "deliveryId": [task_id]},
        {"deliveryId": too_many},
    ):
        response = await client.get(PUBLICATIONS, params=params)
        assert response.status_code == 422, (params, response.text)
    assert await listed(client, deliveryId=too_many[:100]) == []


async def test_list_requires_login_and_tasks_read(uploads_app: FastAPI, pg_url: str) -> None:
    params = {"taskId": str(uuid.uuid4())}
    async with make_client(uploads_app) as anonymous:
        assert (await anonymous.get(PUBLICATIONS, params=params)).status_code == 401
    async with make_client(uploads_app) as roleless:
        await register_and_login(roleless, username="nora", email="nora@example.com")
        await set_roles_in_db(pg_url, "nora@example.com", [])
        assert (await roleless.get(PUBLICATIONS, params=params)).status_code == 403


async def plant_publication(
    engine: AsyncEngine, people: People, task: dict[str, Any], status: PublicationStatus
) -> None:
    """直接经仓储给待验收的那一版写一条发布记录。服务层只让验收通过的版本记发布，撤回交付时这一版还没验收，
    走正常流程造不出「待验收的版本已在发布」的状态，只好绕过服务。"""

    now = datetime.now(UTC)
    written = await SqlPublicationRepository(engine).insert(
        Publication(
            id=uuid.uuid4(),
            delivery_id=uuid.UUID(latest(task)),
            task_id=uuid.UUID(task["id"]),
            platform="tiktok",
            account="iris_1017_",
            caption="",
            ai_generated=True,
            status=status,
            channel_id=None,
            provider_post_id=None,
            external_url=None,
            published_at=None,
            scheduled_at=None,
            post_requested_at=None,
            error=None,
            created_by=uuid.UUID(people.producer_id),
            created_at=now,
            updated_at=now,
        )
    )
    assert written


@pytest.mark.parametrize(
    ("status", "blocked"),
    [
        ("publishing", True),
        ("scheduled", True),
        ("published", True),
        ("failed", False),
        (None, False),
    ],
)
async def test_withdrawing_a_delivery_is_blocked_while_its_video_is_publishing_or_published(
    people: People,
    bucket: MemoryObjectStore,
    engine: AsyncEngine,
    status: PublicationStatus | None,
    blocked: bool,
) -> None:
    task = await delivered_with_video(people, bucket)
    if status is not None:
        await plant_publication(engine, people, task, status)

    response = await people.producer.post(
        f"{URL}/{task['id']}/withdraw-delivery", json={"expectedVersion": 1}
    )
    if blocked:
        assert (response.status_code, response.json()["detail"]) == (409, WITHDRAW_BLOCKED)
        detail = (await people.stranger.get(f"{URL}/{task['id']}")).json()["task"]
        assert (detail["status"], detail["deliveries"][0]["outcome"]) == ("delivered", None)
    else:
        assert response.status_code == 200, response.text
        assert response.json()["task"]["status"] == "producing"


async def test_strangers_still_get_403_before_the_publication_guard(
    people: People, bucket: MemoryObjectStore, engine: AsyncEngine
) -> None:
    task = await delivered_with_video(people, bucket)
    await plant_publication(engine, people, task, "published")
    response = await people.stranger.post(
        f"{URL}/{task['id']}/withdraw-delivery", json={"expectedVersion": 1}
    )
    assert response.status_code == 403
