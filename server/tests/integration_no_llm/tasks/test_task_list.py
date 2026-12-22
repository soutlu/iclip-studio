from __future__ import annotations

import uuid
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.config import CatalogStyleSection
from iclip.domains.tasks.repository import TaskCursor, TaskFilter
from iclip.domains.tasks.schemas import TaskScope, TaskSort
from tests.helpers.app import OBJECT_STORE_KEYS, TEST_OBJECT_STORE, make_runtime_config
from tests.helpers.catalog import CATALOG_STYLE_URL, FakeCatalogStyle, style_found
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.runtime_backed import build_backed_app
from tests.helpers.tasks import (
    STYLE_NO,
    URL,
    People,
    act,
    deliver_video,
    delivered,
    drafted,
    future,
    submitted,
    task_repository,
)


@pytest.fixture
async def app(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    bucket: MemoryObjectStore,
) -> FastAPI:
    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    catalog = FakeCatalogStyle(
        styles={
            "A1001": style_found(
                "A1001",
                {"id": 2, "brandName": "Example Brand"},
                {"code": "EXC", "name": "Example Comfort"},
            ),
            "B2002": style_found("B2002", {"id": 7, "brandName": "Other Brand"}, None),
            # 商品库里有、但没有品牌与 CT 的款号
            **{
                style_no: style_found(style_no, None, None)
                for style_no in ("C3003", "AB_1", "ABX1", STYLE_NO)
            },
        }
    )
    config = make_runtime_config(object_store=TEST_OBJECT_STORE).model_copy(
        update={"catalog_style": CatalogStyleSection(url=CATALOG_STYLE_URL)}
    )
    return build_backed_app(
        config,
        engine=engine,
        object_store=bucket,
        catalog_style_transport=httpx.MockTransport(catalog),
    )


def _products(*style_nos: str) -> list[dict[str, str]]:
    return [{"styleNo": style_no, "color": "BLACK"} for style_no in style_nos]


@dataclass(frozen=True)
class Board:
    people: People
    ids: dict[str, str]
    numbers: dict[str, int]


async def _board(people: People, bucket: MemoryObjectStore) -> Board:
    """carol 视角下的一组单：

    - ``boots``：carol 待认领，两款（A1001 品牌 2 / CT EXC，C3003 没有品牌与 CT），5 天后
    - ``carol_draft``：carol 的草稿，B2002，没填日期
    - ``sam_producing``：sam 提的 B2002（品牌 7），peter 已认领，3 天后
    - ``sam_queue``：sam 待认领，款号 AB_1，5 天后
    - ``sam_claimed``：sam 提的 ABX1，自己认领，10 天后
    - ``carol_delivered``：carol 提的 C3003，peter 已交付，3 天后
    - ``sam_draft``：sam 的草稿 ZZ9
    """

    tasks: dict[str, dict[str, Any]] = {}
    tasks["boots"] = await submitted(
        people.creator, products=_products("A1001", "C3003"), deadline=future(5).isoformat()
    )
    tasks["carol_draft"] = await drafted(people.creator, products=_products("B2002"), deadline=None)
    sam_producing = await submitted(
        people.stranger, products=_products("B2002"), deadline=future(3).isoformat()
    )
    tasks["sam_producing"] = await act(people.producer, sam_producing["id"], "claim")
    tasks["sam_queue"] = await submitted(
        people.stranger, products=_products("ab_1"), deadline=future(5).isoformat()
    )
    sam_claimed = await submitted(
        people.stranger, products=_products("ABX1"), deadline=future(10).isoformat()
    )
    tasks["sam_claimed"] = await act(people.stranger, sam_claimed["id"], "claim")
    carol_delivered = await submitted(
        people.creator, products=_products("C3003"), deadline=future(3).isoformat()
    )
    await act(people.producer, carol_delivered["id"], "claim")
    tasks["carol_delivered"] = await deliver_video(people.producer, bucket, carol_delivered["id"])
    tasks["sam_draft"] = await drafted(people.stranger, products=_products("ZZ9"))
    return Board(
        people=people,
        ids={name: task["id"] for name, task in tasks.items()},
        numbers={name: task["number"] for name, task in tasks.items()},
    )


