from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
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


async def plant_delivery(
    conn: AsyncConnection,
    task_id: uuid.UUID,
    *,
    version: int,
    producer: uuid.UUID,
    file_name: str,
    delivered: float,
    outcome: str | None = None,
) -> uuid.UUID:
    delivery_id = uuid.uuid4()
    await conn.execute(
        text(
            "INSERT INTO iclip.task_deliveries (id, task_id, version, producer_user_id,"
            " delivered_at, upload_id, video_url, file_name, size_bytes, outcome)"
            " VALUES (:id, :task_id, :version, :producer, :at, :upload_id, :url, :file_name,"
            " 1024, :outcome)"
        ),
        {
            "id": delivery_id,
            "task_id": task_id,
            "version": version,
            "producer": producer,
            "at": at(delivered),
            "upload_id": uuid.uuid4(),
            "url": f"https://oss.example.test/{delivery_id}.mp4",
            "file_name": file_name,
            "outcome": outcome,
        },
    )
    return delivery_id


async def listed(client: httpx.AsyncClient, **params: Any) -> tuple[list[str], int | None]:
    response = await client.get(WHOLE_FILMS, params=params)
    assert response.status_code == 200, response.text
    body = response.json()
    return [item["id"] for item in body["items"]], body["total"]


async def _deliver_video(
    people: People, bucket: MemoryObjectStore, task_id: str, name: str, **extra: Any
) -> dict[str, Any]:
    upload = await upload_file(people.producer, bucket, f"cut-{uuid.uuid4()}".encode())
    return await act(
        people.producer,
        task_id,
        "deliver",
        video={"uploadId": upload["id"], "fileName": name, **extra},
    )


def _version_of(delivery: dict[str, Any]) -> dict[str, Any]:
    """需求单里的一版在成片卡里的样子。"""

    video = delivery["video"]
    return {
        "deliveryId": delivery["id"],
        "version": delivery["version"],
        "url": video["url"],
        "fileName": video["fileName"],
        "sizeBytes": video["sizeBytes"],
        "durationMs": video["durationMs"],
        "deliveredAt": delivery["deliveredAt"],
        "userName": delivery["producer"]["name"],
        "outcome": delivery["outcome"],
    }


async def _only_card(client: httpx.AsyncClient) -> dict[str, Any]:
    body = (await client.get(WHOLE_FILMS)).json()
    assert (body["total"], body["nextCursor"], len(body["items"])) == (1, None, 1)
    return body["items"][0]


async def test_one_card_per_task_follows_its_versions(
    people: People, bucket: MemoryObjectStore
) -> None:
    link_only = await producing(people.creator, people.producer)
    await act(
        people.producer, link_only["id"], "deliver", deliveryUrl="https://drive.example.com/a"
    )
    withdrawn_only = await producing(people.creator, people.producer)
    await _deliver_video(people, bucket, withdrawn_only["id"], "撤回.mp4")
    await act(people.producer, withdrawn_only["id"], "withdraw-delivery")
    # 只有链接或只有撤回的版本，都不出卡
    assert (await people.stranger.get(WHOLE_FILMS)).json() == EMPTY

    task = await producing(people.creator, people.producer)
    await _deliver_video(people, bucket, task["id"], "成片-A.mp4", durationMs=15000)
    sent_back = await act(people.creator, task["id"], "request-changes", feedback="换个背景")
    # 被提意见回到进行中，卡还在
    card = await _only_card(people.stranger)
    v1 = _version_of(sent_back["deliveries"][0])
    assert card == {
        "source": "delivery",
        "id": task["id"],
        "taskId": task["id"],
        "taskNumber": task["number"],
        "title": task["title"],
        "userName": "peter",
        "face": v1,
        "versions": [v1],
    }

    await _deliver_video(people, bucket, task["id"], "成片-B.mov")
    reopened = await act(people.producer, task["id"], "withdraw-delivery")
    third = await _deliver_video(people, bucket, task["id"], "成片-C.mp4")
    accepted = await act(people.creator, task["id"], "accept")
    assert [item["outcome"] for item in reopened["deliveries"]] == [
        "changes_requested",
        "withdrawn",
    ]
    assert third["status"] == "delivered"

    # 验收后卡还在；撤回的 V2 不出现；新的在前，face 是最新一版
    card = await _only_card(people.stranger)
    v3 = _version_of(accepted["deliveries"][2])
    assert v3["outcome"] == "accepted"
    assert (card["face"], card["versions"]) == (v3, [v3, v1])
    assert (await people.stranger.get(WHOLE_FILM_AUTHORS)).json() == {
        "items": [{"userName": "peter", "count": 1}]
    }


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
        bag, tote, withdrawn = [
            await insert_task(conn, creator=carol, producer=peter, status=status, title=title)
            for status, title in (
                ("accepted", "通勤包需求单"),
                ("delivered", "托特包需求单"),
                ("producing", "凉鞋需求单"),
            )
        ]
        await plant_delivery(
            conn,
            bag,
            version=1,
            producer=peter,
            file_name="凉鞋-A.mp4",
            delivered=50,
            outcome="accepted",
        )
        # 托特包两版：卡的时刻、作者与文件名都取最新一版
        await plant_delivery(
            conn,
            tote,
            version=1,
            producer=carol,
            file_name="旧版-B.mp4",
            delivered=5,
            outcome="changes_requested",
        )
        await plant_delivery(
            conn, tote, version=2, producer=peter, file_name="通勤-B.mp4", delivered=20
        )
        await plant_delivery(
            conn,
            withdrawn,
            version=1,
            producer=peter,
            file_name="凉鞋-C.mp4",
            delivered=60,
            outcome="withdrawn",
        )

    newest_first = [str(card) for card in (bag, spring, skate, tote)]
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

    assert await listed(client, userName="peter") == ([str(bag), str(skate), str(tote)], 3)
    assert await listed(client, userName="carol") == ([str(spring)], 1)
    assert await listed(client, since=at(15).isoformat(), until=at(45).isoformat()) == (
        [str(spring), str(skate), str(tote)],
        3,
    )
    # 交付卡按需求单标题或最新一版的文件名命中，导出卡只按标题
    assert await listed(client, q="凉鞋") == ([str(bag), str(spring)], 2)
    assert await listed(client, q="通勤") == ([str(bag), str(tote)], 2)
    assert await listed(client, q="托特") == ([str(tote)], 1)
    assert await listed(client, q="旧版") == ([], 0)
    assert (await client.get(WHOLE_FILM_AUTHORS)).json() == {
        "items": [{"userName": "peter", "count": 3}, {"userName": "carol", "count": 1}]
    }
