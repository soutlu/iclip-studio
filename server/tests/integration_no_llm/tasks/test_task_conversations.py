from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from datetime import UTC, datetime

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text

from iclip.domains.conversations.repository import MISSING_TASK
from tests.helpers.agents import CONVERSABLE_SEEDS, AgentSeed
from tests.helpers.audit import Plant
from tests.helpers.pg import connected
from tests.helpers.tasks import URL, People, act, drafted, people_of, producing, submitted

CONVERSATIONS = "/conversations"


@pytest.fixture
def agent_seeds() -> tuple[AgentSeed, ...]:
    return CONVERSABLE_SEEDS


@pytest.fixture
async def people(app: FastAPI, pg_url: str) -> AsyncGenerator[People]:
    async with people_of(app, pg_url) as found:
        yield found


async def _open(client: httpx.AsyncClient, task_id: str | None = None) -> httpx.Response:
    body: dict[str, object] = {"agentId": "storyboard"}
    if task_id is not None:
        body["taskId"] = task_id
    return await client.post(CONVERSATIONS, json=body)


async def _attach(client: httpx.AsyncClient, conversation_id: str, task_id: str | None) -> int:
    response = await client.put(f"{CONVERSATIONS}/{conversation_id}/task", json={"taskId": task_id})
    return response.status_code


async def _loose(client: httpx.AsyncClient) -> str:
    opened = await _open(client)
    assert opened.status_code == 201, opened.text
    return str(opened.json()["conversation"]["id"])


async def test_only_the_producer_attaches_while_producing(people: People) -> None:
    task = await producing(people.creator, people.producer)
    task_id = task["id"]

    opened = await _open(people.producer, task_id)
    assert (opened.status_code, opened.json()["conversation"]["taskId"]) == (201, task_id)
    second = await _loose(people.producer)
    assert await _attach(people.producer, second, task_id) == 200
    listed = (await people.producer.get(f"{CONVERSATIONS}/by-task/{task_id}")).json()["items"]
    assert len(listed) == 2

    for outsider in (people.creator, people.stranger):
        refused = await _open(outsider, task_id)
        assert (refused.status_code, refused.json()["detail"]) == (
            403,
            "只有需求单的制作人可以挂对话",
        )
        assert await _attach(outsider, await _loose(outsider), task_id) == 403

    await act(people.producer, task_id, "deliver", deliveryUrl="https://example.com/v")
    closed = await _open(people.producer, task_id)
    assert closed.status_code == 409
    assert await _attach(people.producer, second, None) == 200
    assert await _attach(people.producer, second, task_id) == 409
    # 已挂上的保留
    kept = (await people.producer.get(f"{CONVERSATIONS}/by-task/{task_id}")).json()["items"]
    assert [item["id"] for item in kept] == [opened.json()["conversation"]["id"]]

    await act(people.producer, task_id, "withdraw-delivery")
    assert await _attach(people.producer, second, task_id) == 200


async def test_attaching_never_claims(people: People) -> None:
    task = await submitted(people.creator)
    assert (await _open(people.stranger, task["id"])).status_code == 403
    assert (await _open(people.creator, task["id"])).status_code == 403
    after = (await people.creator.get(f"{URL}/{task['id']}")).json()["task"]
    assert (after["status"], after["producer"]) == ("submitted", None)


async def test_someone_elses_draft_counts_as_missing(people: People) -> None:
    others_draft = await drafted(people.creator)
    for task_id in (others_draft["id"], str(uuid.uuid4())):
        refused = await _open(people.producer, task_id)
        assert (refused.status_code, refused.json()["detail"]) == (422, MISSING_TASK)
        conversation = await _loose(people.producer)
        response = await people.producer.put(
            f"{CONVERSATIONS}/{conversation}/task", json={"taskId": task_id}
        )
        assert (response.status_code, response.json()["detail"]) == (422, MISSING_TASK)
    # 自己的草稿看得到但没有制作人
    assert (await _open(people.creator, others_draft["id"])).status_code == 403


async def test_attaching_a_conversation_starts_production_and_locks_the_task(
    people: People,
) -> None:
    task = await producing(people.creator, people.producer)
    task_id = task["id"]
    assert (task["stage"], task["startedAt"]) == ("claimed", None)
    path = f"{URL}/{task_id}"

    # 建对话因别的原因被拒时，需求单不算开始制作
    refused = await people.producer.post(
        CONVERSATIONS,
        json={"agentId": "storyboard", "taskId": task_id, "collectionId": str(uuid.uuid4())},
    )
    assert refused.status_code == 422
    assert (await people.creator.get(path)).json()["task"]["stage"] == "claimed"

    opened = await _open(people.producer, task_id)
    assert opened.status_code == 201, opened.text
    started = (await people.creator.get(path)).json()["task"]
    assert started["stage"] == "producing"
    assert started["startedAt"] is not None

    async def assert_locked() -> None:
        for action, message in (
            ("withdraw", "已开始制作的需求单不能撤回"),
            ("delete", "已开始制作的需求单不能删除"),
        ):
            response = await people.creator.post(f"{URL}/{action}", json={"ids": [task_id]})
            assert (response.status_code, response.json()["detail"]) == (409, message)

    await assert_locked()
    # 再挂一个对话不改开始时间；解除对话、放弃认领后仍算开始过
    assert await _attach(people.producer, await _loose(people.producer), task_id) == 200
    assert await _attach(people.producer, opened.json()["conversation"]["id"], None) == 200
    released = await act(people.producer, task_id, "unclaim")
    assert (released["status"], released["startedAt"]) == ("submitted", started["startedAt"])
    await assert_locked()
    assert (await act(people.stranger, task_id, "claim"))["stage"] == "producing"


async def test_unclaiming_keeps_history_but_stops_new_attachments(
    people: People, pg_url: str
) -> None:
    task = await producing(people.creator, people.producer)
    task_id = task["id"]
    opened = await _open(people.producer, task_id)
    assert opened.status_code == 201, opened.text
    kept_id = opened.json()["conversation"]["id"]
    async with connected(pg_url) as conn:
        plant = Plant(conn)
        job_id = await plant.video(
            None,
            owner=await plant.user("gen-owner"),
            shot=None,
            created_at=datetime.now(UTC),
            task_id=uuid.UUID(task_id),
        )

    await act(people.producer, task_id, "unclaim")

    def ids(response: httpx.Response) -> list[str]:
        return [item["id"] for item in response.json()["items"]]

    assert ids(await people.producer.get(f"{CONVERSATIONS}/by-task/{task_id}")) == [kept_id]
    assert await _attach(people.producer, await _loose(people.producer), task_id) == 403
    async with connected(pg_url) as conn:
        job_task = await conn.scalar(
            text("SELECT task_id FROM iclip.generation_jobs WHERE id = :id"), {"id": job_id}
        )
    assert str(job_task) == task_id

    await act(people.stranger, task_id, "claim")
    taken = await _open(people.stranger, task_id)
    assert taken.status_code == 201, taken.text
    assert ids(await people.stranger.get(f"{CONVERSATIONS}/by-task/{task_id}")) == [
        taken.json()["conversation"]["id"]
    ]
    assert ids(await people.producer.get(f"{CONVERSATIONS}/by-task/{task_id}")) == [kept_id]


async def test_attaching_someone_elses_conversation_is_not_found(people: People) -> None:
    task = await producing(people.creator, people.producer)
    stranger_conversation = await _loose(people.stranger)
    assert await _attach(people.producer, stranger_conversation, task["id"]) == 404
