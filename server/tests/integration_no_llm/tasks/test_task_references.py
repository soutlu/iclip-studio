from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from procrastinate.testing import InMemoryConnector
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine
from structlog.testing import capture_logs

from iclip.app.task_reference_videos import (
    InstagramVideos,
    PlatformReferenceVideos,
    TaskReferenceObjects,
    TikTokVideos,
)
from iclip.config import TikHubSection
from iclip.domains.tasks.queue import TaskReferenceQueue
from iclip.platform.tikhub.client import TikHubClient
from tests.helpers.app import OBJECT_STORE_KEYS, TEST_OBJECT_STORE, make_runtime_config
from tests.helpers.fetch_url import all_own
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.model_providers import GOOD_KEY, KeyCheckingProbe
from tests.helpers.pg import connected
from tests.helpers.runtime_backed import build_backed_app
from tests.helpers.tasks import URL, People, create, draft_body, people_of, producing
from tests.helpers.tikhub import (
    TIKHUB_API_KEY,
    FakeTikHub,
    FakeVideoHost,
    instagram_answer,
    tiktok_answer,
)

SHORT_LINK = "https://vm.tiktok.com/ZMfake01/"
VIDEO_PAGE = "https://www.tiktok.com/@maker/video/7000000000000000001"
CDN_DOWN = "https://v16.media.example.test/down/video.mp4"
CDN_VIDEO = "https://v19.media.example.test/ok/video.mp4"
REEL = "https://www.instagram.com/reel/Cfake001/"
POST = "https://www.instagram.com/p/Cfake002/"
BRIEF = "https://example.com/brief.pdf"

TRANSFER = "task_references.transfer"
DEAD_LINK = "链接已失效或不是视频"
NOT_A_VIDEO = "这条帖子不是视频"
UNPARSED = "暂时无法解析这条视频"
TOO_LARGE = "视频超过 100 MB，无法转存"
DOWNLOAD_FAILED = "下载失败，请稍后重试"
NO_BALANCE = "转存服务余额不足"
INTERRUPTED = "下载中断，请重试"
QUEUE_FAILED = "没能排进下载队列，请重试"
NOT_FAILED = "只有转存失败的参考视频可以重试"


@dataclass
class Objects:
    """测试用的 ``ReferenceVideoStore``：存进 ``bucket``；``before_put`` 给了就在存之前先跑它。"""

    inner: TaskReferenceObjects
    before_put: Callable[[], Awaitable[None]] | None = None

    def owns(self, url: str) -> bool:
        return self.inner.owns(url)

    async def put(self, reference_id: uuid.UUID, path: Path) -> str:
        if self.before_put is not None:
            await self.before_put()
        return await self.inner.put(reference_id, path)


@pytest.fixture
def bucket() -> MemoryObjectStore:
    return MemoryObjectStore()


@pytest.fixture
def tikhub() -> FakeTikHub:
    return FakeTikHub()


@pytest.fixture
def host() -> FakeVideoHost:
    return FakeVideoHost()


@pytest.fixture
def connector() -> InMemoryConnector:
    return InMemoryConnector()


@pytest.fixture
def objects(bucket: MemoryObjectStore) -> Objects:
    return Objects(TaskReferenceObjects(bucket, owns=lambda url: url.startswith(f"{bucket.base}/")))


def _build(
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    *,
    tikhub_on: bool,
    bucket: MemoryObjectStore,
    tikhub: FakeTikHub,
    host: FakeVideoHost,
    connector: InMemoryConnector,
    objects: Objects,
) -> FastAPI:
    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("TIKHUB_API_KEY", TIKHUB_API_KEY)
    config = make_runtime_config(object_store=TEST_OBJECT_STORE)
    if tikhub_on:
        config = config.model_copy(update={"tikhub": TikHubSection()})
    web = httpx.AsyncClient(transport=httpx.MockTransport(host), follow_redirects=True)
    client = TikHubClient(TIKHUB_API_KEY, transport=httpx.MockTransport(tikhub))
    source = PlatformReferenceVideos(
        (TikTokVideos(client, links=web), InstagramVideos(client)), downloads=all_own(web)
    )
    return build_backed_app(
        config,
        engine=engine,
        object_store=bucket,
        credential_probe=KeyCheckingProbe({GOOD_KEY}),
        queue_connector=connector,
        task_reference_source=source,
        task_reference_store=objects,
    )