@pytest.fixture
async def board(people: People, bucket: MemoryObjectStore) -> Board:
    return await _board(people, bucket)


async def _names(board: Board, client: httpx.AsyncClient, **params: Any) -> list[str]:
    response = await client.get(URL, params=params)
    assert response.status_code == 200, response.text
    by_id = {task_id: name for name, task_id in board.ids.items()}
    return [by_id[item["id"]] for item in response.json()["items"]]


async def test_scopes_and_counts(board: Board) -> None:
    carol, peter = board.people.creator, board.people.producer
    expected = {
        "all": [
            "carol_delivered",
            "sam_claimed",
            "sam_queue",
            "sam_producing",
            "boots",
        ],
        "mine": ["carol_delivered", "boots"],
        "claimed": [],
        "queue": ["sam_queue", "boots"],
        "drafts": ["carol_draft"],
        "deliveries": ["carol_delivered"],
        "todo": ["carol_delivered"],
        "accepted": [],
        "published": [],
    }
    for scope, names in expected.items():
        assert await _names(board, carol, scope=scope) == names, scope
    assert await _names(board, carol) == expected["all"]
    assert await _names(board, peter, scope="claimed") == ["carol_delivered", "sam_producing"]
    assert await _names(board, peter, scope="queue") == ["sam_queue", "boots"]

    counts = (await carol.get(f"{URL}/counts")).json()
    assert counts == {name: len(names) for name, names in expected.items()}
    # 计数不受筛选影响
    assert (await carol.get(f"{URL}/counts", params={"q": "A1001"})).json() == counts
    assert (await peter.get(f"{URL}/counts")).json() == {
        "all": 5,
        "mine": 0,
        "claimed": 2,
        "queue": 2,
        "drafts": 0,
        "deliveries": 0,
        "todo": 1,
        "accepted": 0,
        "published": 0,
    }


async def test_my_deliveries_hold_only_tasks_awaiting_acceptance(
    people: People, bucket: MemoryObjectStore
) -> None:
    carol = people.creator
    names: dict[str, str] = {}
    for name in ("waiting", "accepted", "sent_back"):
        names[(await delivered(carol, people.producer, bucket))["id"]] = name
    by_name = {name: task_id for task_id, name in names.items()}
    await act(carol, by_name["accepted"], "accept")
    await act(carol, by_name["sent_back"], "request-changes", feedback="换个背景")

    async def listed(**params: Any) -> list[str]:
        response = await carol.get(URL, params=params)
        assert response.status_code == 200, response.text
        return [names[item["id"]] for item in response.json()["items"]]

    assert await listed(scope="deliveries") == ["waiting"]
    assert await listed(scope="accepted") == ["accepted"]
    counts = (await carol.get(f"{URL}/counts")).json()
    assert (counts["deliveries"], counts["accepted"]) == (1, 1)
    assert await listed(scope="mine", status="producing") == ["sent_back"]


