from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncGenerator, Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.tasks.infra_sql import SqlTaskRepository
from tests.helpers.app import make_client
from tests.helpers.auth import register_and_login, set_roles_in_db
from tests.helpers.fork_lineage import make_user
from tests.helpers.pg import connected
from tests.helpers.tasks import (
    URL,
    People,
    act,
    create,
    delivered,
    draft_body,
    drafted,
    insert_task,
    people_of,
    producing,
    submitted,
)


@pytest.fixture
async def people(app: FastAPI) -> AsyncGenerator[People]:
    async with people_of(app) as found:
        yield found


Status = str
Actor = str

# 每个动作在五个状态下，下单人 / 制作人 / 旁人得到的状态码。草稿、待认领、已撤回没有制作人，
# 「制作人」一列在这些状态下只是另一个普通账号（待认领时就是将要认领的人）。
EXPECTED: dict[str, dict[Status, tuple[int, int, int]]] = {
    "read": {
        "draft": (200, 404, 404),
        "submitted": (200, 200, 200),
        "producing": (200, 200, 200),
        "delivered": (200, 200, 200),
        "withdrawn": (200, 200, 200),
    },
    "edit": {
        "draft": (200, 404, 404),
        "submitted": (409, 403, 403),
        "producing": (409, 403, 403),
        "delivered": (409, 403, 403),
        "withdrawn": (409, 403, 403),
    },
    "delete": {
        "draft": (204, 404, 404),
        "submitted": (409, 403, 403),
        "producing": (409, 403, 403),
        "delivered": (409, 403, 403),
        "withdrawn": (409, 403, 403),
    },
    "submit": {
        "draft": (200, 404, 404),
        "submitted": (409, 403, 403),
        "producing": (409, 403, 403),
        "delivered": (409, 403, 403),
        "withdrawn": (409, 403, 403),
    },
    "claim": {
        "draft": (403, 404, 404),
        "submitted": (403, 200, 200),
        "producing": (403, 409, 409),
        "delivered": (403, 409, 409),
        "withdrawn": (403, 409, 409),
    },
    "deliver": {
        "draft": (403, 404, 404),
        "submitted": (403, 403, 403),
        "producing": (403, 200, 403),
        "delivered": (403, 409, 403),
        "withdrawn": (403, 403, 403),
    },
    "withdraw": {
        "draft": (409, 404, 404),
        "submitted": (200, 403, 403),
        "producing": (409, 403, 403),
        "delivered": (409, 403, 403),
        "withdrawn": (409, 403, 403),
    },
    "withdraw-delivery": {
        "draft": (403, 404, 404),
        "submitted": (403, 403, 403),
        "producing": (403, 409, 403),
        "delivered": (403, 200, 403),
        "withdrawn": (403, 403, 403),
    },
    "images": {
        "draft": (403, 404, 404),
        "submitted": (403, 403, 403),
        "producing": (403, 200, 403),
        "delivered": (403, 409, 403),
        "withdrawn": (403, 403, 403),
    },
}

AFTER_SUCCESS: dict[str, str | None] = {
    "edit": "draft",
    "submit": "submitted",
    "claim": "producing",
    "deliver": "delivered",
    "withdraw": "withdrawn",
    "withdraw-delivery": "producing",
    "images": "producing",
}


async def _perform(client: httpx.AsyncClient, action: str, task_id: str) -> httpx.Response:
    path = f"{URL}/{task_id}"
    match action:
        case "read":
            return await client.get(path)
        case "edit":
            return await client.put(path, json=draft_body(description="改过的描述"))
        case "delete":
            return await client.delete(path)
        case "deliver":
            return await client.post(
                f"{path}/deliver", json={"deliveryUrl": "https://example.com/v.mp4"}
            )
        case "images":
            return await client.put(
                f"{path}/products/0/images", json={"imageUrls": ["https://example.com/p.png"]}
            )
        case _:
            return await client.post(f"{path}/{action}")


