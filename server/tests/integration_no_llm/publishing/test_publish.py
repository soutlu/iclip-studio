from __future__ import annotations

import asyncio
import base64
import uuid
from collections.abc import AsyncGenerator
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from procrastinate.testing import InMemoryConnector
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine
from structlog.testing import capture_logs

from iclip.app.publication_videos import PublicationVideoFiles
from iclip.config import BufferSection
from iclip.domains.publishing.infra_sql import SqlPublicationRepository
from iclip.domains.publishing.models import (
    FAILED_DOWNLOAD,
    FAILED_INTERRUPTED,
    FAILED_POST_MISSING,
    FAILED_QUEUE,
    FAILED_SCHEDULE_DELETED,
    FAILED_UNKNOWN,
    FAILED_UNREACHABLE,
    FAILED_UPLOAD,
)
from iclip.domains.publishing.queue import PublishingQueue
from iclip.domains.tasks.public import TIKTOK_MAX_VIDEO_BYTES
from tests.helpers.app import OBJECT_STORE_KEYS, TEST_OBJECT_STORE, make_client, make_runtime_config
from tests.helpers.auth import register_and_login, set_roles_in_db
from tests.helpers.buffer import (
    BUFFER_API_KEY,
    BUFFER_ORGANIZATION_ID,
    FakeBuffer,
    buffer_channel,
    buffer_post,
    stamp,
)
from tests.helpers.fetch_url import all_own
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.model_providers import GOOD_KEY, KeyCheckingProbe
from tests.helpers.pg import connected
from tests.helpers.runtime_backed import build_backed_app
from tests.helpers.task_deliveries import (
    build_uploads_app,
    replace_video_with_link,
    upload_file,
)
from tests.helpers.tasks import People, act, delivered, people_of, producing

PUBLICATIONS = "/publications"
CHANNELS = "/publishing/channels"
CHANNEL = "chan-tiktok-1"
CAPTION = 'Easy on, sharp all day 😀 "loafers"\n#fyp'
ALREADY_LIVE = "该版本正在发布、已排期或已发布，不能再次发布"
UNCONFIGURED = "publishing_unconfigured"


@dataclass
class BucketReads:
    """经内网读对象存储：答 ``bucket`` 里的对象；``down`` 为真时一律答 503；给了 ``stuck`` 就在收到请求时
    置位它，然后一直不答。"""

    bucket: MemoryObjectStore
    down: bool = False
    stuck: asyncio.Event | None = None

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        if self.stuck is not None:
            self.stuck.set()
            await asyncio.Event().wait()
        found = self.bucket.objects.get(request.url.path.lstrip("/"))
        if self.down or found is None:
            return httpx.Response(503 if self.down else 404)
        return httpx.Response(200, content=found[0])


@pytest.fixture
def bucket() -> MemoryObjectStore:
    return MemoryObjectStore()


@pytest.fixture
def reads(bucket: MemoryObjectStore) -> BucketReads:
    return BucketReads(bucket)


@pytest.fixture
def buffer() -> FakeBuffer:
    return FakeBuffer(
        channels=[
            buffer_channel(
                CHANNEL, name="iris_1017_", display_name="Iris", avatar="https://a.test/iris.jpg"
            ),
            buffer_channel("chan-disconnected", name="old_account", disconnected=True),
            buffer_channel("chan-instagram", name="brand", service="instagram"),
        ]
    )


@pytest.fixture
def connector() -> InMemoryConnector:
    return InMemoryConnector()


@pytest.fixture
def app(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    bucket: MemoryObjectStore,
    reads: BucketReads,
    buffer: FakeBuffer,
    connector: InMemoryConnector,
) -> FastAPI:
    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("BUFFER_API_KEY", BUFFER_API_KEY)
    config = make_runtime_config(object_store=TEST_OBJECT_STORE).model_copy(
        update={"buffer": BufferSection(organization_id=BUFFER_ORGANIZATION_ID)}
    )
    store_reads = httpx.AsyncClient(transport=httpx.MockTransport(reads))
    return build_backed_app(
        config,
        engine=engine,
        object_store=bucket,
        credential_probe=KeyCheckingProbe({GOOD_KEY}),
        buffer_transport=httpx.MockTransport(buffer),
        queue_connector=connector,
        publication_videos=PublicationVideoFiles(all_own(store_reads)),
    )