@pytest.fixture
def app(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    bucket: MemoryObjectStore,
    tikhub: FakeTikHub,
    host: FakeVideoHost,
    connector: InMemoryConnector,
    objects: Objects,
) -> FastAPI:
    return _build(
        engine,
        monkeypatch,
        tikhub_on=True,
        bucket=bucket,
        tikhub=tikhub,
        host=host,
        connector=connector,
        objects=objects,
    )


@pytest.fixture
def queue(app: FastAPI) -> TaskReferenceQueue:
    found = app.state.tasks.reference_queue
    assert found is not None
    return found


def transfer_jobs(connector: InMemoryConnector) -> list[str]:
    """排进转存队列的参考项 id，按排队顺序。"""

    return [
        job["args"]["reference_id"]
        for job in connector.jobs.values()
        if job["task_name"] == TRANSFER
    ]


def stored(bucket: MemoryObjectStore, reference_id: str) -> str:
    return bucket.public_url(f"iclip/agent/task-references/{reference_id}.mp4")


async def drafted(client: httpx.AsyncClient, urls: list[str]) -> dict[str, Any]:
    response = await create(client, referenceUrls=urls)
    assert response.status_code == 201, response.text
    return response.json()["task"]


async def read(client: httpx.AsyncClient, task_id: str) -> dict[str, Any]:
    response = await client.get(f"{URL}/{task_id}")
    assert response.status_code == 200, response.text
    return response.json()["task"]


async def save(client: httpx.AsyncClient, task_id: str, urls: list[str]) -> dict[str, Any]:
    """以此刻读到的更新时间为条件整体保存草稿。"""

    updated_at = (await read(client, task_id))["updatedAt"]
    response = await client.put(
        f"{URL}/{task_id}", json={**draft_body(referenceUrls=urls), "expectedUpdatedAt": updated_at}
    )
    assert response.status_code == 200, response.text
    return response.json()["task"]


async def retry(client: httpx.AsyncClient, task_id: str, reference_id: str) -> httpx.Response:
    return await client.post(f"{URL}/{task_id}/references/{reference_id}/retry")


def shapes(task: dict[str, Any]) -> list[tuple[str, str | None, str, str | None]]:
    """每条参考项的 (url, sourceUrl, status, error)。"""

    return [
        (item["url"], item["sourceUrl"], item["status"], item["error"])
        for item in task["references"]
    ]


def serve_tiktok(tikhub: FakeTikHub, host: FakeVideoHost, content: bytes) -> None:
    """短链跳到作品页，TikHub 给两个下载地址，第一个下不动，第二个有文件。"""

    host.redirects[SHORT_LINK] = f"{VIDEO_PAGE}?is_from_webapp=1"
    tikhub.tiktok[VIDEO_PAGE] = tiktok_answer([CDN_DOWN, CDN_VIDEO])
    host.files[CDN_VIDEO] = content


async def test_a_tiktok_link_is_transferred_and_shown_as_our_stored_video(
    people: People,
    bucket: MemoryObjectStore,
    tikhub: FakeTikHub,
    host: FakeVideoHost,
    connector: InMemoryConnector,
    queue: TaskReferenceQueue,
) -> None:
    content = b"tiktok-video" * 100
    serve_tiktok(tikhub, host, content)

    task = await drafted(people.creator, [SHORT_LINK, BRIEF])

    assert shapes(task) == [
        (SHORT_LINK, SHORT_LINK, "pending", None),
        (BRIEF, BRIEF, "link", None),
    ]
    assert task["referenceUrls"] == [SHORT_LINK, BRIEF]
    reference_id = task["references"][0]["id"]
    assert transfer_jobs(connector) == [reference_id]

    await queue.run_transfer(reference_id)

    done = await read(people.creator, task["id"])
    url = stored(bucket, reference_id)
    assert done["references"][0] == {
        "id": reference_id,
        "url": url,
        "sourceUrl": SHORT_LINK,
        "status": "ready",
        "sizeBytes": len(content),
        "durationMs": 5900,
        "error": None,
    }
    assert done["referenceUrls"] == [url, BRIEF]
    assert bucket.objects[f"iclip/agent/task-references/{reference_id}.mp4"] == (
        content,
        "video/mp4",
    )
    # 短链先跳到作品页，TikHub 收到的是去掉查询串的作品页；下载地址依次尝试
    assert tikhub.asked == [VIDEO_PAGE]
    assert tikhub.requests[0].headers["Authorization"] == f"Bearer {TIKHUB_API_KEY}"
    assert host.asked == [SHORT_LINK, f"{VIDEO_PAGE}?is_from_webapp=1", CDN_DOWN, CDN_VIDEO]


