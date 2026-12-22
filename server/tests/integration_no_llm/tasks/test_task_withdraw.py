from __future__ import annotations

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.publishing.infra_sql import published_delivery_ids
from iclip.domains.tasks.infra_sql import SqlTaskRepository
from tests.helpers.fork_lineage import make_user
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.tasks import (
    URL,
    People,
    act,
    delivered,
    draft_body,
    drafted,
    insert_task,
    producing,
    started,
    submitted,
    withdraw,
)


async def test_withdrawing_returns_a_claimed_task_to_a_draft_that_can_be_resubmitted(
    people: People,
) -> None:
    task = await producing(people.creator, people.producer)
    task_id = task["id"]
    before = (await people.producer.get(f"{URL}/counts")).json()["claimed"]

    (draft,) = await withdraw(people.creator, task_id)
    assert (draft["number"], draft["status"], draft["title"]) == (task["number"], "draft", None)
    assert (draft["producer"], draft["claimedAt"], draft["submittedAt"]) == (None, None, None)
    assert draft["products"] == task["products"]
    assert [event["kind"] for event in draft["events"]] == ["saved"]
    # 制作人看不到别人的草稿，「我认领的」里也不再有
    assert (await people.producer.get(f"{URL}/{task_id}")).status_code == 404
    assert (await people.producer.get(f"{URL}/counts")).json()["claimed"] == before - 1

    saved = await people.creator.put(
        f"{URL}/{task_id}",
        json={**draft_body(description="改过的描述"), "expectedUpdatedAt": draft["updatedAt"]},
    )
    assert saved.status_code == 200, saved.text
    again = await act(people.creator, task_id, "submit")
    assert (again["number"], again["stage"], again["title"]) == (
        task["number"],
        "submitted",
        task["title"],
    )
    assert (await act(people.stranger, task_id, "claim"))["stage"] == "claimed"


async def test_a_batch_is_withdrawn_or_deleted_as_a_whole(
    people: People, bucket: MemoryObjectStore
) -> None:
    carol, peter = people.creator, people.producer
    queued = await submitted(carol)
    claimed = await producing(carol, peter)
    draft = await drafted(carol)
    in_production = await started(carol, peter, bucket)
    others_draft = await drafted(people.stranger)

    async def statuses() -> list[str]:
        return [
            (await carol.get(f"{URL}/{task['id']}")).json()["task"]["status"]
            for task in (queued, claimed, draft, in_production)
        ]

    before = await statuses()
    for action, undone in (("withdraw", "撤回"), ("delete", "删除")):
        refused = await carol.post(
            f"{URL}/{action}",
            json={"ids": [queued["id"], in_production["id"], others_draft["id"], claimed["id"]]},
        )
        blocked = f"已开始制作的需求单不能{undone}"
        assert refused.status_code == 422
        assert refused.json() == {
            "detail": f"本批需求单未{undone}，请处理提示的问题后重试\n"
            f"#{in_production['number']}：{blocked}\n所选需求单：需求单不存在",
            "code": "task_batch_refused",
            "problems": [
                {
                    "id": in_production["id"],
                    "number": in_production["number"],
                    "message": blocked,
                },
                {"id": others_draft["id"], "number": None, "message": "需求单不存在"},
            ],
        }
        for ids in ([], [queued["id"]] * 2, [str(uuid.uuid4()) for _ in range(21)]):
            assert (await carol.post(f"{URL}/{action}", json={"ids": ids})).status_code == 422
    assert await statuses() == before

    withdrawn = await withdraw(carol, claimed["id"], queued["id"])
    assert [(task["id"], task["status"]) for task in withdrawn] == [
        (claimed["id"], "draft"),
        (queued["id"], "draft"),
    ]
    waiting = await submitted(carol)
    gone = [queued["id"], draft["id"], waiting["id"]]
    deleted = await carol.post(f"{URL}/delete", json={"ids": gone})
    assert deleted.status_code == 204, deleted.text
    for task_id in gone:
        assert (await carol.get(f"{URL}/{task_id}")).status_code == 404
    assert (await carol.get(f"{URL}/{claimed['id']}")).status_code == 200


async def _changes_requested(people: People, bucket: MemoryObjectStore) -> dict[str, Any]:
    task = await delivered(people.creator, people.producer, bucket)
    return await act(people.creator, task["id"], "request-changes", feedback="换个背景")


async def _delivery_withdrawn(people: People, bucket: MemoryObjectStore) -> dict[str, Any]:
    return await started(people.creator, people.producer, bucket)


async def _unclaimed_after_changes(people: People, bucket: MemoryObjectStore) -> dict[str, Any]:
    task = await _changes_requested(people, bucket)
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
async def test_a_task_that_was_ever_delivered_cannot_be_withdrawn_or_deleted(
    people: People,
    bucket: MemoryObjectStore,
    engine: AsyncEngine,
    make: Callable[[People, MemoryObjectStore], Awaitable[dict[str, Any]]],
    status: str,
    stage: str,
) -> None:
    task = await make(people, bucket)
    assert (task["status"], task["stage"]) == (status, stage)
    body = {"ids": [task["id"]]}

    for action, undone in (("withdraw", "撤回"), ("delete", "删除")):
        # 角色仍先于是否开始制作判定
        by_producer = await people.producer.post(f"{URL}/{action}", json=body)
        assert (by_producer.status_code, by_producer.json()["detail"]) == (
            403,
            f"只有下单人可以{undone}需求单",
        )
        refused = await people.creator.post(f"{URL}/{action}", json=body)
        assert (refused.status_code, refused.json()["detail"]) == (
            409,
            f"已开始制作的需求单不能{undone}",
        )
    # 绕过服务层的判断，条件更新本身同样不动
    repo = SqlTaskRepository(engine, published_deliveries=published_delivery_ids())
    ids, creator = [uuid.UUID(task["id"])], uuid.UUID(people.creator_id)
    assert await repo.withdraw(ids, creator=creator, now=datetime.now(UTC)) is None
    assert not await repo.delete(ids, creator=creator)

    after = (await people.creator.get(f"{URL}/{task['id']}")).json()["task"]
    assert (after["status"], after["stage"], after["updatedAt"]) == (
        status,
        stage,
        task["updatedAt"],
    )


async def test_starting_and_withdrawing_at_once_leave_exactly_one_done(engine: AsyncEngine) -> None:
    creator, producer = [await make_user(engine) for _ in range(2)]
    async with engine.begin() as conn:
        task_id = await insert_task(conn, creator=creator, status="producing", producer=producer)
    repo = SqlTaskRepository(engine, published_deliveries=published_delivery_ids())
    now = datetime.now(UTC)
    began, withdrawn = await asyncio.gather(
        repo.start(task_id, producer=producer, now=now),
        repo.withdraw([task_id], creator=creator, now=now),
    )
    assert began == (withdrawn is None)
    task = await repo.get(task_id)
    assert task is not None
    assert task.stage == ("producing" if began else "draft")