async def test_every_action_by_every_role_in_every_status(people: People) -> None:
    makers: dict[Status, Callable[[], Awaitable[dict[str, Any]]]] = {
        "draft": lambda: drafted(people.creator),
        "submitted": lambda: submitted(people.creator),
        "producing": lambda: producing(people.creator, people.producer),
        "delivered": lambda: delivered(people.creator, people.producer),
        "withdrawn": lambda: _withdrawn(people.creator),
    }
    actors: dict[Actor, httpx.AsyncClient] = {
        "creator": people.creator,
        "producer": people.producer,
        "stranger": people.stranger,
    }
    fresh: dict[Status, str] = {}
    mismatches: list[str] = []
    for action, by_status in EXPECTED.items():
        for status, codes in by_status.items():
            for (actor, client), expected in zip(actors.items(), codes, strict=True):
                if status not in fresh:
                    fresh[status] = (await makers[status]())["id"]
                task_id = fresh[status]
                response = await _perform(client, action, task_id)
                if response.status_code != expected:
                    mismatches.append(
                        f"{action} by {actor} on {status}: {response.status_code} != {expected}"
                        f" {response.text[:120]}"
                    )
                if response.status_code < 300 and action != "read":
                    del fresh[status]
                    if action in AFTER_SUCCESS:
                        assert response.json()["task"]["status"] == AFTER_SUCCESS[action]
    assert not mismatches, "\n".join(mismatches)

    missing = str(uuid.uuid4())
    for action in EXPECTED:
        assert (await _perform(people.creator, action, missing)).status_code == 404, action


async def _withdrawn(creator: httpx.AsyncClient) -> dict[str, Any]:
    task = await submitted(creator)
    return await act(creator, task["id"], "withdraw")


async def test_full_lifecycle_records_events_and_shows_people(people: People, pg_url: str) -> None:
    async with connected(pg_url) as conn:
        await conn.execute(
            text(
                "UPDATE iclip.users SET avatar_url = 'https://cdn.example.test/peter.png',"
                " departments = CAST(:departments AS jsonb) WHERE id = :id"
            ),
            {
                "id": people.producer_id,
                "departments": '[{"id": 20, "name": "视频组"}, {"id": 10, "name": "市场部"}]',
            },
        )
    draft = await drafted(people.creator)
    assert (draft["status"], draft["title"], draft["producer"]) == ("draft", None, None)
    assert [event["kind"] for event in draft["events"]] == ["saved"]
    assert draft["creator"] == {
        "id": people.creator_id,
        "name": "carol",
        "avatarUrl": None,
        "departments": [],
    }

    task = await act(people.creator, draft["id"], "submit")
    task = await act(people.producer, task["id"], "claim")
    assert task["producer"] == {
        "id": people.producer_id,
        "name": "peter",
        "avatarUrl": "https://cdn.example.test/peter.png",
        "departments": ["视频组", "市场部"],
    }
    task = await act(people.producer, task["id"], "deliver", deliveryUrl="https://example.com/1")
    assert (task["status"], task["deliveryUrl"]) == ("delivered", "https://example.com/1")
    assert [(event["kind"], event["user"]["id"]) for event in task["events"]] == [
        ("delivered", people.producer_id),
        ("claimed", people.producer_id),
        ("submitted", people.creator_id),
    ]

    reopened = await act(people.producer, task["id"], "withdraw-delivery")
    assert (reopened["status"], reopened["deliveryUrl"], reopened["deliveredAt"]) == (
        "producing",
        None,
        None,
    )
    assert [event["kind"] for event in reopened["events"]] == ["claimed", "submitted"]

    again = await act(people.producer, task["id"], "deliver", deliveryUrl="https://example.com/2")
    assert (again["status"], again["deliveryUrl"]) == ("delivered", "https://example.com/2")
    assert [event["kind"] for event in again["events"]] == ["delivered", "claimed", "submitted"]
    assert again["deliveredAt"] > task["deliveredAt"]

    withdrawn = await _withdrawn(people.creator)
    assert [event["kind"] for event in withdrawn["events"]] == ["withdrawn", "submitted"]


