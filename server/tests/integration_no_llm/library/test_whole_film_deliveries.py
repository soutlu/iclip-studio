from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.helpers.generation import MemoryObjectStore
from tests.helpers.library import at, plant_conversation, plant_delivery, plant_whole_film
from tests.helpers.task_deliveries import build_uploads_app, replace_video_with_link
from tests.helpers.tasks import (
    People,
    act,
    deliver_video,
    delivered,
    insert_task,
    people_of,
    producing,
)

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


async def listed(
    client: httpx.AsyncClient, **params: Any
) -> tuple[list[tuple[str, int]], int | None]:
    response = await client.get(WHOLE_FILMS, params=params)
    assert response.status_code == 200, response.text
    body = response.json()
    return [(item["taskId"], item["version"]) for item in body["items"]], body["total"]


async def test_a_film_appears_once_a_version_with_video_is_accepted(
    people: People, bucket: MemoryObjectStore, pg_url: str
) -> None:
    link_only = await delivered(people.creator, people.producer, bucket)
    await replace_video_with_link(
        pg_url, link_only["deliveries"][0]["id"], "https://drive.example.com/a"
    )
    await act(people.creator, link_only["id"], "accept")

    task = await producing(people.creator, people.producer)
    await deliver_video(people.producer, bucket, task["id"], "成片-A.mp4")
    await act(people.creator, task["id"], "request-changes", feedback="换个背景")
    await deliver_video(people.producer, bucket, task["id"], "成片-B.mp4")
    await act(people.producer, task["id"], "withdraw-delivery")
    await deliver_video(people.producer, bucket, task["id"], "成片-C.mp4", durationMs=15000)
    assert (await people.stranger.get(WHOLE_FILMS)).json() == EMPTY

    accepted = await act(people.creator, task["id"], "accept")
    last = accepted["deliveries"][-1]
    assert (await people.stranger.get(WHOLE_FILMS)).json() == {
        "items": [
            {
                "taskId": task["id"],
                "taskNumber": task["number"],
                "title": task["title"],
                "deliveryId": last["id"],
                "version": 3,
                "url": last["video"]["url"],
                "fileName": last["video"]["fileName"],
                "sizeBytes": last["video"]["sizeBytes"],
                "durationMs": 15000,
                "deliveredAt": last["deliveredAt"],
                "userName": "peter",
                "performance": None,
            }
        ],
        "nextCursor": None,
        "total": 1,
    }


async def test_films_take_the_last_accepted_version_then_page_and_filter(
    people: People, engine: AsyncEngine
) -> None:
    carol, peter = uuid.UUID(people.creator_id), uuid.UUID(people.producer_id)
    exported = uuid.uuid4()
    async with engine.begin() as conn:
        await plant_conversation(conn, exported, owner=carol, title="凉鞋合集", created=0)
        await plant_whole_film(conn, uuid.uuid4(), exported, owner=carol, finished=70)
        bag, tote, sandal, pending = [
            await insert_task(conn, creator=carol, producer=peter, status=status, title=title)
            for status, title in (
                ("delivered", "通勤包需求单"),
                ("producing", "托特包需求单"),
                ("accepted", "凉鞋需求单"),
                ("delivered", "待验收需求单"),
            )
        ]
        # 通勤包：两版都验收过，后面还有待验收的一版；版本之间的时刻、交付人、文件名都不同
        await plant_delivery(conn, bag, producer=carol, delivered=5, file_name="旧版-A.mp4")
        await plant_delivery(
            conn, bag, version=2, producer=peter, delivered=50, file_name="凉鞋-B.mp4"
        )
        await plant_delivery(
            conn, bag, version=3, producer=carol, delivered=90, file_name="新版-C.mp4", outcome=None
        )
        await plant_delivery(conn, tote, producer=peter, delivered=20, file_name="通勤-A.mp4")
        await plant_delivery(
            conn, tote, version=2, producer=peter, delivered=60, outcome="changes_requested"
        )
        await plant_delivery(conn, sandal, producer=carol, delivered=30)
        await plant_delivery(conn, pending, producer=peter, delivered=80, outcome=None)

    in_bag, in_tote, in_sandal = (str(bag), 2), (str(tote), 1), (str(sandal), 1)
    client = people.stranger
    assert await listed(client) == ([in_bag, in_sandal, in_tote], 3)

    first = (await client.get(WHOLE_FILMS, params={"limit": 2})).json()
    rest = (
        await client.get(WHOLE_FILMS, params={"limit": 2, "cursor": first["nextCursor"]})
    ).json()
    assert [item["taskId"] for item in first["items"]] == [str(bag), str(sandal)]
    assert [item["taskId"] for item in rest["items"]] == [str(tote)]
    assert (first["total"], rest["total"], rest["nextCursor"]) == (3, None, None)

    assert await listed(client, userName="peter") == ([in_bag, in_tote], 2)
    assert await listed(client, userName="carol") == ([in_sandal], 1)
    assert await listed(client, since=at(20).isoformat(), until=at(50).isoformat()) == (
        [in_sandal, in_tote],
        2,
    )
    assert await listed(client, q="凉鞋") == ([in_bag, in_sandal], 2)
    assert await listed(client, q="通勤") == ([in_bag, in_tote], 2)
    assert await listed(client, q="旧版") == ([], 0)
    assert (await client.get(WHOLE_FILM_AUTHORS)).json() == {
        "items": [{"userName": "peter", "count": 2}, {"userName": "carol", "count": 1}]
    }
