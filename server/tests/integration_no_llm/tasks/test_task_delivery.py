from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.helpers.generation import MemoryObjectStore
from tests.helpers.task_deliveries import build_uploads_app, upload_file
from tests.helpers.tasks import URL, People, act, people_of, producing

NOTHING = "请上传视频或填写交付链接"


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


async def _deliver(client: httpx.AsyncClient, task_id: str, body: dict[str, Any]) -> httpx.Response:
    return await client.post(f"{URL}/{task_id}/deliver", json=body)


async def _video_rows(engine: AsyncEngine, task_id: str) -> int:
    async with engine.connect() as conn:
        return int(
            (
                await conn.execute(
                    text("SELECT count(*) FROM iclip.task_delivery_videos WHERE task_id = :id"),
                    {"id": task_id},
                )
            ).scalar_one()
        )


async def test_delivered_videos_are_read_back_in_detail_and_lists(
    people: People, bucket: MemoryObjectStore
) -> None:
    task = await producing(people.creator, people.producer)
    first = await upload_file(people.producer, bucket, b"first-cut" * 10)
    second = await upload_file(
        people.producer, bucket, b"second-cut", content_type="video/quicktime"
    )

    response = await _deliver(
        people.producer,
        task["id"],
        {
            "videos": [
                {"uploadId": first["id"], "fileName": "  成片-A.mp4 ", "durationMs": 15000},
                {"uploadId": second["id"], "fileName": "成片-B.MOV"},
            ],
            "deliveryUrl": "https://drive.example.com/final",
        },
    )
    assert response.status_code == 200, response.text
    delivered = response.json()["task"]
    assert (delivered["status"], delivered["deliveryUrl"]) == (
        "delivered",
        "https://drive.example.com/final",
    )
    videos = delivered["deliveryVideos"]
    # 文件名由标题生成：多个视频按顺序加序号，扩展名各取各的并转小写
    title = delivered["title"]
    assert [
        (video["url"], video["fileName"], video["sizeBytes"], video["durationMs"])
        for video in videos
    ] == [
        (first["url"], f"{title}_1.mp4", 90, 15000),
        (second["url"], f"{title}_2.mov", 10, None),
    ]
    assert len({video["id"] for video in videos}) == 2

    detail = await people.creator.get(f"{URL}/{task['id']}")
    assert detail.json()["task"]["deliveryVideos"] == videos
    listed = await people.creator.get(URL, params={"scope": "deliveries"})
    assert [item["deliveryVideos"] for item in listed.json()["items"]] == [videos]
    by_ids = await people.stranger.get(URL, params={"ids": [task["id"]]})
    assert by_ids.json()["items"][0]["deliveryVideos"] == videos


async def test_link_only_delivery_has_no_videos(people: People) -> None:
    task = await producing(people.creator, people.producer)
    delivered = await act(
        people.producer, task["id"], "deliver", deliveryUrl="https://drive.example.com/only"
    )
    assert (delivered["status"], delivered["deliveryVideos"]) == ("delivered", [])


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({}, id="empty"),
        pytest.param({"videos": [], "deliveryUrl": "   "}, id="blank-link"),
    ],
)
async def test_nothing_to_deliver_is_rejected(people: People, body: dict[str, Any]) -> None:
    task = await producing(people.creator, people.producer)
    response = await _deliver(people.producer, task["id"], body)
    assert (response.status_code, response.json()["detail"]) == (422, NOTHING)
    detail = await people.producer.get(f"{URL}/{task['id']}")
    assert detail.json()["task"]["status"] == "producing"


async def test_only_own_video_uploads_can_be_delivered(
    people: People, bucket: MemoryObjectStore, engine: AsyncEngine
) -> None:
    task = await producing(people.creator, people.producer)
    mine = await upload_file(people.producer, bucket, b"mine")
    theirs = await upload_file(people.stranger, bucket, b"theirs")
    image = await upload_file(
        people.producer, bucket, b"image", content_type="image/png", ext="png"
    )
    for unusable in (theirs["id"], image["id"], str(uuid.uuid4())):
        response = await _deliver(
            people.producer,
            task["id"],
            {
                "videos": [
                    {"uploadId": mine["id"], "fileName": "a.mp4"},
                    {"uploadId": unusable, "fileName": "b.mp4"},
                ],
                "deliveryUrl": "https://drive.example.com/x",
            },
        )
        assert (response.status_code, response.json()["detail"]) == (
            422,
            "第 2 个视频须为本人上传的视频",
        )
    detail = (await people.producer.get(f"{URL}/{task['id']}")).json()["task"]
    assert (detail["status"], detail["deliveryUrl"]) == ("producing", None)
    assert await _video_rows(engine, task["id"]) == 0


async def test_withdrawing_a_delivery_clears_videos_and_link(
    people: People, bucket: MemoryObjectStore, engine: AsyncEngine
) -> None:
    task = await producing(people.creator, people.producer)
    upload = await upload_file(people.producer, bucket, b"cut")
    delivered = await act(
        people.producer,
        task["id"],
        "deliver",
        videos=[{"uploadId": upload["id"], "fileName": "cut.mp4"}],
        deliveryUrl="https://drive.example.com/cut",
    )
    assert len(delivered["deliveryVideos"]) == 1

    reopened = await act(people.producer, task["id"], "withdraw-delivery")
    assert (reopened["status"], reopened["deliveryUrl"], reopened["deliveryVideos"]) == (
        "producing",
        None,
        [],
    )
    assert await _video_rows(engine, task["id"]) == 0

    # 撤回后只交视频、不填链接：同一个上传可以再交付，记成一条新的交付视频
    again = await act(
        people.producer,
        task["id"],
        "deliver",
        videos=[{"uploadId": upload["id"], "fileName": "cut-2.mp4"}],
    )
    assert (again["status"], again["deliveryUrl"]) == ("delivered", None)
    # 只有一个视频时不加序号
    assert [video["fileName"] for video in again["deliveryVideos"]] == [f"{again['title']}.mp4"]
    assert again["deliveryVideos"][0]["id"] != delivered["deliveryVideos"][0]["id"]


async def test_without_object_store_only_links_are_delivered(app: FastAPI, pg_url: str) -> None:
    async with people_of(app, pg_url) as people:
        task = await producing(people.creator, people.producer)
        refused = await _deliver(
            people.producer,
            task["id"],
            {"videos": [{"uploadId": str(uuid.uuid4()), "fileName": "a.mp4"}]},
        )
        assert (refused.status_code, refused.json()["code"]) == (
            409,
            "delivery_uploads_unconfigured",
        )
        delivered = await act(
            people.producer, task["id"], "deliver", deliveryUrl="https://drive.example.com/a"
        )
        assert delivered["status"] == "delivered"