@pytest.fixture
def queue(app: FastAPI) -> PublishingQueue:
    found = app.state.publishing.queue
    assert found is not None
    return found


@pytest.fixture
async def people(app: FastAPI, pg_url: str) -> AsyncGenerator[People]:
    async with people_of(app, pg_url) as found:
        yield found


@pytest.fixture
async def admin(app: FastAPI, pg_url: str) -> AsyncGenerator[httpx.AsyncClient]:
    async with make_client(app) as client:
        await register_and_login(client, username="ada", email="ada@example.com")
        await set_roles_in_db(pg_url, "ada@example.com", ["admin"])
        yield client


@dataclass(frozen=True)
class Accepted:
    task_id: str
    delivery_id: str
    file_name: str
    content: bytes


async def accepted(people: People, bucket: MemoryObjectStore, **task: Any) -> Accepted:
    """走真实的认领、上传、交付与验收，交回验收通过、带视频的那一版。"""

    content = f"video-{uuid.uuid4()}".encode() * 1000
    producing_task = await producing(people.creator, people.producer, **task)
    upload = await upload_file(people.producer, bucket, content)
    await act(
        people.producer,
        producing_task["id"],
        "deliver",
        video={"uploadId": upload["id"], "fileName": "cut.mp4"},
    )
    done = await act(people.creator, producing_task["id"], "accept")
    version = done["deliveries"][-1]
    return Accepted(done["id"], version["id"], version["video"]["fileName"], content)


def body(delivery_id: str, **overrides: Any) -> dict[str, Any]:
    return {
        "deliveryId": delivery_id,
        "channelId": CHANNEL,
        "caption": CAPTION,
        "aiGenerated": True,
        **overrides,
    }


async def start(client: httpx.AsyncClient, delivery_id: str, **overrides: Any) -> dict[str, Any]:
    response = await client.post(PUBLICATIONS, json=body(delivery_id, **overrides))
    assert response.status_code == 201, response.text
    return response.json()["publication"]


async def refused(client: httpx.AsyncClient, delivery_id: str, **overrides: Any) -> tuple[int, str]:
    response = await client.post(PUBLICATIONS, json=body(delivery_id, **overrides))
    return response.status_code, response.json()["detail"]


async def read(client: httpx.AsyncClient, delivery_id: str) -> dict[str, Any] | None:
    response = await client.get(PUBLICATIONS, params={"deliveryId": [delivery_id]})
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    return items[0] if items else None


async def current(client: httpx.AsyncClient, delivery_id: str) -> dict[str, Any]:
    found = await read(client, delivery_id)
    assert found is not None
    return found


def in_a_day() -> datetime:
    return (datetime.now(UTC) + timedelta(days=1)).replace(microsecond=0)


async def age(pg_url: str, publication_id: str, **columns: timedelta) -> None:
    """把这条记录的时刻列往前拨，模拟时间过去。"""

    assignments = ", ".join(
        f"{column} = {column} - CAST(:{column} AS interval)" for column in columns
    )
    async with connected(pg_url) as conn:
        await conn.execute(
            text(f"UPDATE iclip.publications SET {assignments} WHERE id = :id"),
            {"id": uuid.UUID(publication_id), **columns},
        )


def publish_jobs(connector: InMemoryConnector) -> list[dict[str, Any]]:
    return [job for job in connector.jobs.values() if job["task_name"] == "publishing.publish"]