async def test_saving_the_returned_addresses_again_never_transfers_again(
    people: People,
    bucket: MemoryObjectStore,
    tikhub: FakeTikHub,
    host: FakeVideoHost,
    connector: InMemoryConnector,
    queue: TaskReferenceQueue,
) -> None:
    serve_tiktok(tikhub, host, b"tiktok-video")
    task = await drafted(people.creator, [SHORT_LINK, BRIEF])
    reference_id = task["references"][0]["id"]

    # 转存中原样再保存：还是那一行、那一个任务
    pending = await save(people.creator, task["id"], task["referenceUrls"])
    assert shapes(pending) == shapes(task)
    assert pending["references"][0]["id"] == reference_id
    assert transfer_jobs(connector) == [reference_id]

    await queue.run_transfer(reference_id)
    ready = await read(people.creator, task["id"])
    url = stored(bucket, reference_id)

    # 转存完成后把接口给的地址原样传回、换个顺序、或原链接与存储地址都传：都对应到原来那一行
    for urls in ([url, BRIEF], [BRIEF, url], [SHORT_LINK, url, BRIEF]):
        again = await save(people.creator, task["id"], urls)
        by_id = {item["id"]: item for item in again["references"]}
        assert by_id[reference_id] == ready["references"][0]
        assert len(again["references"]) == 2
        assert again["referenceUrls"] == [item for item in urls if item != SHORT_LINK]

    assert transfer_jobs(connector) == [reference_id]
    assert tikhub.asked == [VIDEO_PAGE]


async def test_an_address_in_our_bucket_is_ready_without_any_transfer(
    people: People, bucket: MemoryObjectStore, tikhub: FakeTikHub, connector: InMemoryConnector
) -> None:
    uploaded = bucket.public_url(f"iclip/agent/uploads/{uuid.uuid4()}.mp4")

    task = await drafted(people.creator, [uploaded])

    assert shapes(task) == [(uploaded, None, "ready", None)]
    assert task["referenceUrls"] == [uploaded]
    assert transfer_jobs(connector) == []
    assert tikhub.requests == []


async def test_other_links_stay_plain_links(
    people: People, tikhub: FakeTikHub, connector: InMemoryConnector
) -> None:
    others = [
        "https://www.youtube.com/watch?v=fake",
        "https://www.tiktok.com/@maker",
        "https://nottiktok.com/@maker/video/7000000000000000001",
        "https://tiktok.com.example.net/@maker/video/7000000000000000001",
        "https://www.instagram.com/maker/",
        BRIEF,
    ]

    task = await drafted(people.creator, others)

    assert [item["status"] for item in task["references"]] == ["link"] * len(others)
    assert task["referenceUrls"] == others
    assert transfer_jobs(connector) == []
    assert tikhub.requests == []


async def test_instagram_links_copied_from_the_web_or_the_app_are_queued(
    people: People, connector: InMemoryConnector
) -> None:
    # 地址栏里带账号名的、应用里分享出来的、带查询串的，都认
    links = [
        REEL,
        POST,
        "https://www.instagram.com/maker/reel/Cfake003/",
        "https://www.instagram.com/maker/p/Cfake004/",
        "https://www.instagram.com/share/reel/Bfake005/",
        "https://instagram.com/reels/Cfake006/?igsh=fake",
    ]

    task = await drafted(people.creator, links)

    assert [item["status"] for item in task["references"]] == ["pending"] * len(links)
    assert transfer_jobs(connector) == [item["id"] for item in task["references"]]


