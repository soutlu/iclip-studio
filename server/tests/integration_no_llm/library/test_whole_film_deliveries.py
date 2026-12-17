from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from tests.helpers.generation import MemoryObjectStore
from tests.helpers.library import at, plant_conversation, plant_whole_film
from tests.helpers.task_deliveries import build_uploads_app, upload_file
from tests.helpers.tasks import People, act, insert_task, people_of, producing

WHOLE_FILMS = "/library/whole-films"
WHOLE_FILM_AUTHORS = "/library/whole-films/authors"
EMPTY = {"items": [], "nextCursor": None, "total": 0}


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


async def plant_delivery_video(
    conn: AsyncConnection, task_id: uuid.UUID, *, file_name: str, delivered: float
) -> uuid.UUID:
    video_id = uuid.uuid4()
    await conn.execute(
        text(
            "INSERT INTO iclip.task_delivery_videos (id, task_id, position, upload_id, url,"
            " file_name, size_bytes, duration_ms, created_at)"
            " VALUES (:id, :task_id, 0, :upload_id, :url, :file_name, 1024, NULL, :at)"
        ),
        {
            "id": video_id,
            "task_id": task_id,
            "upload_id": uuid.uuid4(),
            "url": f"https://oss.example.test/{video_id}.mp4",
            "file_name": file_name,
            "at": at(delivered),
        },
    )
    return video_id


async def listed(client: httpx.AsyncClient, **params: Any) -> tuple[list[str], int | None]:
    response = await client.get(WHOLE_FILMS, params=params)
    assert response.status_code == 200, response.text
    body = response.json()
    return [item["id"] for item in body["items"]], body["total"]


async def test_delivered_videos_are_film_cards_until_the_delivery_is_withdrawn(
    people: People, bucket: MemoryObjectStore
) -> None:
    link_only = await producing(people.creator, people.producer)
    await act(
        people.producer, link_only["id"], "deliver", deliveryUrl="https://drive.example.com/a"
    )
    task = await producing(people.creator, people.producer)
    first = await upload_file(people.producer, bucket, b"first-cut" * 10)
    second = await upload_file(
        people.producer, bucket, b"second-cut", content_type="video/quicktime"
    )
    delivered = await act(
        people.producer,
        task["id"],
        "deliver",
        videos=[
            {"uploadId": first["id"], "fileName": "成片-A.mp4", "durationMs": 15000},
            {"uploadId": second["id"], "fileName": "成片-B.mov"},
        ],
    )
    videos = delivered["deliveryVideos"]
    assert [video["durationMs"] for video in videos] == [15000, None]

    # 同一次交付的视频按上传先后排：后一个的时刻比前一个早 1 微秒
    body = (await people.stranger.get(WHOLE_FILMS)).json()
    assert (body["total"], body["nextCursor"]) == (2, None)
    moments = [datetime.fromisoformat(card.pop("deliveredAt")) for card in body["items"]]
    assert moments == [
        datetime.fromisoformat(delivered["deliveredAt"]) - timedelta(microseconds=position)
        for position in range(2)
    ]
    assert body["items"] == [
        {
            "source": "delivery",
            "id": video["id"],
            "title": delivered["title"],
            "userName": "peter",
            "taskId": task["id"],
            "taskNumber": delivered["number"],
            "url": video["url"],
            "fileName": video["fileName"],
            "sizeBytes": video["sizeBytes"],
            "durationMs": video["durationMs"],
        }
        for video in videos
    ]
    assert (await people.stranger.get(WHOLE_FILM_AUTHORS)).json() == {
        "items": [{"userName": "peter", "count": 2}]
    }

    await act(people.producer, task["id"], "withdraw-delivery")
    assert (await people.stranger.get(WHOLE_FILMS)).json() == EMPTY
    assert (await people.stranger.get(WHOLE_FILM_AUTHORS)).json() == {"items": []}


async def test_export_and_delivery_cards_interleave_page_and_filter_together(
    people: People, engine: AsyncEngine
) -> None:
    carol, peter = uuid.UUID(people.creator_id), uuid.UUID(people.producer_id)
    spring, skate = uuid.uuid4(), uuid.uuid4()
    async with engine.begin() as conn:
        await plant_conversation(conn, spring, owner=carol, title="春夏凉鞋合集", created=0)
        await plant_conversation(conn, skate, owner=peter, title="滑板街拍", created=0)
        await plant_whole_film(conn, uuid.uuid4(), spring, owner=carol, finished=10)
        await plant_whole_film(conn, uuid.uuid4(), spring, owner=carol, finished=40)
        await plant_whole_film(conn, uuid.uuid4(), skate, owner=peter, finished=30)
        bag, tote, unfinished = [
            await insert_task(conn, creator=carol, producer=peter, status=status, title=title)
            for status, title in (
                ("delivered", "通勤包需求单"),
                ("delivered", "托特包需求单"),
                ("producing", "凉鞋需求单"),
            )
        ]
        loafer = await plant_delivery_video(conn, bag, file_name="凉鞋-A.mp4", delivered=50)
        commute = await plant_delivery_video(conn, tote, file_name="通勤-B.mp4", delivered=20)
        await plant_delivery_video(conn, unfinished, file_name="凉鞋-C.mp4", delivered=60)

    newest_first = [str(card) for card in (loafer, spring, skate, commute)]
    client = people.stranger
    assert await listed(client) == (newest_first, 4)

    seen: list[str] = []
    totals: list[int | None] = []
    cursor: str | None = None
    while True:
        params = {"limit": 1} if cursor is None else {"limit": 1, "cursor": cursor}
        page = (await client.get(WHOLE_FILMS, params=params)).json()
        seen += [item["id"] for item in page["items"]]
        totals.append(page["total"])
        cursor = page["nextCursor"]
        if cursor is None:
            break
    assert seen == newest_first
    assert totals == [4, None, None, None, None]

    assert await listed(client, userName="peter") == (
        [str(loafer), str(skate), str(commute)],
        3,
    )
    assert await listed(client, userName="carol") == ([str(spring)], 1)
    assert await listed(client, since=at(25).isoformat(), until=at(55).isoformat()) == (
        [str(loafer), str(spring), str(skate)],
        3,
    )
    # 交付卡按需求单标题或文件名命中，导出卡只按标题
    assert await listed(client, q="凉鞋") == ([str(loafer), str(spring)], 2)
    assert await listed(client, q="通勤") == ([str(loafer), str(commute)], 2)
    assert await listed(client, q="托特") == ([str(commute)], 1)
    assert (await client.get(WHOLE_FILM_AUTHORS)).json() == {
        "items": [{"userName": "peter", "count": 3}, {"userName": "carol", "count": 1}]
    }