async def test_publishing_now_uploads_the_video_creates_the_post_and_ends_published(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
    connector: InMemoryConnector,
) -> None:
    version = await accepted(people, bucket)

    channels = await admin.get(CHANNELS)
    assert channels.status_code == 200, channels.text
    assert channels.json()["items"] == [
        {"id": CHANNEL, "name": "Iris", "avatarUrl": "https://a.test/iris.jpg"}
    ]

    started = await start(admin, version.delivery_id)
    assert {key: started[key] for key in ("status", "account", "caption", "scheduledAt")} == {
        "status": "publishing",
        "account": "Iris",
        "caption": CAPTION,
        "scheduledAt": None,
    }
    (job,) = publish_jobs(connector)
    assert job["args"] == {"publication_id": started["id"]}

    await queue.run_publish(job["args"]["publication_id"])

    (upload,) = buffer.uploads
    assert upload.headers["Content-Length"] == str(len(version.content))
    assert "Transfer-Encoding" not in upload.headers
    assert buffer.uploaded == [version.content]
    file_name = base64.b64encode(version.file_name.encode()).decode()
    assert upload.headers["Upload-Metadata"].startswith(f"filename {file_name},")
    (created,) = buffer.creates
    for expected in (
        f'channelId: "{CHANNEL}"',
        'text: "Easy on, sharp all day 😀 \\"loafers\\"\\n#fyp"',
        "isAiGenerated: true",
        "mode: shareNow",
        'assets: [{ video: { id: "asset-fake-1" } }]',
    ):
        assert expected in created, expected
    assert (await current(people.stranger, version.delivery_id))["status"] == "publishing"

    # Buffer 还在发送：跟踪一轮不改
    await queue.track()
    assert (await current(people.stranger, version.delivery_id))["status"] == "publishing"

    sent_at = datetime.now(UTC).replace(microsecond=0)
    buffer.posts["post-fake-1"] = buffer_post(
        sent_at, None, {}, external_link="https://www.tiktok.com/@iris/video/1"
    )
    await queue.track()

    item = await current(people.stranger, version.delivery_id)
    assert (item["status"], item["externalUrl"], item["error"]) == (
        "published",
        "https://www.tiktok.com/@iris/video/1",
        None,
    )
    assert datetime.fromisoformat(item["publishedAt"]) == sent_at
    assert len(buffer.creates) == 1


async def test_scheduling_uses_buffer_timing_and_settles_when_due(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
    pg_url: str,
) -> None:
    sent_version = await accepted(people, bucket)
    failing_version = await accepted(people, bucket)
    due = in_a_day()

    sent = await start(admin, sent_version.delivery_id, scheduledAt=due.isoformat())
    failing = await start(admin, failing_version.delivery_id, scheduledAt=stamp(due))
    await queue.run_publish(sent["id"])
    await queue.run_publish(failing["id"])

    # 两种写法的时间都按 UTC 到秒发给 Buffer
    for created in buffer.creates:
        assert f'mode: customScheduled, dueAt: "{due.strftime("%Y-%m-%dT%H:%M:%SZ")}"' in created
    item = await current(people.stranger, sent_version.delivery_id)
    assert item["status"] == "scheduled"
    assert datetime.fromisoformat(item["scheduledAt"]) == due
    assert await refused(admin, sent_version.delivery_id) == (409, ALREADY_LIVE)

    # 到点：Buffer 仍是已排期的不动；发出的记为已发布，出错的记为失败并带原因
    past = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=1)
    async with connected(pg_url) as conn:
        await conn.execute(
            text("UPDATE iclip.publications SET scheduled_at = :past WHERE id = ANY(:ids)"),
            {"past": past, "ids": [uuid.UUID(sent["id"]), uuid.UUID(failing["id"])]},
        )
    for post_id in ("post-fake-1", "post-fake-2"):
        buffer.posts[post_id]["dueAt"] = stamp(past)
    await queue.track()
    item = await current(people.stranger, sent_version.delivery_id)
    assert (item["status"], datetime.fromisoformat(item["scheduledAt"])) == ("scheduled", past)

    buffer.posts["post-fake-1"] = buffer_post(
        datetime.now(UTC), None, {}, external_link="https://www.tiktok.com/@iris/video/2"
    )
    buffer.posts["post-fake-2"] = buffer_post(
        None, None, {}, status="error", error="TikTok rejected the video"
    )
    await queue.track()

    item = await current(people.stranger, sent_version.delivery_id)
    assert (item["status"], item["externalUrl"]) == (
        "published",
        "https://www.tiktok.com/@iris/video/2",
    )
    assert await refused(admin, sent_version.delivery_id) == (409, ALREADY_LIVE)
    item = await current(people.stranger, failing_version.delivery_id)
    assert (item["status"], item["error"]) == (
        "failed",
        "Buffer 发布这条帖子失败：TikTok rejected the video",
    )


async def test_cancelling_a_schedule_deletes_the_post_and_the_record(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
) -> None:
    version = await accepted(people, bucket)
    scheduled = await start(admin, version.delivery_id, scheduledAt=in_a_day().isoformat())
    await queue.run_publish(scheduled["id"])

    response = await admin.post(f"{PUBLICATIONS}/{scheduled['id']}/cancel")

    assert response.status_code == 204, response.text
    (deleted,) = buffer.deletes
    assert 'deletePost(input: { id: "post-fake-1" })' in deleted
    assert await read(people.stranger, version.delivery_id) is None
    # 这一版回到没发布过的状态，可以再发
    again = await start(admin, version.delivery_id)
    assert again["status"] == "publishing" and again["id"] != scheduled["id"]


