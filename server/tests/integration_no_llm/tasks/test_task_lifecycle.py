from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.publishing.infra_sql import published_delivery_ids
from iclip.domains.tasks.infra_sql import SqlTaskRepository
from iclip.domains.tasks.repository import TaskSubmission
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
async def people(app: FastAPI, pg_url: str) -> AsyncGenerator[People]:
    async with people_of(app, pg_url) as found:
        yield found


Status = str
Actor = str

# 每个动作在六个状态下，下单人 / 制作人 / 旁人得到的状态码。草稿、待认领、已撤回没有制作人，
# 「制作人」一列在这些状态下只是另一个普通账号（待认领时就是将要认领的人）。
EXPECTED: dict[str, dict[Status, tuple[int, int, int]]] = {
    "read": {
        "draft": (200, 404, 404),
        "submitted": (200, 200, 200),
        "producing": (200, 200, 200),
        "delivered": (200, 200, 200),
        "accepted": (200, 200, 200),
        "withdrawn": (200, 200, 200),
    },
    "edit": {
        "draft": (200, 404, 404),
        "submitted": (409, 403, 403),
        "producing": (409, 403, 403),
        "delivered": (409, 403, 403),
        "accepted": (409, 403, 403),
        "withdrawn": (409, 403, 403),
    },
    "delete": {
        "draft": (204, 404, 404),
        "submitted": (409, 403, 403),
        "producing": (409, 403, 403),
        "delivered": (409, 403, 403),
        "accepted": (409, 403, 403),
        "withdrawn": (409, 403, 403),
    },
    "submit": {
        "draft": (200, 404, 404),
        "submitted": (409, 403, 403),
        "producing": (409, 403, 403),
        "delivered": (409, 403, 403),
        "accepted": (409, 403, 403),
        "withdrawn": (409, 403, 403),
    },
    "claim": {
        "draft": (409, 404, 404),
        "submitted": (200, 200, 200),
        "producing": (409, 409, 409),
        "delivered": (409, 409, 409),
        "accepted": (409, 409, 409),
        "withdrawn": (409, 409, 409),
    },
    "unclaim": {
        "draft": (403, 404, 404),
        "submitted": (403, 403, 403),
        "producing": (403, 200, 403),
        "delivered": (403, 409, 403),
        "accepted": (403, 409, 403),
        "withdrawn": (403, 403, 403),
    },
    "deliver": {
        "draft": (403, 404, 404),
        "submitted": (403, 403, 403),
        "producing": (403, 200, 403),
        "delivered": (403, 409, 403),
        "accepted": (403, 409, 403),
        "withdrawn": (403, 403, 403),
    },
    "accept": {
        "draft": (409, 404, 404),
        "submitted": (409, 403, 403),
        "producing": (409, 403, 403),
        "delivered": (200, 403, 403),
        "accepted": (409, 403, 403),
        "withdrawn": (409, 403, 403),
    },
    "request-changes": {
        "draft": (409, 404, 404),
        "submitted": (409, 403, 403),
        "producing": (409, 403, 403),
        "delivered": (200, 403, 403),
        "accepted": (409, 403, 403),
        "withdrawn": (409, 403, 403),
    },
    "withdraw": {
        "draft": (409, 404, 404),
        "submitted": (200, 403, 403),
        "producing": (200, 403, 403),
        "delivered": (409, 403, 403),
        "accepted": (409, 403, 403),
        "withdrawn": (409, 403, 403),
    },
    "withdraw-delivery": {
        "draft": (403, 404, 404),
        "submitted": (403, 403, 403),
        "producing": (403, 409, 403),
        "delivered": (403, 200, 403),
        "accepted": (403, 409, 403),
        "withdrawn": (403, 403, 403),
    },
    "images": {
        "draft": (403, 404, 404),
        "submitted": (403, 403, 403),
        "producing": (403, 200, 403),
        "delivered": (403, 409, 403),
        "accepted": (403, 409, 403),
        "withdrawn": (403, 403, 403),
    },
}