async def test_submit_requires_complete_content(people: People) -> None:
    cases: list[tuple[dict[str, Any], str]] = [
        ({"products": [{"styleNo": "A1"}, {"styleNo": "A2", "color": "RED"}]}, "第 1 款"),
        ({"description": ""}, "需求描述"),
        ({"deadline": None}, "期望交付日"),
        ({"deadline": "2020-01-01"}, "不能早于今天"),
    ]
    for incomplete, message in cases:
        draft = await drafted(people.creator, **incomplete)
        refused = await people.creator.post(f"{URL}/{draft['id']}/submit")
        assert (refused.status_code, message in refused.json()["detail"]) == (422, True)
        direct = await create(people.creator, submit=True, **incomplete)
        assert direct.status_code == 422
        assert (await people.creator.get(f"{URL}/{draft['id']}")).json()["task"][
            "status"
        ] == "draft"


async def test_resending_an_id_returns_the_original_and_hides_other_owners(
    people: People,
) -> None:
    task_id = uuid.uuid4()
    first = await create(people.creator, task_id=task_id, description="第一次")
    assert first.status_code == 201
    again = await create(people.creator, task_id=task_id, description="第二次", submit=True)
    assert again.status_code == 200
    assert (again.json()["task"]["description"], again.json()["task"]["status"]) == (
        "第一次",
        "draft",
    )
    assert again.json()["task"]["number"] == first.json()["task"]["number"]

    taken = await create(people.stranger, task_id=task_id)
    assert (taken.status_code, taken.json()["detail"]) == (404, "需求单不存在")
    submitted_id = uuid.uuid4()
    assert (await create(people.creator, task_id=submitted_id, submit=True)).status_code == 201
    assert (await create(people.stranger, task_id=submitted_id)).status_code == 404


async def test_numbers_start_at_10001_and_increase(people: People) -> None:
    numbers = [(await drafted(people.creator))["number"] for _ in range(3)]
    assert numbers[0] >= 10001
    assert numbers == sorted(numbers) and len(set(numbers)) == 3


async def test_two_people_claiming_at_once_get_one_success(app: FastAPI, people: People) -> None:
    task = await submitted(people.creator)
    codes = await asyncio.gather(
        people.producer.post(f"{URL}/{task['id']}/claim"),
        people.stranger.post(f"{URL}/{task['id']}/claim"),
    )
    assert sorted(response.status_code for response in codes) == [200, 409]
    winner = next(response for response in codes if response.status_code == 200)
    final = (await people.creator.get(f"{URL}/{task['id']}")).json()["task"]
    assert final["producer"]["id"] == winner.json()["task"]["producer"]["id"]


async def test_racing_conditional_claims_leave_exactly_one_producer(engine: AsyncEngine) -> None:
    # 绕过服务层的前置判断，直接让两次条件更新同时落库
    creator, first, second = [await make_user(engine) for _ in range(3)]
    async with engine.begin() as conn:
        task_id = await insert_task(conn, creator=creator, status="submitted")
    repo = SqlTaskRepository(engine)
    now = datetime.now(UTC)
    results = await asyncio.gather(
        *(repo.claim(task_id, producer=who, now=now) for who in (first, second))
    )
    winners = [result for result in results if result is not None]
    assert len(winners) == 1
    assert (await repo.get(task_id)) == winners[0]


async def test_api_key_creates_on_behalf_of_a_named_user(app: FastAPI, pg_url: str) -> None:
    async with make_client(app) as root:
        root_id = await register_and_login(root, username="root", email="root@example.com")
        await set_roles_in_db(pg_url, "root@example.com", ["root"])
        issued = await root.post(
            "/api-keys",
            json={"name": "gateway", "permissions": ["tasks:read", "tasks:write", "users:act_as"]},
        )
        assert issued.status_code == 201, issued.text
        token = issued.json()["apiKey"]["token"]
    async with make_client(app) as gateway:
        gateway.headers["Authorization"] = f"Bearer {token}"
        response = await create(gateway, userName="Sara.Hong", submit=True)
        assert response.status_code == 201, response.text
        task = response.json()["task"]
        assert task["creator"]["name"] == "Sara.Hong"
        assert task["creator"]["id"] != root_id
        assert task["status"] == "submitted"