async def test_a_post_already_sending_cannot_be_cancelled_and_is_not_deleted(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
) -> None:
    version = await accepted(people, bucket)
    scheduled = await start(admin, version.delivery_id, scheduledAt=in_a_day().isoformat())
    await queue.run_publish(scheduled["id"])
    buffer.posts["post-fake-1"]["status"] = "sending"

    response = await admin.post(f"{PUBLICATIONS}/{scheduled['id']}/cancel")

    assert (response.status_code, response.json()["detail"]) == (409, "帖子已开始发布，不能取消")
    assert buffer.deletes == []
    assert (await current(people.stranger, version.delivery_id))["status"] == "scheduled"


async def test_cancelling_a_schedule_deleted_in_buffer_just_drops_the_record(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
) -> None:
    version = await accepted(people, bucket)
    scheduled = await start(admin, version.delivery_id, scheduledAt=in_a_day().isoformat())
    await queue.run_publish(scheduled["id"])
    del buffer.posts["post-fake-1"]

    response = await admin.post(f"{PUBLICATIONS}/{scheduled['id']}/cancel")

    assert response.status_code == 204, response.text
    assert buffer.deletes == []
    assert await read(people.stranger, version.delivery_id) is None


async def test_only_scheduled_publications_can_be_cancelled(
    people: People, bucket: MemoryObjectStore, admin: httpx.AsyncClient
) -> None:
    version = await accepted(people, bucket)
    now = await start(admin, version.delivery_id)
    response = await admin.post(f"{PUBLICATIONS}/{now['id']}/cancel")
    assert (response.status_code, response.json()["detail"]) == (409, "只有已排期的发布可以取消")
    missing = await admin.post(f"{PUBLICATIONS}/{uuid.uuid4()}/cancel")
    assert (missing.status_code, missing.json()["detail"]) == (404, "发布记录不存在")


async def test_what_can_be_published_and_with_which_parameters(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    pg_url: str,
) -> None:
    other_platform = await accepted(people, bucket, platform="Instagram")
    assert await refused(admin, other_platform.delivery_id) == (
        409,
        "只有投放平台为 TikTok 的需求单可以发布到 TikTok",
    )

    pending = await delivered(people.creator, people.producer, bucket)
    assert await refused(admin, pending["deliveries"][-1]["id"]) == (
        409,
        "只有验收通过的版本可以发布",
    )

    link_only = await accepted(people, bucket)
    await replace_video_with_link(pg_url, link_only.delivery_id, "https://example.com/v")
    assert await refused(admin, link_only.delivery_id) == (
        409,
        "该版本没有视频，不能发布",
    )

    # 交付时 TikTok 的单就收不进超过 100 MB 的视频，这里直接改大小模拟
    too_large = await accepted(people, bucket)
    async with connected(pg_url) as conn:
        await conn.execute(
            text("UPDATE iclip.task_deliveries SET size_bytes = :size WHERE id = :id"),
            {"size": TIKTOK_MAX_VIDEO_BYTES + 1, "id": uuid.UUID(too_large.delivery_id)},
        )
    assert await refused(admin, too_large.delivery_id) == (
        409,
        "视频超过 100 MB，不能发布到 TikTok",
    )

    assert (await refused(admin, str(uuid.uuid4())))[0] == 404

    version = await accepted(people, bucket)
    for overrides, detail in (
        ({"channelId": "chan-disconnected"}, "所选 TikTok 账号不可用，请重新选择"),
        ({"channelId": "chan-instagram"}, "所选 TikTok 账号不可用，请重新选择"),
        ({"channelId": "chan-unknown"}, "所选 TikTok 账号不可用，请重新选择"),
        ({"caption": "字" * 2201}, "文案最长 2200 个字"),
        (
            {"scheduledAt": (datetime.now(UTC) + timedelta(minutes=10)).isoformat()},
            "定时发布时间须晚于当前至少 15 分钟",
        ),
        (
            {"scheduledAt": "2027-01-01T10:00:00"},
            "scheduledAt: 时间须为带时区的 ISO 8601 格式，如 2026-12-18T08:30:00Z",
        ),
    ):
        assert await refused(admin, version.delivery_id, **overrides) == (422, detail), overrides
    assert await read(people.stranger, version.delivery_id) is None

    await start(admin, version.delivery_id, caption="字" * 2200)
    assert await refused(admin, version.delivery_id) == (409, ALREADY_LIVE)