AFTER_SUCCESS: dict[str, str | None] = {
    "edit": "draft",
    "submit": "submitted",
    "claim": "producing",
    "unclaim": "submitted",
    "deliver": "delivered",
    "accept": "accepted",
    "request-changes": "producing",
    "withdraw": "withdrawn",
    "withdraw-delivery": "producing",
    "images": "producing",
}


async def _perform(client: httpx.AsyncClient, action: str, task: dict[str, Any]) -> httpx.Response:
    """以 ``task``（调用方读到的这张单）的更新时间与待验收版本为条件做一个动作。"""

    path = f"{URL}/{task['id']}"
    # 没有交付过的单随便给一个版本号，判定在版本之前就已给出结果
    version = task["deliveries"][-1]["version"] if task["deliveries"] else 1
    match action:
        case "read":
            return await client.get(path)
        case "edit":
            return await client.put(
                path,
                json={
                    **draft_body(description="改过的描述"),
                    "expectedUpdatedAt": task["updatedAt"],
                },
            )
        case "delete":
            return await client.delete(path)
        case "deliver":
            return await client.post(
                f"{path}/deliver", json={"deliveryUrl": "https://example.com/v.mp4"}
            )
        case "accept" | "withdraw-delivery":
            return await client.post(f"{path}/{action}", json={"expectedVersion": version})
        case "request-changes":
            return await client.post(
                f"{path}/request-changes",
                json={"expectedVersion": version, "feedback": "换个背景"},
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
        "accepted": lambda: _accepted(people),
        "withdrawn": lambda: _withdrawn(people.creator),
    }
    actors: dict[Actor, httpx.AsyncClient] = {
        "creator": people.creator,
        "producer": people.producer,
        "stranger": people.stranger,
    }
    fresh: dict[Status, dict[str, Any]] = {}
    mismatches: list[str] = []
    for action, by_status in EXPECTED.items():
        for status, codes in by_status.items():
            for (actor, client), expected in zip(actors.items(), codes, strict=True):
                if status not in fresh:
                    fresh[status] = await makers[status]()
                response = await _perform(client, action, fresh[status])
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

    missing = {
        "id": str(uuid.uuid4()),
        "updatedAt": datetime.now(UTC).isoformat(),
        "deliveries": [],
    }
    for action in EXPECTED:
        assert (await _perform(people.creator, action, missing)).status_code == 404, action


async def _withdrawn(creator: httpx.AsyncClient) -> dict[str, Any]:
    task = await submitted(creator)
    return await act(creator, task["id"], "withdraw")


async def _accepted(people: People) -> dict[str, Any]:
    task = await delivered(people.creator, people.producer)
    return await act(people.creator, task["id"], "accept")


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
    assert (task["status"], task["deliveries"][0]["url"]) == ("delivered", "https://example.com/1")
    assert task["deliveries"][0]["producer"] == task["producer"]
    assert [(event["kind"], event["user"]["id"], event["version"]) for event in task["events"]] == [
        ("delivered", people.producer_id, 1),
        ("claimed", people.producer_id, None),
        ("submitted", people.creator_id, None),
    ]

    reopened = await act(people.producer, task["id"], "withdraw-delivery")
    assert (reopened["status"], [item["outcome"] for item in reopened["deliveries"]]) == (
        "producing",
        ["withdrawn"],
    )
    assert [event["kind"] for event in reopened["events"]] == [
        "delivery_withdrawn",
        "delivered",
        "claimed",
        "submitted",
    ]

    again = await act(people.producer, task["id"], "deliver", deliveryUrl="https://example.com/2")
    assert again["status"] == "delivered"
    assert [(item["version"], item["url"]) for item in again["deliveries"]] == [
        (1, "https://example.com/1"),
        (2, "https://example.com/2"),
    ]
    assert again["deliveries"][1]["deliveredAt"] > task["deliveries"][0]["deliveredAt"]

    withdrawn = await _withdrawn(people.creator)
    assert [event["kind"] for event in withdrawn["events"]] == ["withdrawn", "submitted"]


