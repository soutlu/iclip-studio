from __future__ import annotations

import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.tasks.infra_sql import SqlTaskRepository
from iclip.domains.tasks.models import (
    STATUS_CONFIRMED,
    STATUS_DRAFT,
    STATUS_PUBLISHED,
    STATUS_WITHDRAWN,
    TaskStatus,
)
from tests.helpers.agents import AgentSeed
from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.fork_lineage import make_user
from tests.helpers.tasks import INPUTS, STYLE_NO, URL, create, future, make_inputs, make_task


def _body_of(task: dict[str, Any], **overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        key: task[key] for key in ("title", "priority", "deadline", "inputs")
    }
    payload.update(overrides)
    return payload


def _future_iso(days: int = 7) -> str:
    return (datetime.now(UTC) + timedelta(days=days)).isoformat()


async def test_task_crud_ownership_draft_immutability_publish_requirements_and_published_freeze(
    app: FastAPI, client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    assert (await client.get(URL)).status_code == 401
    await login_as_editor(client, pg_url, username="logan")

    # Draft creation, JSONB round-trip, product editing, and style_no immutability
    created = (
        await create(
            client,
            inputs=make_inputs(
                products=[{"style_no": STYLE_NO}, {"style_no": "DEMO24002W"}]
            ).model_dump(),
        )
    ).json()["task"]
    task_id = created["id"]
    inputs = created["inputs"]
    inputs["products"][0].update(
        name="及膝长靴",
        brand="品牌甲",
        category="鞋靴",
        color_name="黑色",
        image_oss_urls=["https://example.com/boots.jpg"],
    )
    saved = await client.put(f"{URL}/{task_id}", json=_body_of(created, inputs=inputs))
    assert saved.status_code == 200, saved.text
    assert saved.json()["task"]["inputs"]["products"] == inputs["products"]
    async with engine.connect() as conn:
        stored = (
            await conn.execute(
                text("SELECT inputs FROM iclip.tasks WHERE id = CAST(:id AS uuid)"),
                {"id": task_id},
            )
        ).scalar_one()
    assert stored == inputs

    for bad_products in (
        [inputs["products"][0]],
        [*inputs["products"], {"style_no": "DEMO24003W"}],
        [inputs["products"][1], inputs["products"][0]],
        [{**inputs["products"][0], "style_no": "OTHER1"}, inputs["products"][1]],
    ):
        refused = await client.put(
            f"{URL}/{task_id}",
            json=_body_of(created, inputs={**inputs, "products": bad_products}),
        )
        assert refused.status_code == 409, bad_products
    after = (await client.get(f"{URL}/{task_id}")).json()["task"]
    assert [item["style_no"] for item in after["inputs"]["products"]] == [STYLE_NO, "DEMO24002W"]

    # Ownership: other editor 403, viewer reads all / writes none, root may edit, owner deletes
    async with make_client(app) as other, make_client(app) as viewer, make_client(app) as root:
        await login_as_editor(other, pg_url, username="mallory")
        assert (await other.put(f"{URL}/{task_id}", json=_body_of(after))).status_code == 403
        assert (await other.delete(f"{URL}/{task_id}")).status_code == 403
        assert (await other.post(f"{URL}/{task_id}/publish")).status_code == 403

        await register_and_login(viewer, username="viewer", email="viewer@example.com")
        assert [item["id"] for item in (await viewer.get(URL)).json()["items"]] == [task_id]
        assert (
            await viewer.post(URL, json={"title": "我也提一个", "inputs": INPUTS})
        ).status_code == 403
        assert (await viewer.delete(f"{URL}/{task_id}")).status_code == 403

        await register_and_login(root, username="root", email="root@example.com")
        await set_roles_in_db(pg_url, "root@example.com", ["root"])
        assert (
            await root.put(f"{URL}/{task_id}", json=_body_of(after, title="主管改名"))
        ).status_code == 200

    assert (await client.delete(f"{URL}/{task_id}")).status_code == 204
    assert (await client.get(f"{URL}/{task_id}")).status_code == 404

    # Publishing requires creative_requirement or at least one supplied media asset
    bare = (await create(client, inputs=make_inputs(creative_requirement="").model_dump())).json()[
        "task"
    ]
    assert (await client.post(f"{URL}/{bare['id']}/publish")).status_code == 422
    assert (
        await client.put(
            f"{URL}/{bare['id']}", json=_body_of(bare, inputs=make_inputs().model_dump())
        )
    ).status_code == 200
    assert (await client.post(f"{URL}/{bare['id']}/publish")).json()["task"][
        "status"
    ] == STATUS_PUBLISHED

    for media in (
        {
            "products": [
                {"style_no": STYLE_NO},
                {"style_no": "DEMO24002W", "image_oss_urls": ["https://example.com/product.jpg"]},
            ]
        },
        {"reference_image_oss_urls": {"model": ["https://example.com/model.jpg"]}},
        {"reference_image_oss_urls": {"outfit": ["https://example.com/outfit.jpg"]}},
        {"reference_image_oss_urls": {"prop": ["https://example.com/prop.jpg"]}},
        {"reference_video_oss_url": "https://example.com/video.mp4"},
    ):
        task = (
            await create(client, inputs=make_inputs(creative_requirement="", **media).model_dump())
        ).json()["task"]
        res = await client.post(f"{URL}/{task['id']}/publish")
        assert res.status_code == 200, (media, res.text)

    # Published task freezes product fields & spec keys while allowing planner edits
    pub = (await create(client, status=STATUS_PUBLISHED, inputs=make_inputs().model_dump())).json()[
        "task"
    ]
    pub_id = pub["id"]
    for field in ("name", "brand", "category", "color_name", "image_oss_urls"):
        broken = (await client.get(f"{URL}/{pub_id}")).json()["task"]
        broken["inputs"]["products"][0][field] = (
            ["https://example.com/new.jpg"] if field == "image_oss_urls" else "new value"
        )
        res = await client.put(f"{URL}/{pub_id}", json=_body_of(broken))
        assert res.status_code == 409 and "products" in res.json()["detail"], field

    for field in ("platform", "video_type", "content_type"):
        broken = (await client.get(f"{URL}/{pub_id}")).json()["task"]
        broken["inputs"]["video_spec"][field] = "changed"
        assert (await client.put(f"{URL}/{pub_id}", json=_body_of(broken))).status_code == 409

    current = (await client.get(f"{URL}/{pub_id}")).json()["task"]
    pub_inputs = current["inputs"]
    pub_inputs["video_spec"].update(duration_seconds=30, aspect_ratio="9:16", resolution="1080p")
    pub_inputs["creative_requirement"] = "新创作要求"
    pub_inputs["reference_image_oss_urls"] = {
        "model": ["https://example.com/model.jpg"],
        "outfit": ["https://example.com/outfit.jpg"],
        "prop": ["https://example.com/prop.jpg"],
    }
    pub_inputs["reference_video_oss_url"] = "https://example.com/video.mp4"
    edited = await client.put(
        f"{URL}/{pub_id}", json=_body_of(current, title="策划师改的标题", deadline=None)
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["task"]["inputs"] == pub_inputs
    assert (edited.json()["task"]["title"], edited.json()["task"]["deadline"]) == (
        "策划师改的标题",
        None,
    )


async def test_task_lifecycle_idempotency_deadlines_claiming_and_state_machine(
    app: FastAPI, client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    user_id = await login_as_editor(client, pg_url, username="logan")
    await set_roles_in_db(pg_url, "logan@example.com", ["root"])

    # Full HTTP lifecycle + idempotent & multi-person claiming
    created = await create(client)
    assert created.status_code == 201
    task = created.json()["task"]
    assert (task["status"], task["assigneeUserIds"]) == ("draft", [])
    assert (await client.post(f"{URL}/{task['id']}/publish")).json()["task"][
        "status"
    ] == "published"

    confirmed = (await client.post(f"{URL}/{task['id']}/confirm")).json()["task"]
    assert (confirmed["status"], confirmed["assigneeUserIds"]) == ("confirmed", [user_id])
    assert (await client.post(f"{URL}/{task['id']}/confirm")).json()["task"]["assigneeUserIds"] == [
        user_id
    ]

    async with make_client(app) as other:
        second_id = await register_and_login(other, username="maya", email="maya@example.com")
        await set_roles_in_db(pg_url, "maya@example.com", ["editor"])
        joined = (await other.post(f"{URL}/{task['id']}/confirm")).json()["task"]
    assert joined["assigneeUserIds"] == [user_id, second_id]
    assert joined["updatedAt"] == confirmed["updatedAt"]

    withdrawn = (await client.post(f"{URL}/{task['id']}/withdraw")).json()["task"]
    assert (withdrawn["status"], withdrawn["assigneeUserIds"]) == (
        "withdrawn",
        [user_id, second_id],
    )
    assert (await client.post(f"{URL}/{task['id']}/withdraw")).status_code == 409

    # Client-minted ID idempotency & deadline rules
    minted = str(uuid.uuid4())
    direct = await create(client, id=minted, status="published", deadline=None)
    assert direct.status_code == 201
    assert (
        direct.json()["task"]["id"],
        direct.json()["task"]["status"],
        direct.json()["task"]["deadline"],
    ) == (
        minted,
        "published",
        None,
    )
    replay = await create(client, id=minted, status="published", deadline=None, title="另一个标题")
    assert replay.status_code == 200 and replay.json()["task"]["title"] == "秋冬新品短视频"

    no_deadline = (await create(client, deadline=None)).json()["task"]
    pub_no_dl = await client.post(f"{URL}/{no_deadline['id']}/publish")
    assert (pub_no_dl.status_code, pub_no_dl.json()["task"]["deadline"]) == (200, None)

    expired = (await create(client, deadline=_future_iso(-1))).json()["task"]
    assert (await client.post(f"{URL}/{expired['id']}/publish")).status_code == 409
    assert (await client.get(f"{URL}/{expired['id']}")).json()["task"]["status"] == "draft"

    # State machine transitions, delete guards, and withdrawn freeze
    repo = SqlTaskRepository(engine)
    owner_uuid = uuid.UUID(user_id)
    transitions: list[tuple[TaskStatus, str, int]] = [
        (STATUS_DRAFT, "confirm", 409),
        (STATUS_DRAFT, "withdraw", 409),
        (STATUS_PUBLISHED, "publish", 409),
        (STATUS_CONFIRMED, "confirm", 200),
        (STATUS_CONFIRMED, "publish", 409),
        (STATUS_WITHDRAWN, "confirm", 409),
        (STATUS_WITHDRAWN, "withdraw", 409),
        (STATUS_PUBLISHED, "confirm", 200),
        (STATUS_PUBLISHED, "withdraw", 200),
        (STATUS_CONFIRMED, "withdraw", 200),
    ]
    for status, action, expected in transitions:
        seeded, _ = await repo.create_if_absent(
            make_task(status=status, creator_user_id=owner_uuid, deadline=future())
        )
        res = await client.post(f"{URL}/{seeded.id}/{action}")
        assert res.status_code == expected, (status, action, res.text)

    for status in (STATUS_PUBLISHED, STATUS_CONFIRMED, STATUS_WITHDRAWN):
        seeded, _ = await repo.create_if_absent(
            make_task(status=status, creator_user_id=owner_uuid, deadline=future())
        )
        assert (await client.delete(f"{URL}/{seeded.id}")).status_code == 409
        if status == STATUS_WITHDRAWN:
            current = (await client.get(f"{URL}/{seeded.id}")).json()["task"]
            assert (
                await client.put(f"{URL}/{seeded.id}", json=_body_of(current))
            ).status_code == 409


async def test_task_listing_filters_cursor_pagination_and_same_moment_tiebreak(
    client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    await login_as_editor(client, pg_url)
    for query in (
        "?status=nonsense",
        "?limit=0",
        "?limit=1000",
        "?cursor=nonsense",
        "?ids=not-a-uuid",
        "?claimedBy=someone-else",
    ):
        assert (await client.get(f"{URL}{query}")).status_code == 422, query
    too_many = tuple(("ids", str(uuid.uuid4())) for _ in range(101))
    assert (await client.get(URL, params=too_many)).status_code == 422

    draft_id = (await create(client, title="草稿")).json()["task"]["id"]
    created = [
        (await create(client, title=f"第 {i} 张", status="published")).json()["task"]["id"]
        for i in range(2)
    ]
    assert (await client.post(f"{URL}/{created[0]}/confirm")).status_code == 200
    assert len((await client.get(f"{URL}?status={STATUS_DRAFT}")).json()["items"]) == 1

    first = (await client.get(URL, params={"limit": 2})).json()
    assert [item["id"] for item in first["items"]] == [created[1], created[0]]
    assert first["total"] == 3 and first["nextCursor"] is not None
    rest = (await client.get(URL, params={"limit": 2, "cursor": first["nextCursor"]})).json()
    assert [item["id"] for item in rest["items"]] == [draft_id]
    assert rest["total"] == 3 and rest["nextCursor"] is None

    batch = (await client.get(URL, params=(("ids", draft_id), ("ids", created[1])))).json()
    assert [item["id"] for item in batch["items"]] == [created[1], draft_id]
    assert batch["total"] == 2

    mine = (await client.get(URL, params={"claimedBy": "me"})).json()
    assert ([item["id"] for item in mine["items"]], mine["total"]) == ([created[0]], 1)

    # Same-moment tiebreak by id
    async with engine.begin() as conn:
        await conn.execute(text("TRUNCATE iclip.tasks CASCADE"))
    low, high = map(str, sorted(uuid.uuid4() for _ in range(2)))
    for minted in (low, high):
        assert (await create(client, id=minted)).status_code == 201
    async with engine.begin() as conn:
        await conn.execute(text("UPDATE iclip.tasks SET created_at = now()"))
    whole = (await client.get(URL, params={"limit": 2})).json()
    p1 = (await client.get(URL, params={"limit": 1})).json()
    p2 = (await client.get(URL, params={"limit": 1, "cursor": p1["nextCursor"]})).json()
    assert [item["id"] for item in whole["items"]] == [high, low]
    assert [item["id"] for page in (p1, p2) for item in page["items"]] == [high, low]


async def test_task_repository_clock_status_guard_and_table_constraints(
    engine: AsyncEngine,
) -> None:
    repo = SqlTaskRepository(engine)
    owner = await make_user(engine)
    stale = datetime.now(UTC) - timedelta(days=365)
    task, _ = await repo.create_if_absent(
        replace(make_task(creator_user_id=owner), created_at=stale, updated_at=stale)
    )
    assert task.created_at.tzinfo is not None
    assert task.created_at > stale + timedelta(days=1)
    assert task.updated_at > stale + timedelta(days=1)

    assert await repo.publish(task.id) is not None
    confirmed = await repo.confirm(task.id, user_id=owner)
    assert confirmed is not None and confirmed.status == "confirmed"
    assert await repo.publish(task.id) is None
    assert await repo.set_status(task.id, expect="published", status="withdrawn") is None
    assert (
        await repo.save(
            task.id, expect="draft", title="改个名", priority=1, deadline=None, inputs=task.inputs
        )
        is None
    )
    assert await repo.delete(task.id, expect="draft") is False
    assert await repo.get(task.id) == confirmed

    insert_sql = text(
        "INSERT INTO iclip.tasks"
        " (id, title, status, priority, deadline, creator_user_id, inputs, created_at, updated_at)"
        " VALUES (gen_random_uuid(), 't', :status, 0, :deadline, :owner,"
        " CAST(:inputs AS jsonb), now(), now())"
    )
    for status, deadline, inputs_json, constraint in (
        ("nonsense", datetime.now(UTC), "{}", "tasks_status_check"),
        ("draft", None, "[]", "tasks_inputs_object_check"),
    ):
        with pytest.raises(DBAPIError) as raised:
            async with engine.begin() as conn:
                await conn.execute(
                    insert_sql,
                    {"status": status, "owner": owner, "deadline": deadline, "inputs": inputs_json},
                )
        assert constraint in str(raised.value)

    creator_only = await make_user(engine)
    await repo.create_if_absent(make_task(creator_user_id=creator_only))
    with pytest.raises(DBAPIError) as fk_raised:
        async with engine.begin() as conn:
            await conn.execute(text("DELETE FROM iclip.users WHERE id = :id"), {"id": creator_only})
    assert "tasks" in str(fk_raised.value)


class TestTaskConversationAttachment:
    @pytest.fixture
    def agent_seeds(self) -> tuple[AgentSeed, ...]:
        return (AgentSeed("storyboard"),)

    async def test_conversation_attachment_claims_published_tasks_only(
        self, client: httpx.AsyncClient, pg_url: str
    ) -> None:
        user_id = await login_as_editor(client, pg_url)

        # Opening a conversation under a published task claims it
        pub_direct = (await create(client, status="published")).json()["task"]
        opened = await client.post(
            "/conversations", json={"agentId": "storyboard", "taskId": pub_direct["id"]}
        )
        assert opened.status_code == 201, opened.text
        after_direct = (await client.get(f"{URL}/{pub_direct['id']}")).json()["task"]
        assert (after_direct["status"], after_direct["assigneeUserIds"]) == ("confirmed", [user_id])

        # Attaching later claims too, and detaching keeps the claim
        pub_later = (await create(client, status="published")).json()["task"]
        conv_id = (await client.post("/conversations", json={"agentId": "storyboard"})).json()[
            "conversation"
        ]["id"]
        assert (
            await client.put(f"/conversations/{conv_id}/task", json={"taskId": pub_later["id"]})
        ).status_code == 200
        assert (await client.get(f"{URL}/{pub_later['id']}")).json()["task"]["assigneeUserIds"] == [
            user_id
        ]
        assert (
            await client.put(f"/conversations/{conv_id}/task", json={"taskId": None})
        ).status_code == 200
        after_detach = (await client.get(f"{URL}/{pub_later['id']}")).json()["task"]
        assert (after_detach["status"], after_detach["assigneeUserIds"]) == ("confirmed", [user_id])

        # Draft or withdrawn tasks are attachable without claiming
        for status, actions in (("draft", ()), ("withdrawn", ("publish", "withdraw"))):
            task = (await create(client)).json()["task"]
            for action in actions:
                assert (await client.post(f"{URL}/{task['id']}/{action}")).status_code == 200
            assert (
                await client.post(
                    "/conversations", json={"agentId": "storyboard", "taskId": task["id"]}
                )
            ).status_code == 201
            after = (await client.get(f"{URL}/{task['id']}")).json()["task"]
            assert (after["status"], after["assigneeUserIds"]) == (status, [])