async def test_without_tikhub_links_stay_plain_and_retry_is_unconfigured(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    pg_url: str,
    bucket: MemoryObjectStore,
    tikhub: FakeTikHub,
    host: FakeVideoHost,
    connector: InMemoryConnector,
    objects: Objects,
) -> None:
    app = _build(
        engine,
        monkeypatch,
        tikhub_on=False,
        bucket=bucket,
        tikhub=tikhub,
        host=host,
        connector=connector,
        objects=objects,
    )
    assert app.state.tasks.reference_queue is None
    async with people_of(app, pg_url) as people:
        task = await drafted(people.creator, [SHORT_LINK, REEL])
        assert [item["status"] for item in task["references"]] == ["link", "link"]

        response = await retry(people.creator, task["id"], task["references"][0]["id"])

    assert (response.status_code, response.json().get("code")) == (
        409,
        "task_references_unconfigured",
    )
    assert transfer_jobs(connector) == []
    assert tikhub.requests == []


async def test_a_removed_reference_is_deleted_and_a_late_result_is_dropped(
    people: People,
    bucket: MemoryObjectStore,
    tikhub: FakeTikHub,
    host: FakeVideoHost,
    connector: InMemoryConnector,
    queue: TaskReferenceQueue,
    objects: Objects,
) -> None:
    serve_tiktok(tikhub, host, b"tiktok-video")
    task = await drafted(people.creator, [SHORT_LINK, BRIEF])
    reference_id = task["references"][0]["id"]

    kept = await save(people.creator, task["id"], [BRIEF])
    assert shapes(kept) == [(BRIEF, BRIEF, "link", None)]
    # 行已删除：任务不领取，也不调 TikHub
    await queue.run_transfer(reference_id)
    assert tikhub.requests == []

    # 视频已下载、还没写回时把这条删掉：结果丢弃，不报错，也不把删掉的行写回来
    again = await drafted(people.creator, [SHORT_LINK])
    late_id = again["references"][0]["id"]

    async def remove_reference() -> None:
        await save(people.creator, again["id"], [BRIEF])

    objects.before_put = remove_reference
    await queue.run_transfer(late_id)

    assert tikhub.asked == [VIDEO_PAGE]
    assert shapes(await read(people.creator, again["id"])) == [(BRIEF, BRIEF, "link", None)]


def _rejected(tikhub: FakeTikHub, host: FakeVideoHost, monkeypatch: pytest.MonkeyPatch) -> None:
    host.redirects[SHORT_LINK] = VIDEO_PAGE
    tikhub.failures[VIDEO_PAGE] = 400


def _no_balance(tikhub: FakeTikHub, host: FakeVideoHost, monkeypatch: pytest.MonkeyPatch) -> None:
    host.redirects[SHORT_LINK] = VIDEO_PAGE
    tikhub.failures[VIDEO_PAGE] = 402


def _back_home(tikhub: FakeTikHub, host: FakeVideoHost, monkeypatch: pytest.MonkeyPatch) -> None:
    host.redirects[SHORT_LINK] = "https://www.tiktok.com/"


def _declared_too_large(
    tikhub: FakeTikHub, host: FakeVideoHost, monkeypatch: pytest.MonkeyPatch
) -> None:
    host.redirects[SHORT_LINK] = VIDEO_PAGE
    tikhub.tiktok[VIDEO_PAGE] = tiktok_answer([CDN_VIDEO], data_size=str(100 * 1024 * 1024 + 1))
    host.files[CDN_VIDEO] = b"tiktok-video"


def _streamed_too_large(
    tikhub: FakeTikHub, host: FakeVideoHost, monkeypatch: pytest.MonkeyPatch
) -> None:
    # 答复没报大小，下载到一半才超限；上限调小，免得造 100 MB 的数据
    monkeypatch.setattr("iclip.domains.tasks.queue.MAX_REFERENCE_VIDEO_BYTES", 1000)
    host.redirects[SHORT_LINK] = VIDEO_PAGE
    tikhub.tiktok[VIDEO_PAGE] = tiktok_answer([CDN_VIDEO, CDN_DOWN], data_size=None)
    host.files[CDN_VIDEO] = b"x" * 2000
    host.files[CDN_DOWN] = b"x" * 10