async def test_one_account_submits_claims_delivers_and_accepts_its_own_task(people: People) -> None:
    carol = people.creator
    task = await submitted(carol)

    claimed = await act(carol, task["id"], "claim")
    assert (claimed["status"], claimed["producer"]["id"]) == ("producing", people.creator_id)

    handed = await act(carol, task["id"], "deliver", deliveryUrl="https://example.com/own.mp4")
    assert handed["status"] == "delivered"

    accepted = await act(carol, task["id"], "accept")
    assert (accepted["status"], accepted["deliveries"][0]["outcome"]) == ("accepted", "accepted")
    assert [(event["kind"], event["user"]["id"]) for event in accepted["events"]] == [
        ("accepted", people.creator_id),
        ("delivered", people.creator_id),
        ("claimed", people.creator_id),
        ("submitted", people.creator_id),
    ]


async def _counts(client: httpx.AsyncClient) -> dict[str, int]:
    response = await client.get(f"{URL}/counts")
    assert response.status_code == 200, response.text
    return dict(response.json())


async def test_unclaim_returns_the_task_to_the_queue(people: People) -> None:
    task = await producing(people.creator, people.producer)
    before = await _counts(people.producer)

    released = await act(people.producer, task["id"], "unclaim")
    assert (released["status"], released["producer"], released["claimedAt"]) == (
        "submitted",
        None,
        None,
    )
    assert [event["kind"] for event in released["events"]] == ["submitted"]
    assert released["updatedAt"] > task["updatedAt"]
    after = await _counts(people.producer)
    assert (after["queue"], after["claimed"]) == (before["queue"] + 1, before["claimed"] - 1)


async def test_only_the_producer_unclaims_a_task_in_progress(people: People) -> None:
    task = await producing(people.creator, people.producer)
    for outsider in (people.creator, people.stranger):
        refused = await outsider.post(f"{URL}/{task['id']}/unclaim")
        assert (refused.status_code, refused.json()["detail"]) == (403, "只有制作人可以放弃认领")

    done = await delivered(people.creator, people.producer)
    refused = await people.producer.post(f"{URL}/{done['id']}/unclaim")
    assert (refused.status_code, refused.json()["detail"]) == (
        409,
        "只有进行中的需求单可以放弃认领",
    )
    await act(people.producer, done["id"], "withdraw-delivery")
    assert (await act(people.producer, done["id"], "unclaim"))["status"] == "submitted"

    others_draft = await drafted(people.creator)
    missing = await people.producer.post(f"{URL}/{others_draft['id']}/unclaim")
    assert missing.status_code == 404


async def test_an_unclaimed_task_is_an_ordinary_queued_task(people: People) -> None:
    task = await producing(people.creator, people.producer)
    task_id = task["id"]
    await act(people.producer, task_id, "unclaim")

    again = await act(people.producer, task_id, "claim")
    assert again["producer"]["id"] == people.producer_id
    await act(people.producer, task_id, "unclaim")

    taken = await act(people.stranger, task_id, "claim")
    assert taken["producer"]["id"] == people.stranger_id
    await act(people.stranger, task_id, "unclaim")

    withdrawn = await act(people.creator, task_id, "withdraw")
    assert (withdrawn["status"], withdrawn["producer"]) == ("withdrawn", None)