async def test_accepted_dates_follow_the_business_day(
    people: People, bucket: MemoryObjectStore, engine: AsyncEngine
) -> None:
    carol = people.creator
    # UTC+8 的 12/09 是 UTC 12/08 16:00 到 12/09 16:00
    resolved = {
        "day_before": ("accept", datetime(2026, 12, 8, 15, 59, 59, tzinfo=UTC)),
        "first_second": ("accept", datetime(2026, 12, 8, 16, tzinfo=UTC)),
        "last_second": ("accept", datetime(2026, 12, 9, 15, 59, 59, tzinfo=UTC)),
        "sent_back": ("request-changes", datetime(2026, 12, 9, tzinfo=UTC)),
    }
    names: dict[str, str] = {}
    for name, (action, moment) in resolved.items():
        task = await delivered(carol, people.producer, bucket)
        names[task["id"]] = name
        body = {"feedback": "换个背景"} if action == "request-changes" else {}
        await act(carol, task["id"], action, **body)
        async with engine.begin() as conn:
            await conn.execute(
                text("UPDATE iclip.task_deliveries SET resolved_at = :at WHERE task_id = :task"),
                {"at": moment, "task": task["id"]},
            )
    names[(await delivered(carol, people.producer, bucket))["id"]] = "waiting"

    async def listed(**params: Any) -> list[str]:
        response = await carol.get(URL, params=params)
        assert response.status_code == 200, response.text
        options = (await carol.get(f"{URL}/filter-options", params=params)).json()
        items = response.json()["items"]
        assert options["total"] == len(items)
        return [names[item["id"]] for item in items]

    day = "2026-12-09"
    assert await listed(acceptedFrom=day, acceptedTo=day) == ["last_second", "first_second"]
    assert await listed(acceptedTo="2026-12-08") == ["day_before"]
    assert await listed(acceptedFrom="2026-12-08") == ["last_second", "first_second", "day_before"]
    assert await listed(acceptedFrom="2026-12-10") == []

    for refused in ({"acceptedFrom": "12/09"}, {"acceptedTo": "9999-12-31"}):
        assert (await carol.get(URL, params=refused)).status_code == 422, refused
    alone = await carol.get(URL, params={"ids": [str(uuid.uuid4())], "acceptedFrom": day})
    assert alone.status_code == 422


async def test_filters_and_search(board: Board) -> None:
    carol = board.people.creator
    assert await _names(board, carol, brandId=2) == ["boots"]
    assert await _names(board, carol, brandId=7) == ["sam_producing"]
    assert await _names(board, carol, ctCode="EXC") == ["boots"]
    assert await _names(board, carol, userId=board.people.stranger_id) == [
        "sam_claimed",
        "sam_queue",
        "sam_producing",
    ]
    assert await _names(board, carol, status="producing") == ["sam_claimed", "sam_producing"]
    assert await _names(board, carol, status="producing", userId=board.people.creator_id) == []
    assert (await carol.get(URL, params={"status": "draft"})).status_code == 422

    # 任一款命中即算；款号包含、不分大小写；编号精确匹配
    assert await _names(board, carol, q="C3003") == ["carol_delivered", "boots"]
    assert await _names(board, carol, q=" a100 ") == ["boots"]
    assert await _names(board, carol, q=str(board.numbers["sam_queue"])) == ["sam_queue"]
    # 「_」「%」按字面匹配，不是通配符
    assert await _names(board, carol, q="B_1") == ["sam_queue"]
    assert await _names(board, carol, q="%") == []
    assert await _names(board, carol, q="A%1") == []
    # 非 ASCII 数字与超长数字串只按款号搜
    assert await _names(board, carol, q="²") == []
    assert await _names(board, carol, q="9" * 30) == []
    assert (await carol.get(URL, params={"brandId": 2**63})).status_code == 422
    # 草稿不出现在非草稿范围的搜索里，别人的草稿任何范围都搜不到
    assert await _names(board, carol, q="B2002") == ["sam_producing"]
    assert await _names(board, carol, scope="drafts", q="B2002") == ["carol_draft"]
    assert await _names(board, carol, scope="drafts", q="ZZ9") == []


def _stage_counts(**counts: int) -> list[dict[str, Any]]:
    stages = (
        "submitted",
        "claimed",
        "producing",
        "changes_requested",
        "delivery_withdrawn",
        "delivered",
        "accepted",
        "published",
    )
    return [{"stage": stage, "count": counts.get(stage, 0)} for stage in stages]