def _nothing_downloads(
    tikhub: FakeTikHub, host: FakeVideoHost, monkeypatch: pytest.MonkeyPatch
) -> None:
    host.redirects[SHORT_LINK] = VIDEO_PAGE
    tikhub.tiktok[VIDEO_PAGE] = tiktok_answer([CDN_DOWN, CDN_VIDEO])


@pytest.mark.parametrize(
    ("arrange", "reason", "asked", "fetched"),
    [
        pytest.param(_rejected, DEAD_LINK, [VIDEO_PAGE], [], id="tikhub-400"),
        pytest.param(_no_balance, NO_BALANCE, [VIDEO_PAGE], [], id="tikhub-402"),
        pytest.param(_back_home, DEAD_LINK, [], [], id="short-link-to-home"),
        pytest.param(_declared_too_large, TOO_LARGE, [VIDEO_PAGE], [], id="declared-too-large"),
        pytest.param(
            _streamed_too_large, TOO_LARGE, [VIDEO_PAGE], [CDN_VIDEO], id="streamed-too-large"
        ),
        pytest.param(
            _nothing_downloads,
            DOWNLOAD_FAILED,
            [VIDEO_PAGE],
            [CDN_DOWN, CDN_VIDEO],
            id="all-downloads-fail",
        ),
    ],
)
async def test_a_failed_transfer_is_marked_and_never_called_again(
    arrange: Callable[[FakeTikHub, FakeVideoHost, pytest.MonkeyPatch], None],
    reason: str,
    asked: list[str],
    fetched: list[str],
    people: People,
    tikhub: FakeTikHub,
    host: FakeVideoHost,
    connector: InMemoryConnector,
    queue: TaskReferenceQueue,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    arrange(tikhub, host, monkeypatch)
    task = await drafted(people.creator, [SHORT_LINK])
    reference_id = task["references"][0]["id"]

    await queue.run_transfer(reference_id)

    failed = await read(people.creator, task["id"])
    assert shapes(failed) == [(SHORT_LINK, SHORT_LINK, "failed", reason)]
    assert tikhub.asked == asked
    # 超过上限时不再换下一个地址
    assert [url for url in host.asked if "media.example.test" in url] == fetched

    # 同一个任务再跑一次、再原样保存，都不会再调外部服务
    await queue.run_transfer(reference_id)
    await save(people.creator, task["id"], failed["referenceUrls"])
    assert tikhub.asked == asked
    assert transfer_jobs(connector) == [reference_id]


async def test_stalled_transfers_time_out_without_calling_again(
    people: People,
    tikhub: FakeTikHub,
    host: FakeVideoHost,
    connector: InMemoryConnector,
    queue: TaskReferenceQueue,
    pg_url: str,
) -> None:
    serve_tiktok(tikhub, host, b"tiktok-video")
    requested = await drafted(people.creator, [SHORT_LINK])
    never_started = await drafted(people.creator, [SHORT_LINK])
    fresh = await drafted(people.creator, [SHORT_LINK])
    async with connected(pg_url) as conn:
        # 一条已发出请求后进程中断，一条排进去后任务丢了，一条刚排进去
        await conn.execute(
            text(
                "UPDATE iclip.task_references SET requested_at = now() - interval '31 minutes'"
                " WHERE task_id = :id"
            ),
            {"id": uuid.UUID(requested["id"])},
        )
        await conn.execute(
            text(
                "UPDATE iclip.task_references SET updated_at = now() - interval '61 minutes'"
                " WHERE task_id = :id"
            ),
            {"id": uuid.UUID(never_started["id"])},
        )

    assert await queue.time_out_stalled() == 2

    for task in (requested, never_started):
        assert shapes(await read(people.creator, task["id"])) == [
            (SHORT_LINK, SHORT_LINK, "failed", INTERRUPTED)
        ]
        await queue.run_transfer(task["references"][0]["id"])
    assert shapes(await read(people.creator, fresh["id"]))[0][2] == "pending"
    assert tikhub.requests == []
    assert len(transfer_jobs(connector)) == 3


async def test_a_reference_the_queue_cannot_take_is_failed_and_the_save_succeeds(
    people: People,
    connector: InMemoryConnector,
    tikhub: FakeTikHub,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def queue_down(*args: object, **kwargs: object) -> object:
        raise ConnectionError("queue database unavailable")

    with monkeypatch.context() as patched:
        patched.setattr(connector, "defer_jobs_all", queue_down)
        task = await drafted(people.creator, [SHORT_LINK, BRIEF])

    assert shapes(task) == [
        (SHORT_LINK, SHORT_LINK, "failed", QUEUE_FAILED),
        (BRIEF, BRIEF, "link", None),
    ]
    assert shapes(await read(people.creator, task["id"])) == shapes(task)
    assert tikhub.requests == []


async def test_retrying_a_failed_reference_queues_it_once_for_the_creator_or_producer(
    people: People,
    bucket: MemoryObjectStore,
    tikhub: FakeTikHub,
    host: FakeVideoHost,
    connector: InMemoryConnector,
    queue: TaskReferenceQueue,
) -> None:
    serve_tiktok(tikhub, host, b"tiktok-video")
    tikhub.failures[VIDEO_PAGE] = 402
    task = await producing(people.creator, people.producer, referenceUrls=[SHORT_LINK, BRIEF])
    reference_id, link_id = (item["id"] for item in task["references"])
    await queue.run_transfer(reference_id)
    assert (await read(people.creator, task["id"]))["references"][0]["error"] == NO_BALANCE

    # 旁人看得到但不能重试；单上没有的参考项 404；不是失败状态的 409
    refused = await retry(people.stranger, task["id"], reference_id)
    assert refused.status_code == 403
    missing = await retry(people.producer, task["id"], str(uuid.uuid4()))
    assert missing.status_code == 404
    not_failed = await retry(people.producer, task["id"], link_id)
    assert (not_failed.status_code, not_failed.json()["detail"]) == (409, NOT_FAILED)

    del tikhub.failures[VIDEO_PAGE]
    retried = await retry(people.producer, task["id"], reference_id)
    assert retried.status_code == 200, retried.text
    assert shapes(retried.json()["task"])[0] == (SHORT_LINK, SHORT_LINK, "pending", None)
    assert transfer_jobs(connector) == [reference_id, reference_id]
    # 连点两次：第二次已不是失败状态
    twice = await retry(people.creator, task["id"], reference_id)
    assert (twice.status_code, twice.json()["detail"]) == (409, NOT_FAILED)

    await queue.run_transfer(reference_id)
    done = await read(people.creator, task["id"])
    assert shapes(done)[0] == (stored(bucket, reference_id), SHORT_LINK, "ready", None)
    assert tikhub.asked == [VIDEO_PAGE, VIDEO_PAGE]

    # 别人的草稿：按不存在处理
    draft = await drafted(people.creator, [SHORT_LINK])
    hidden = await retry(people.stranger, draft["id"], draft["references"][0]["id"])
    assert hidden.status_code == 404


async def test_the_producer_replaces_references_without_transferring_kept_ones_again(
    people: People,
    bucket: MemoryObjectStore,
    tikhub: FakeTikHub,
    host: FakeVideoHost,
    connector: InMemoryConnector,
    queue: TaskReferenceQueue,
) -> None:
    serve_tiktok(tikhub, host, b"tiktok-video")
    task = await producing(people.creator, people.producer, referenceUrls=[SHORT_LINK, BRIEF])
    reference_id = task["references"][0]["id"]
    await queue.run_transfer(reference_id)
    ready = stored(bucket, reference_id)
    path = f"{URL}/{task['id']}/references"

    replaced = await people.producer.put(path, json={"referenceUrls": [REEL, ready, REEL]})
    assert replaced.status_code == 200, replaced.text
    changed = replaced.json()["task"]
    assert shapes(changed) == [
        (REEL, REEL, "pending", None),
        (ready, SHORT_LINK, "ready", None),
    ]
    assert changed["references"][1]["id"] == reference_id
    assert transfer_jobs(connector) == [reference_id, changed["references"][0]["id"]]
    assert shapes(await read(people.creator, task["id"])) == shapes(changed)

    refused = await people.creator.put(path, json={"referenceUrls": []})
    assert (refused.status_code, refused.json()["detail"]) == (403, "只有制作人可以修改参考视频")
    malformed = await people.producer.put(path, json={"referenceUrls": ["ftp://example.com/a"]})
    assert malformed.status_code == 422
    assert shapes(await read(people.creator, task["id"])) == shapes(changed)

    cleared = await people.producer.put(path, json={"referenceUrls": []})
    assert cleared.json()["task"]["references"] == []


async def test_instagram_videos_are_transferred_without_a_duration(
    people: People,
    bucket: MemoryObjectStore,
    tikhub: FakeTikHub,
    host: FakeVideoHost,
    queue: TaskReferenceQueue,
) -> None:
    reel, carousel = (f"https://ig.media.example.test/{name}.mp4" for name in ("reel", "post"))
    photo = "https://ig.media.example.test/photo.jpg"
    tikhub.instagram[REEL] = instagram_answer(("video", reel))
    tikhub.instagram[POST] = instagram_answer(("image", photo), ("video", carousel))
    host.files.update({reel: b"reel" * 10, carousel: b"post" * 10})

    task = await drafted(people.creator, [REEL, POST])
    assert [item["status"] for item in task["references"]] == ["pending", "pending"]
    for item in task["references"]:
        await queue.run_transfer(item["id"])

    done = await read(people.creator, task["id"])
    reel_id, post_id = (item["id"] for item in done["references"])
    assert [
        (item["url"], item["sourceUrl"], item["status"], item["sizeBytes"], item["durationMs"])
        for item in done["references"]
    ] == [
        (stored(bucket, reel_id), REEL, "ready", 40, None),
        (stored(bucket, post_id), POST, "ready", 40, None),
    ]
    # 合集里只下视频，不下图片
    assert host.asked == [reel, carousel]
    assert tikhub.asked == [REEL, POST]
    assert tikhub.requests[0].headers["Authorization"] == f"Bearer {TIKHUB_API_KEY}"


async def test_instagram_failures_say_what_went_wrong_and_log_only_key_names(
    people: People, tikhub: FakeTikHub, queue: TaskReferenceQueue
) -> None:
    image, odd, broke = (f"https://www.instagram.com/p/Cfake{n}/" for n in ("10", "11", "12"))
    tikhub.instagram[image] = instagram_answer(("image", "https://ig.media.example.test/photo.jpg"))
    tikhub.instagram[odd] = {
        "code": 200,
        "router": "/api/v1/instagram/v1/fetch_post_by_url_v2",
        "data": {
            "status": True,
            "attempts": "0",
            "data": {"node": {"secret_marker": "should-not-be-logged"}},
        },
    }
    tikhub.failures[broke] = 402
    task = await drafted(people.creator, [image, odd, broke])

    with capture_logs() as logs:
        for item in task["references"]:
            await queue.run_transfer(item["id"])

    assert [item["error"] for item in (await read(people.creator, task["id"]))["references"]] == [
        NOT_A_VIDEO,
        UNPARSED,
        NO_BALANCE,
    ]
    (unparsed,) = [log for log in logs if log["event"] == "TikHub 答复的结构对不上"]
    assert (unparsed["platform"], unparsed["keys"], unparsed["data_keys"]) == (
        "instagram",
        ["code", "data", "router"],
        ["attempts", "data", "status"],
    )
    assert "should-not-be-logged" not in repr(logs)


async def test_a_stalled_age_is_measured_from_the_request(
    people: People, queue: TaskReferenceQueue, pg_url: str
) -> None:
    # 已请求不到 30 分钟的不动，免得把正在下载的标成中断
    task = await drafted(people.creator, [SHORT_LINK])
    async with connected(pg_url) as conn:
        await conn.execute(
            text(
                "UPDATE iclip.task_references SET requested_at = now() - interval '20 minutes',"
                " updated_at = now() - interval '2 hours' WHERE task_id = :id"
            ),
            {"id": uuid.UUID(task["id"])},
        )
    assert await queue.time_out_stalled() == 0