async def test_creator_withdraws_a_task_in_progress_and_the_producer_keeps_it(
    people: People,
) -> None:
    task = await producing(people.creator, people.producer)
    task_id = task["id"]
    before = await _counts(people.producer)

    withdrawn = await act(people.creator, task_id, "withdraw")
    assert withdrawn["status"] == "withdrawn"
    assert withdrawn["producer"]["id"] == people.producer_id
    assert withdrawn["claimedAt"] == task["claimedAt"]
    assert withdrawn["deliveries"] == []
    assert [event["kind"] for event in withdrawn["events"]] == ["withdrawn", "claimed", "submitted"]
    # 仍算在制作人「我认领的」里
    assert (await _counts(people.producer))["claimed"] == before["claimed"]

    late = await people.producer.post(
        f"{URL}/{task_id}/deliver", json={"deliveryUrl": "https://example.com/late.mp4"}
    )
    assert (late.status_code, late.json()["detail"]) == (409, "只有进行中的需求单可以交付")
    again = await people.creator.post(f"{URL}/{task_id}/withdraw")
    assert (again.status_code, again.json()["detail"]) == (
        409,
        "只有待认领或进行中的需求单可以撤回",
    )


async def _changes_requested(people: People) -> dict[str, Any]:
    task = await delivered(people.creator, people.producer)
    return await act(people.creator, task["id"], "request-changes", feedback="换个背景")


async def _delivery_withdrawn(people: People) -> dict[str, Any]:
    task = await delivered(people.creator, people.producer)
    return await act(people.producer, task["id"], "withdraw-delivery")


async def _unclaimed_after_changes(people: People) -> dict[str, Any]:
    task = await _changes_requested(people)
    return await act(people.producer, task["id"], "unclaim")


@pytest.mark.parametrize(
    ("make", "status", "stage"),
    [
        (_changes_requested, "producing", "changes_requested"),
        (_delivery_withdrawn, "producing", "delivery_withdrawn"),
        (_unclaimed_after_changes, "submitted", "submitted"),
    ],
    ids=["changes_requested", "delivery_withdrawn", "unclaimed_after_changes"],
)
async def test_creator_cannot_withdraw_a_task_that_was_ever_delivered(
    people: People,
    engine: AsyncEngine,
    make: Callable[[People], Awaitable[dict[str, Any]]],
    status: str,
    stage: str,
) -> None:
    task = await make(people)
    assert (task["status"], task["stage"]) == (status, stage)
    path = f"{URL}/{task['id']}/withdraw"

    # 角色仍先于交付记录判定
    by_producer = await people.producer.post(path)
    assert (by_producer.status_code, by_producer.json()["detail"]) == (
        403,
        "只有下单人可以撤回需求单",
    )
    refused = await people.creator.post(path)
    assert (refused.status_code, refused.json()["detail"]) == (409, "已交付过的需求单不能撤回")
    # 绕过服务层的判断，条件更新本身同样不撤回
    repo = SqlTaskRepository(engine, published_deliveries=published_delivery_ids())
    assert (
        await repo.withdraw(
            uuid.UUID(task["id"]), creator=uuid.UUID(people.creator_id), now=datetime.now(UTC)
        )
        is None
    )

    after = (await people.creator.get(f"{URL}/{task['id']}")).json()["task"]
    assert (after["status"], after["stage"], after["updatedAt"]) == (
        status,
        stage,
        task["updatedAt"],
    )


async def test_viewer_reads_tasks_but_every_write_is_refused(
    app: FastAPI, people: People, pg_url: str
) -> None:
    task = await submitted(people.creator)
    async with make_client(app) as viewer:
        await register_and_login(viewer, username="vera", email="vera@example.com")
        await set_roles_in_db(pg_url, "vera@example.com", ["viewer"])
        listed = await viewer.get(URL)
        assert listed.status_code == 200
        assert [item["id"] for item in listed.json()["items"]] == [task["id"]]
        assert (await viewer.get(f"{URL}/{task['id']}")).status_code == 200
        assert (await viewer.get(f"{URL}/counts")).json()["all"] == 1
        assert (await viewer.get(f"{URL}/filter-options")).status_code == 200

        writes = [await create(viewer)]
        for action in (
            "edit",
            "delete",
            "submit",
            "claim",
            "unclaim",
            "deliver",
            "accept",
            "request-changes",
            "withdraw",
            "withdraw-delivery",
            "images",
        ):
            writes.append(await _perform(viewer, action, task))
        for response in writes:
            assert (response.status_code, response.json()["detail"]) == (
                403,
                "需要 tasks:write 权限",
            ), response.request.url
    assert (await people.creator.get(f"{URL}/{task['id']}")).json()["task"]["status"] == (
        "submitted"
    )