async def test_filter_options_follow_scope(board: Board) -> None:
    carol = board.people.creator
    everything = (await carol.get(f"{URL}/filter-options")).json()
    assert everything["brands"] == [
        {"id": 2, "name": "Example Brand", "count": 1},
        {"id": 7, "name": "Other Brand", "count": 1},
    ]
    assert everything["cts"] == [{"code": "EXC", "name": "Example Comfort", "count": 1}]
    # 调用者在最前，其余按单数从多到少
    assert [(user["name"], user["count"]) for user in everything["users"]] == [
        ("carol", 2),
        ("sam", 3),
        ("peter", 2),
    ]
    assert set(everything["users"][0]) == {
        "id",
        "name",
        "avatarUrl",
        "departments",
        "count",
    }
    assert everything["stages"] == _stage_counts(submitted=2, claimed=2, delivered=1)
    assert everything["total"] == 5

    mine = (await carol.get(f"{URL}/filter-options", params={"scope": "mine"})).json()
    assert mine == {
        "brands": [{"id": 2, "name": "Example Brand", "count": 1}],
        "cts": [{"code": "EXC", "name": "Example Comfort", "count": 1}],
        "users": [everything["users"][0], {**everything["users"][2], "count": 1}],
        "stages": _stage_counts(submitted=1, delivered=1),
        "total": 2,
    }
    drafts = (await carol.get(f"{URL}/filter-options", params={"scope": "drafts"})).json()
    assert (drafts["brands"], drafts["cts"], len(drafts["users"])) == ([], [], 1)
    assert (drafts["stages"], drafts["total"]) == (_stage_counts(), 1)


async def test_filters_take_several_values(board: Board) -> None:
    carol, people = board.people.creator, board.people
    # 同一项内取并集
    assert await _names(board, carol, brandId=[2, 7]) == ["sam_producing", "boots"]
    assert await _names(board, carol, ctCode=["EXC", "NONE"]) == ["boots"]
    assert await _names(board, carol, userId=[people.creator_id, people.stranger_id]) == [
        "carol_delivered",
        "sam_claimed",
        "sam_queue",
        "sam_producing",
        "boots",
    ]
    assert await _names(board, carol, stage=["claimed", "producing"]) == [
        "sam_claimed",
        "sam_producing",
    ]
    # 不同项之间取交集
    assert await _names(board, carol, brandId=[2, 7], userId=people.stranger_id) == [
        "sam_producing"
    ]
    assert await _names(
        board, carol, stage=["submitted", "delivered"], userId=[people.creator_id]
    ) == ["carol_delivered", "boots"]
    assert await _names(board, carol, brandId=[2, 7], stage="submitted") == ["boots"]
    assert (await carol.get(URL, params={"brandId": [2, 2**63]})).status_code == 422


async def test_business_line_and_everyone_involved(board: Board, bucket: MemoryObjectStore) -> None:
    carol, peter, sam = board.people.creator, board.people.producer, board.people.stranger
    # peter 交付过一版后放弃认领、换 sam 制作：carol、peter、sam 都算这张单的人
    amazon = await submitted(carol, products=_products("A1001"), businessLine="amz")
    await act(peter, amazon["id"], "claim")
    await deliver_video(peter, bucket, amazon["id"])
    for client, action in ((peter, "withdraw-delivery"), (peter, "unclaim"), (sam, "claim")):
        await act(client, amazon["id"], action)
    board = replace(board, ids={**board.ids, "amazon": amazon["id"]})

    assert await _names(board, carol, businessLine="amz") == ["amazon"]
    assert await _names(board, carol, businessLine=["amz", "mkt"], brandId=2) == ["amazon", "boots"]
    assert (await carol.get(URL, params={"businessLine": "MKT"})).status_code == 422

    of_peter = ["amazon", "carol_delivered", "sam_producing"]
    assert await _names(board, carol, userId=board.people.producer_id) == of_peter
    # 人名包含、不分大小写
    assert await _names(board, carol, q="PET") == of_peter
    assert await _names(board, carol, scope="mine", q="peter") == ["amazon", "carol_delivered"]

    options = (await carol.get(f"{URL}/filter-options", params={"brandId": 2})).json()
    assert {user["name"]: user["count"] for user in options["users"]} == {
        "carol": 2,
        "peter": 1,
        "sam": 1,
    }
    amazon_only = (await carol.get(f"{URL}/filter-options", params={"businessLine": "amz"})).json()
    assert amazon_only["total"] == 1


