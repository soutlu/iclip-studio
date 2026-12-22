from __future__ import annotations

import uuid
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from tests.helpers.auth import login_as_editor
from tests.helpers.library import at, plant_delivery, plant_publication
from tests.helpers.references import plant_user
from tests.helpers.tasks import insert_task

WHOLE_FILMS = "/library/whole-films"
HIT_CASES = "/library/hit-cases"
HIT_CASE_AUTHORS = "/library/hit-cases/authors"


async def plant_film(
    conn: AsyncConnection,
    title: str,
    *,
    producer: uuid.UUID,
    delivered: float = 0,
    file_name: str = "cut.mp4",
) -> uuid.UUID:
    """一张已验收的需求单与它的成片，交回交付版本 id。"""

    task = await insert_task(
        conn, creator=producer, producer=producer, status="accepted", title=title
    )
    return await plant_delivery(
        conn, task, producer=producer, delivered=delivered, file_name=file_name
    )


async def plant_history(
    conn: AsyncConnection, channel: str, *, count: int, views: int, start: float
) -> None:
    """频道上的 ``count`` 条发布，从 ``start`` 起每分钟一条，播放都是 ``views``。"""

    for index in range(count):
        await plant_publication(
            conn,
            uuid.uuid4(),
            published=start + index,
            channel=channel,
            snapshots=[{"views": views}],
        )


async def titles(client: httpx.AsyncClient, **params: Any) -> list[str]:
    response = await client.get(HIT_CASES, params=params)
    assert response.status_code == 200, response.text
    return [item["title"] for item in response.json()["items"]]


async def test_performance_compares_only_with_earlier_videos_of_the_same_channel(
    client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    await login_as_editor(client, pg_url, username="viewer")
    maya = await plant_user(engine, "maya")
    async with engine.begin() as conn:
        # 主频道：较早的 5 条播放很高，但只取最近 20 条；另有一条没有播放数据，不占名额
        await plant_history(conn, "main", count=5, views=9_000_000, start=-300)
        await plant_history(conn, "main", count=20, views=2_000, start=-200)
        await plant_publication(
            conn, uuid.uuid4(), published=-10, channel="main", snapshots=[{"reactions": 3}]
        )
        steady = await plant_film(conn, "主频道成片", producer=maya)
        # 最新一份快照没有播放，取前一份的
        await plant_publication(
            conn,
            steady,
            published=0,
            channel="main",
            snapshots=[{"views": 4_000}, {"views": 9_000}, {"reactions": 80}],
        )
        await plant_history(conn, "main", count=30, views=1, start=1)

        # 小频道此前只有 9 条，别的频道不补进来
        await plant_history(conn, "small", count=9, views=2_000, start=-200)
        few = await plant_film(conn, "小频道成片", producer=maya)
        await plant_publication(
            conn, few, published=0, channel="small", snapshots=[{"views": 9_000}]
        )

        waiting = await plant_film(conn, "尚无数据", producer=maya)
        await plant_publication(conn, waiting, published=0, channel="main")
        await plant_film(conn, "未发布", producer=maya)

    items = (await client.get(WHOLE_FILMS)).json()["items"]
    assert {item["title"]: item["performance"] for item in items} == {
        "主频道成片": {"views": 9_000, "multiple": 4.5},
        "小频道成片": {"views": 9_000, "multiple": None},
        "尚无数据": None,
        "未发布": None,
    }
    assert await titles(client) == []


async def test_hit_cases_list_qualified_films_by_multiple_and_filter_like_films(
    client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    await login_as_editor(client, pg_url, username="viewer")
    maya, rex = await plant_user(engine, "maya"), await plant_user(engine, "rex")
    async with engine.begin() as conn:
        await plant_history(conn, "steady", count=10, views=2_000, start=-200)
        # 频道、播放、交付人、交付时刻、文件名
        films: list[tuple[str, str | None, int, uuid.UUID, float, str]] = [
            ("六倍低播放", "steady", 12_000, maya, 10, "夏季-A.mp4"),
            ("八倍", "steady", 16_000, rex, 20, "cut.mp4"),
            ("无倍数低播放", None, 100_000, maya, 30, "cut.mp4"),
            ("无倍数高播放", None, 150_000, maya, 40, "cut.mp4"),
            ("四倍", "steady", 8_000, maya, 50, "夏季-B.mp4"),
            ("无倍数未达标", None, 99_999, rex, 60, "cut.mp4"),
        ]
        for title, channel, views, producer, delivered, file_name in films:
            delivery = await plant_film(
                conn, title, producer=producer, delivered=delivered, file_name=file_name
            )
            await plant_publication(
                conn, delivery, published=0, channel=channel, snapshots=[{"views": views}]
            )
        await plant_history(conn, "busy", count=10, views=5_000, start=-200)
        busy = await plant_film(conn, "六倍高播放", producer=maya, delivered=70)
        await plant_publication(
            conn, busy, published=0, channel="busy", snapshots=[{"views": 30_000}]
        )
        await plant_film(conn, "未发布", producer=maya, delivered=80)

    body = (await client.get(HIT_CASES)).json()
    assert [(item["title"], item["performance"]) for item in body["items"]] == [
        ("八倍", {"views": 16_000, "multiple": 8.0}),
        ("六倍高播放", {"views": 30_000, "multiple": 6.0}),
        ("六倍低播放", {"views": 12_000, "multiple": 6.0}),
        ("无倍数高播放", {"views": 150_000, "multiple": None}),
        ("无倍数低播放", {"views": 100_000, "multiple": None}),
    ]
    films_of = {item["title"]: item for item in (await client.get(WHOLE_FILMS)).json()["items"]}
    assert all(films_of[item["title"]] == item for item in body["items"])

    assert await titles(client, userName="rex") == ["八倍"]
    assert await titles(client, since=at(20).isoformat(), until=at(40).isoformat()) == [
        "八倍",
        "无倍数低播放",
    ]
    assert await titles(client, q="六倍") == ["六倍高播放", "六倍低播放"]
    assert await titles(client, q="夏季") == ["六倍低播放"]
    assert (await client.get(HIT_CASE_AUTHORS)).json() == {
        "items": [{"userName": "maya", "count": 4}, {"userName": "rex", "count": 1}]
    }