async def test_only_admins_hold_the_publish_permission_and_api_keys_cannot(
    people: People, bucket: MemoryObjectStore, admin: httpx.AsyncClient, app: FastAPI
) -> None:
    version = await accepted(people, bucket)
    editor = people.creator
    assert (await editor.get(CHANNELS)).status_code == 403
    assert (await editor.post(PUBLICATIONS, json=body(version.delivery_id))).status_code == 403
    assert (await editor.post(f"{PUBLICATIONS}/{uuid.uuid4()}/cancel")).status_code == 403

    me = (await admin.get("/users/me")).json()["user"]
    assert "publications:publish" in me["permissions"]
    minted = await admin.post(
        "/api-keys", json={"name": "publisher", "permissions": ["publications:publish"]}
    )
    assert minted.status_code == 403, minted.text

    issued = await admin.post(
        "/api-keys", json={"name": "reader", "permissions": ["tasks:read", "tasks:write"]}
    )
    assert issued.status_code == 201, issued.text
    token = issued.json()["apiKey"]["token"]
    async with make_client(app) as keyed:
        keyed.headers["Authorization"] = f"Bearer {token}"
        assert (await keyed.post(PUBLICATIONS, json=body(version.delivery_id))).status_code == 403
        assert (await keyed.get(CHANNELS)).status_code == 403
    assert await read(people.stranger, version.delivery_id) is None


async def test_a_failed_publication_can_be_published_again_and_starts_clean(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
) -> None:
    version = await accepted(people, bucket)
    first = await start(admin, version.delivery_id)
    await queue.run_publish(first["id"])
    buffer.posts["post-fake-1"] = buffer_post(None, None, {}, status="error", error="Banned")
    await queue.track()
    assert (await current(people.stranger, version.delivery_id))["error"] == (
        "Buffer 发布这条帖子失败：Banned"
    )

    again = await start(admin, version.delivery_id, caption="second try", aiGenerated=False)

    assert (again["id"], again["status"], again["error"], again["caption"]) == (
        first["id"],
        "publishing",
        None,
        "second try",
    )
    # 旧的帖子 id 与建帖时刻都清掉了，发布任务照常建新帖
    await queue.run_publish(again["id"])
    assert len(buffer.creates) == 2
    assert 'text: "second try"' in buffer.creates[1]
    assert "isAiGenerated: false" in buffer.creates[1]
    assert (await current(people.stranger, version.delivery_id))["status"] == "publishing"


async def test_publishing_twice_at_once_starts_only_one(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
    connector: InMemoryConnector,
    engine: AsyncEngine,
) -> None:
    version = await accepted(people, bucket)
    buffer.upload_failure = "status"
    first = await start(admin, version.delivery_id)
    await queue.run_publish(first["id"])
    assert (await current(people.stranger, version.delivery_id))["status"] == "failed"

    responses = await asyncio.gather(
        admin.post(PUBLICATIONS, json=body(version.delivery_id)),
        admin.post(PUBLICATIONS, json=body(version.delivery_id)),
    )

    assert sorted(response.status_code for response in responses) == [201, 409]
    assert len(publish_jobs(connector)) == 2
    # 条件写回本身：同一份失败记录只能被换走一次
    repo = SqlPublicationRepository(engine)
    found = await repo.get(uuid.UUID(first["id"]))
    assert found is not None
    failed = replace(found, status="failed", updated_at=datetime.now(UTC))
    assert await repo.swap(found, failed)
    assert await repo.swap(failed, replace(failed, status="publishing")) is True
    assert await repo.swap(failed, replace(failed, status="publishing")) is False


async def test_a_post_request_without_an_answer_is_failed_and_never_sent_again(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
) -> None:
    version = await accepted(people, bucket)
    buffer.create_failure = "timeout"
    started = await start(admin, version.delivery_id)

    await queue.run_publish(started["id"])
    await queue.run_publish(started["id"])
    await queue.track()

    item = await current(people.stranger, version.delivery_id)
    assert (item["status"], item["error"]) == ("failed", FAILED_UNKNOWN)
    assert len(buffer.creates) == 1