async def test_search_matches_ct_code(board: Board) -> None:
    carol = board.people.creator
    assert await _names(board, carol, q="exc") == ["boots"]
    assert await _names(board, carol, q="xc") == ["boots"]
    assert await _names(board, carol, scope="mine", q="EXC") == ["boots"]


async def test_option_counts_leave_out_their_own_selection(board: Board) -> None:
    carol = board.people.creator
    # 一张单两款不同品牌，在两个品牌下各计一次
    both = await submitted(
        carol, products=_products("A1001", "B2002"), deadline=future(4).isoformat()
    )

    async def options(**params: Any) -> dict[str, Any]:
        response = await carol.get(f"{URL}/filter-options", params=params)
        assert response.status_code == 200, response.text
        return response.json()

    async def listed(**params: Any) -> int:
        response = await carol.get(URL, params=params)
        assert response.status_code == 200, response.text
        return len(response.json()["items"])

    def brand_counts(found: dict[str, Any]) -> dict[int, int]:
        return {brand["id"]: brand["count"] for brand in found["brands"]}

    def user_counts(found: dict[str, Any]) -> dict[str, int]:
        return {user["name"]: user["count"] for user in found["users"]}

    nothing = await options()
    assert brand_counts(nothing) == {2: 2, 7: 2}
    assert nothing["stages"] == _stage_counts(submitted=3, claimed=2, delivered=1)
    assert nothing["total"] == 6 == await listed()

    # 选了品牌：状态一类随之收窄，品牌一类自己的计数不受影响
    branded = await options(brandId=2)
    assert brand_counts(branded) == {2: 2, 7: 2}
    assert branded["stages"] == _stage_counts(submitted=2)
    assert user_counts(branded) == {"carol": 2}
    assert branded["total"] == 2 == await listed(brandId=2)

    # 选了状态：品牌一类随之收窄，状态一类自己的计数不受影响
    queued = await options(stage="submitted")
    assert queued["stages"] == nothing["stages"]
    assert brand_counts(queued) == {2: 2, 7: 1}
    assert user_counts(queued) == {"carol": 2, "sam": 1}
    assert queued["total"] == 3 == await listed(stage="submitted")

    # 两类都选：各自只受对方约束
    crossed = await options(brandId=7, stage=["claimed", "producing"])
    assert brand_counts(crossed) == {7: 1}
    assert crossed["stages"] == _stage_counts(submitted=1, claimed=1)
    assert crossed["total"] == 1 == await listed(brandId=7, stage=["claimed", "producing"])

    # 搜索对各类都生效；只返回单数大于 0 的项
    searched = await options(q="B2002", userId=board.people.creator_id)
    assert brand_counts(searched) == {2: 1, 7: 1}
    assert searched["cts"] == [{"code": "EXC", "name": "Example Comfort", "count": 1}]
    assert user_counts(searched) == {"carol": 1, "sam": 1, "peter": 1}
    assert searched["total"] == 1
    listed_ids = [
        item["id"]
        for item in (
            await carol.get(URL, params={"q": "B2002", "userId": board.people.creator_id})
        ).json()["items"]
    ]
    assert listed_ids == [both["id"]]


async def _walk(client: httpx.AsyncClient, *, limit: int, **params: Any) -> list[str]:
    seen: list[str] = []
    cursor: str | None = None
    while True:
        query = {**params, "limit": limit, **({"cursor": cursor} if cursor else {})}
        page = (await client.get(URL, params=query)).json()
        assert len(page["items"]) <= limit
        seen.extend(item["id"] for item in page["items"])
        cursor = page["nextCursor"]
        if cursor is None:
            return seen