async def test_submit_requires_complete_content(people: People) -> None:
    cases: list[tuple[dict[str, Any], str]] = [
        ({"products": [{"styleNo": "A1"}, {"styleNo": "A2", "color": "RED"}]}, "第 1 款"),
        ({"businessLine": None}, "提交前须选择业务线"),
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


async def test_business_line_is_saved_with_the_draft_and_may_stay_empty(people: People) -> None:
    draft = await drafted(people.creator, businessLine="jf")
    path = f"{URL}/{draft['id']}"
    assert (await people.creator.get(path)).json()["task"]["businessLine"] == "jf"

    without = {key: value for key, value in draft_body().items() if key != "businessLine"}
    body = {**without, "expectedUpdatedAt": draft["updatedAt"]}
    saved = await people.creator.put(path, json=body)
    assert saved.status_code == 200, saved.text
    assert (await people.creator.get(path)).json()["task"]["businessLine"] is None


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


async def test_saving_a_draft_requires_the_updated_at_the_caller_read(people: People) -> None:
    draft = await drafted(people.creator)
    path = f"{URL}/{draft['id']}"

    async def save(description: str, updated_at: str) -> httpx.Response:
        body = {**draft_body(description=description), "expectedUpdatedAt": updated_at}
        return await people.creator.put(path, json=body)

    first = await save("第一次", draft["updatedAt"])
    assert first.status_code == 200, first.text
    # 旧表单仍带着建单时读到的更新时间
    stale = await save("旧表单", draft["updatedAt"])
    assert (stale.status_code, stale.json()["code"]) == (409, "task_draft_changed")
    assert (await people.creator.get(path)).json()["task"]["description"] == "第一次"

    # 答复里的 updatedAt 原样传回，与库里的值逐位相等
    again = await save("核对后", first.json()["task"]["updatedAt"])
    assert again.status_code == 200, again.text
    assert again.json()["task"]["description"] == "核对后"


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
    repo = SqlTaskRepository(engine, published_deliveries=published_delivery_ids())
    now = datetime.now(UTC)
    results = await asyncio.gather(
        *(repo.claim(task_id, producer=who, now=now) for who in (first, second))
    )
    winners = [result for result in results if result is not None]
    assert len(winners) == 1
    assert (await repo.get(task_id)) == winners[0]


async def test_batch_submit_writes_nothing_when_one_draft_changed_after_it_was_read(
    engine: AsyncEngine,
) -> None:
    creator = await make_user(engine)
    async with engine.begin() as conn:
        task_ids = [await insert_task(conn, creator=creator) for _ in range(3)]
    repo = SqlTaskRepository(engine, published_deliveries=published_delivery_ids())
    submissions = [
        TaskSubmission(
            task_id=task.id,
            expect_updated_at=task.updated_at,
            title=f"T{index}",
            products=task.products,
        )
        for index, task in enumerate(await repo.get_many(task_ids))
    ]
    # 最后一张在读出之后被保存过：前两张的条件更新已经执行，须随整个事务回滚
    stale = replace(
        submissions[2], expect_updated_at=submissions[2].expect_updated_at - timedelta(seconds=1)
    )

    assert (
        await repo.submit([*submissions[:2], stale], creator=creator, now=datetime.now(UTC)) is None
    )
    assert [(task.status, task.title) for task in await repo.get_many(task_ids)] == [
        ("draft", None)
    ] * 3

    submitted = await repo.submit(submissions, creator=creator, now=datetime.now(UTC))
    assert submitted is not None
    assert [(task.status, task.title) for task in submitted] == [
        ("submitted", "T0"),
        ("submitted", "T1"),
        ("submitted", "T2"),
    ]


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