async def test_a_publication_the_queue_cannot_take_is_failed_and_can_be_retried(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    connector: InMemoryConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    version = await accepted(people, bucket)

    async def queue_down(*args: object, **kwargs: object) -> object:
        raise ConnectionError("queue database unavailable")

    with monkeypatch.context() as patched:
        patched.setattr(connector, "defer_jobs_all", queue_down)
        with pytest.raises(ConnectionError):
            await admin.post(PUBLICATIONS, json=body(version.delivery_id))

    item = await current(people.stranger, version.delivery_id)
    assert (item["status"], item["error"]) == ("failed", FAILED_QUEUE)
    assert (await start(admin, version.delivery_id))["status"] == "publishing"


async def test_an_upload_cut_off_by_shutdown_is_failed_at_once_and_can_be_published_again(
    people: People,
    bucket: MemoryObjectStore,
    reads: BucketReads,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
) -> None:
    version = await accepted(people, bucket)
    reads.stuck = asyncio.Event()
    started = await start(admin, version.delivery_id)

    running = asyncio.create_task(queue.run_publish(started["id"]))
    async with asyncio.timeout(5):
        await reads.stuck.wait()
    running.cancel()
    with pytest.raises(asyncio.CancelledError):
        await running

    item = await current(people.stranger, version.delivery_id)
    assert (item["status"], item["error"]) == ("failed", FAILED_INTERRUPTED)
    assert buffer.uploads == [] and buffer.creates == []

    reads.stuck = None
    again = await start(admin, version.delivery_id)
    await queue.run_publish(again["id"])
    assert len(buffer.creates) == 1


async def test_a_job_dying_mid_request_is_never_posted_again_and_ends_as_unknown(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
    pg_url: str,
) -> None:
    version = await accepted(people, bucket)
    buffer.create_failure = "crash"
    started = await start(admin, version.delivery_id)

    with pytest.raises(RuntimeError):
        await queue.run_publish(started["id"])
    # 同一个任务再被跑一次（例如 worker 重启后），也不会再发建帖请求
    await queue.run_publish(started["id"])
    assert len(buffer.creates) == 1
    assert (await current(people.stranger, version.delivery_id))["status"] == "publishing"

    await age(pg_url, started["id"], updated_at=timedelta(minutes=25))
    await queue.track()

    item = await current(people.stranger, version.delivery_id)
    assert (item["status"], item["error"]) == ("failed", FAILED_UNKNOWN)
    assert len(buffer.creates) == 1


async def test_interrupted_publications_are_failed_by_the_tracker_without_posting(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
    pg_url: str,
) -> None:
    requested = await accepted(people, bucket)
    uploading = await accepted(people, bucket)
    recent = await accepted(people, bucket)
    after_request = await start(admin, requested.delivery_id)
    before_request = await start(admin, uploading.delivery_id)
    still_running = await start(admin, recent.delivery_id)
    # 一条记下了建帖时刻、一条没有，都停了 25 分钟；第三条刚更新过 5 分钟
    async with connected(pg_url) as conn:
        await conn.execute(
            text(
                "UPDATE iclip.publications SET post_requested_at = updated_at WHERE id = ANY(:ids)"
            ),
            {"ids": [uuid.UUID(after_request["id"]), uuid.UUID(still_running["id"])]},
        )
    for publication in (after_request, before_request):
        await age(pg_url, publication["id"], updated_at=timedelta(minutes=25))
    await age(pg_url, still_running["id"], updated_at=timedelta(minutes=5))

    await queue.track()
    for publication in (after_request, before_request, still_running):
        await queue.run_publish(publication["id"])

    assert (await current(people.stranger, requested.delivery_id))["error"] == FAILED_UNKNOWN
    assert (await current(people.stranger, uploading.delivery_id))["error"] == FAILED_INTERRUPTED
    assert (await current(people.stranger, recent.delivery_id))["status"] == "publishing"
    assert buffer.creates == [] and buffer.uploads == []


async def test_a_sending_post_without_a_result_for_30_minutes_or_gone_is_failed(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
    pg_url: str,
) -> None:
    slow = await accepted(people, bucket)
    gone = await accepted(people, bucket)
    slow_publication = await start(admin, slow.delivery_id)
    gone_publication = await start(admin, gone.delivery_id)
    await queue.run_publish(slow_publication["id"])
    await queue.run_publish(gone_publication["id"])
    del buffer.posts["post-fake-2"]
    await age(pg_url, slow_publication["id"], post_requested_at=timedelta(minutes=31))

    await queue.track()

    assert (await current(people.stranger, slow.delivery_id))["error"] == FAILED_UNKNOWN
    assert (await current(people.stranger, gone.delivery_id))["error"] == FAILED_POST_MISSING
    assert len(buffer.creates) == 2


@pytest.mark.parametrize(
    ("setup", "reason"),
    [
        pytest.param({"upload_failure": "status"}, FAILED_UPLOAD, id="upload-failed"),
        pytest.param({"upload_failure": "not_ready"}, FAILED_UPLOAD, id="upload-not-ready"),
        pytest.param({"create_failure": "connect"}, FAILED_UNREACHABLE, id="buffer-unreachable"),
        pytest.param(
            {"create_failure": "rejected"},
            "Buffer 未接受这条帖子：Video is too long for this channel",
            id="post-rejected",
        ),
        pytest.param({"store_down": True}, FAILED_DOWNLOAD, id="download-failed"),
    ],
)
async def test_each_failure_is_recorded_with_its_reason_and_no_secret(
    people: People,
    bucket: MemoryObjectStore,
    reads: BucketReads,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
    setup: dict[str, Any],
    reason: str,
) -> None:
    version = await accepted(people, bucket)
    failures = dict(setup)
    reads.down = failures.pop("store_down", False)
    for name, value in failures.items():
        setattr(buffer, name, value)
    started = await start(admin, version.delivery_id)

    with capture_logs() as logs:
        await queue.run_publish(started["id"])

    item = await current(people.stranger, version.delivery_id)
    assert (item["status"], item["error"]) == ("failed", reason)
    assert BUFFER_API_KEY not in repr(logs) and BUFFER_API_KEY not in reason
    if "create_failure" not in setup:
        assert buffer.creates == []


async def test_the_hourly_round_follows_changes_to_schedules_not_yet_due(
    people: People,
    bucket: MemoryObjectStore,
    admin: httpx.AsyncClient,
    buffer: FakeBuffer,
    queue: PublishingQueue,
) -> None:
    deleted = await accepted(people, bucket)
    moved = await accepted(people, bucket)
    sent = await accepted(people, bucket)
    for version in (deleted, moved, sent):
        publication = await start(admin, version.delivery_id, scheduledAt=in_a_day().isoformat())
        await queue.run_publish(publication["id"])
    del buffer.posts["post-fake-1"]
    later = in_a_day() + timedelta(hours=3)
    buffer.posts["post-fake-2"]["dueAt"] = stamp(later)
    buffer.posts["post-fake-3"] = buffer_post(datetime.now(UTC), None, {})

    await queue.review_scheduled()

    item = await current(people.stranger, deleted.delivery_id)
    assert (item["status"], item["error"]) == ("failed", FAILED_SCHEDULE_DELETED)
    item = await current(people.stranger, moved.delivery_id)
    assert item["status"] == "scheduled"
    assert datetime.fromisoformat(item["scheduledAt"]) == later
    assert (await current(people.stranger, sent.delivery_id))["status"] == "published"


async def test_without_buffer_publishing_answers_unconfigured_and_reading_still_works(
    base_env: None, engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, pg_url: str
) -> None:
    plain = build_uploads_app(engine, monkeypatch, MemoryObjectStore())
    async with make_client(plain) as client:
        await register_and_login(client, username="ada", email="ada@example.com")
        await set_roles_in_db(pg_url, "ada@example.com", ["admin"])
        for response in (
            await client.get(CHANNELS),
            await client.post(PUBLICATIONS, json=body(str(uuid.uuid4()))),
            await client.post(f"{PUBLICATIONS}/{uuid.uuid4()}/cancel"),
        ):
            assert (response.status_code, response.json()) == (
                409,
                {"detail": "未配置发布到 TikTok", "code": UNCONFIGURED},
            )
        listed = await client.get(PUBLICATIONS, params={"taskId": str(uuid.uuid4())})
        assert (listed.status_code, listed.json()) == (200, {"items": []})


async def test_buffer_being_down_while_listing_channels_is_a_502(
    admin: httpx.AsyncClient, buffer: FakeBuffer
) -> None:
    buffer.channels_failure = "timeout"
    response = await admin.get(CHANNELS)
    assert (response.status_code, response.json()["detail"]) == (
        502,
        "Buffer 暂时无法访问，请稍后再试",
    )
