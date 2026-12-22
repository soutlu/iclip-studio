from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.publishing.infra_sql import published_delivery_ids
from iclip.domains.tasks.infra_sql import SqlTaskRepository
from tests.helpers.tasks import (
    URL,
    People,
    act,
    delivered,
    drafted,
    people_of,
    producing,
    submitted,
)

STAGES = (
    "submitted",
    "claimed",
    "producing",
    "changes_requested",
    "delivery_withdrawn",
    "delivered",
    "accepted",
    "published",
)


async def _record_publication(engine: AsyncEngine, task: dict[str, Any], status: str) -> None:
    """给最新一版直接写一条发布记录（不经 Buffer）。"""

    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO iclip.publications (id, delivery_id, task_id, platform, account,"
                " caption, ai_generated, status, created_by, created_at, updated_at)"
                " VALUES (:id, :delivery, :task, 'tiktok', 'acct', '', true, :status, :user,"
                " now(), now())"
            ),
            {
                "id": uuid.uuid4(),
                "delivery": task["deliveries"][-1]["id"],
                "task": task["id"],
                "status": status,
                "user": task["creator"]["id"],
            },
        )


@dataclass(frozen=True)
class Ledger:
    people: People
    ids: dict[str, str]
    returned: dict[str, dict[str, Any]]
    """各单最后一次状态流转的返回值。"""


async def _ledger(people: People, engine: AsyncEngine) -> Ledger:
    """carol 下单、peter 制作，每种细分状态一张单，键即细分状态；另有 carol 与 sam 各一张草稿。

    ``delivery_withdrawn`` 的 V1 被提了修改意见、V2 被撤回，按最新一版算；``accepted`` 那一版只排了期，
    ``published`` 那一版已发布。
    """

    carol, peter = people.creator, people.producer
    tasks: dict[str, dict[str, Any]] = {}
    tasks["draft"] = await drafted(carol)
    tasks["submitted"] = await submitted(carol)
    tasks["claimed"] = await producing(carol, peter)
    started = await producing(carol, peter)
    repo = SqlTaskRepository(engine, published_deliveries=published_delivery_ids())
    assert await repo.start(
        uuid.UUID(started["id"]), producer=uuid.UUID(people.producer_id), now=datetime.now(UTC)
    )
    tasks["producing"] = (await peter.get(f"{URL}/{started['id']}")).json()["task"]
    sent_back = await delivered(carol, peter)
    tasks["changes_requested"] = await act(
        carol, sent_back["id"], "request-changes", feedback="换个背景"
    )
    pulled = await delivered(carol, peter)
    await act(carol, pulled["id"], "request-changes", feedback="片头太慢")
    await act(peter, pulled["id"], "deliver", deliveryUrl="https://example.com/v2.mp4")
    tasks["delivery_withdrawn"] = await act(peter, pulled["id"], "withdraw-delivery")
    tasks["delivered"] = await delivered(carol, peter)
    for name, publication in (("accepted", "scheduled"), ("published", "published")):
        task = await delivered(carol, peter)
        tasks[name] = await act(carol, task["id"], "accept")
        await _record_publication(engine, tasks[name], publication)
    tasks["sam_draft"] = await drafted(people.stranger)
    return Ledger(
        people=people, ids={name: task["id"] for name, task in tasks.items()}, returned=tasks
    )


@pytest.fixture
async def ledger(app: FastAPI, pg_url: str, engine: AsyncEngine) -> AsyncGenerator[Ledger]:
    async with people_of(app, pg_url) as people:
        yield await _ledger(people, engine)


async def _names(ledger: Ledger, client: httpx.AsyncClient, **params: Any) -> list[str]:
    response = await client.get(URL, params=params)
    assert response.status_code == 200, response.text
    by_id = {task_id: name for name, task_id in ledger.ids.items()}
    return [by_id[item["id"]] for item in response.json()["items"]]