async def test_each_sort_pages_to_the_end_without_gaps_or_repeats(board: Board) -> None:
    carol = board.people.creator
    # 草稿箱里混入没填日期的草稿与同一天的草稿，覆盖「空值在后」「同日编号从大到小」
    extra = {
        "near_a": await drafted(carol, deadline=future(3).isoformat()),
        "blank": await drafted(carol, deadline=None),
        "near_b": await drafted(carol, deadline=future(3).isoformat()),
        "far": await drafted(carol, deadline=future(9).isoformat()),
    }
    ids = {**board.ids, **{name: task["id"] for name, task in extra.items()}}
    named = {task_id: name for name, task_id in ids.items()}

    expectations: dict[tuple[str, str], list[str]] = {
        ("all", "new"): [
            "carol_delivered",
            "sam_claimed",
            "sam_queue",
            "sam_producing",
            "boots",
        ],
        ("all", "old"): [
            "boots",
            "sam_producing",
            "sam_queue",
            "sam_claimed",
            "carol_delivered",
        ],
        ("all", "due"): [
            "carol_delivered",
            "sam_producing",
            "sam_queue",
            "boots",
            "sam_claimed",
        ],
        ("drafts", "due"): ["near_b", "near_a", "far", "blank", "carol_draft"],
        ("drafts", "new"): ["far", "near_b", "blank", "near_a", "carol_draft"],
    }
    for (scope, sort), names in expectations.items():
        for limit in (1, 2, 3):
            walked = await _walk(carol, limit=limit, scope=scope, sort=sort)
            assert [named[task_id] for task_id in walked] == names, (scope, sort, limit)


async def test_position_of_each_cursor_holds_under_the_other_sorts(
    board: Board, engine: AsyncEngine
) -> None:
    carol = board.people.creator
    # 草稿箱里有没填日期与同一天的草稿，覆盖按期望交付日排时的空值与同日
    for deadline in (future(3), None, future(3), future(9)):
        await drafted(carol, deadline=None if deadline is None else deadline.isoformat())
    repo = task_repository(engine)
    viewer = uuid.UUID(board.people.creator_id)
    sorts: tuple[tuple[TaskScope, TaskSort], ...] = (("all", "old"), ("drafts", "due"))
    for scope, sort in sorts:
        where = TaskFilter(scope=scope)
        rows = await repo.list(viewer, where, sort=sort, after=None, limit=50)
        cursors = [TaskCursor(sort=sort, deadline=row.deadline, number=row.number) for row in rows]
        assert len(cursors) == 5, scope
        for index, at in enumerate(cursors):
            for limit in (1, 2):
                found = await repo.position(viewer, where, at=at, limit=limit)
                expected = None if index < limit else cursors[index - limit]
                assert (found.offset, found.previous) == (index + 1, expected), (sort, index, limit)


async def test_cursor_must_match_sort_and_be_well_formed(board: Board) -> None:
    carol = board.people.creator
    first = (await carol.get(URL, params={"sort": "due", "limit": 1})).json()
    cursor = first["nextCursor"]
    assert cursor is not None
    for sort in ("new", "old"):
        refused = await carol.get(URL, params={"sort": sort, "cursor": cursor})
        assert (refused.status_code, refused.json()["detail"]) == (
            422,
            "cursor 不是一个有效的翻页位置",
        ), sort
    assert (await carol.get(URL, params={"cursor": cursor})).status_code == 422
    for garbage in ("x", "new|-|abc", "due|2026-13-01|5", "new|-", f"new|-|{'9' * 30}", "new|-|0"):
        assert (await carol.get(URL, params={"cursor": garbage})).status_code == 422, garbage
    assert (await carol.get(URL, params={"sort": "due", "cursor": cursor})).status_code == 200


async def test_ids_return_only_visible_tasks(board: Board) -> None:
    carol, peter = board.people.creator, board.people.producer
    wanted = [
        board.ids["boots"],
        board.ids["carol_draft"],
        board.ids["sam_draft"],
        str(uuid.uuid4()),
    ]
    assert await _names(board, carol, ids=wanted) == ["carol_draft", "boots"]
    assert await _names(board, peter, ids=wanted) == ["boots"]
    mixed = await carol.get(URL, params={"ids": wanted, "scope": "all"})
    assert mixed.status_code == 422
    too_many = await carol.get(URL, params={"ids": [str(uuid.uuid4()) for _ in range(101)]})
    assert too_many.status_code == 422