async def test_each_task_reports_its_stage_and_handler(ledger: Ledger) -> None:
    people = ledger.people
    carol, peter = people.creator_id, people.producer_id
    expected: dict[str, tuple[str, str | None]] = {
        "draft": ("draft", carol),
        "submitted": ("submitted", None),
        "claimed": ("claimed", peter),
        "producing": ("producing", peter),
        "changes_requested": ("changes_requested", peter),
        "delivery_withdrawn": ("delivery_withdrawn", peter),
        "delivered": ("delivered", carol),
        "accepted": ("accepted", None),
        "published": ("published", None),
    }
    for name, (stage, handler) in expected.items():
        task = (await people.creator.get(f"{URL}/{ledger.ids[name]}")).json()["task"]
        assert (task["stage"], (task["handler"] or {}).get("id")) == (stage, handler), name
        # 状态流转的返回值同样带对；已发布那张是验收之后才记的发布，验收当时仍是已验收
        returned = ledger.returned[name]
        assert returned["stage"] == ("accepted" if name == "published" else stage), name

    # 列表里的同一张单与单独读取一致
    listed = (await people.stranger.get(URL)).json()["items"]
    assert {item["id"]: item["stage"] for item in listed} == {
        ledger.ids[stage]: stage for stage in STAGES
    }


async def test_stage_filter_matches_the_stage_of_every_task(ledger: Ledger) -> None:
    carol = ledger.people.creator
    for stage in STAGES:
        response = await carol.get(URL, params={"stage": stage})
        items = response.json()["items"]
        assert [item["stage"] for item in items] == [stage], stage
        assert await _names(ledger, carol, stage=stage) == [stage]
    # 同一项多选取并集，与粗分状态同时给时取交集
    assert await _names(ledger, carol, stage=["producing", "changes_requested"]) == [
        "changes_requested",
        "producing",
    ]
    assert await _names(ledger, carol, stage=["accepted", "published"], status="accepted") == [
        "published",
        "accepted",
    ]
    assert await _names(ledger, carol, stage=["published", "submitted"], status="accepted") == [
        "published"
    ]
    assert (await carol.get(URL, params={"stage": "draft"})).status_code == 422
    ids_with_stage = await carol.get(URL, params={"ids": ledger.ids["draft"], "stage": "producing"})
    assert ids_with_stage.status_code == 422


async def test_todo_holds_what_waits_on_the_caller(ledger: Ledger) -> None:
    people = ledger.people
    expected = {
        # 制作人：已认领、制作中、待修改、待重交；下单人：待验收；自己的草稿不算
        people.producer: ["delivery_withdrawn", "changes_requested", "producing", "claimed"],
        people.creator: ["delivered"],
        people.stranger: [],
    }
    for client, names in expected.items():
        assert await _names(ledger, client, scope="todo") == names
        assert await _names(ledger, client, scope="published") == ["published"]
        counts = (await client.get(f"{URL}/counts")).json()
        assert (counts["todo"], counts["published"]) == (len(names), 1)


async def test_stage_options_count_what_each_stage_lists(ledger: Ledger) -> None:
    people = ledger.people
    for client in (people.creator, people.producer, people.stranger):
        for scope in ("all", "mine", "todo", "published"):
            options = (await client.get(f"{URL}/filter-options", params={"scope": scope})).json()
            assert [option["stage"] for option in options["stages"]] == list(STAGES)
            for option in options["stages"]:
                listed = await _names(ledger, client, scope=scope, stage=option["stage"])
                assert option["count"] == len(listed), (scope, option)
            assert options["total"] == len(await _names(ledger, client, scope=scope)), scope


async def test_other_peoples_drafts_never_count(ledger: Ledger) -> None:
    people = ledger.people
    carol_only = [{"id": people.creator_id, "count": 8}]
    for client in (people.creator, people.stranger):
        options = (await client.get(f"{URL}/filter-options")).json()
        assert [{"id": r["id"], "count": r["count"]} for r in options["requesters"]] == carol_only
        assert options["total"] == 8
        assert sum(option["count"] for option in options["stages"]) == 8
        assert ledger.ids["sam_draft"] not in [
            item["id"] for item in (await client.get(URL, params={"q": "DEMO"})).json()["items"]
        ]
    sam_drafts = (
        await people.stranger.get(f"{URL}/filter-options", params={"scope": "drafts"})
    ).json()
    assert [r["id"] for r in sam_drafts["requesters"]] == [people.stranger_id]
    assert (sam_drafts["total"], sum(option["count"] for option in sam_drafts["stages"])) == (1, 0)
    counts = (await people.stranger.get(f"{URL}/counts")).json()
    assert (counts["todo"], counts["published"], counts["drafts"]) == (0, 1, 1)
