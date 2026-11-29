from __future__ import annotations

import uuid
from typing import Any

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.tasks.infra_sql import SqlTaskRepository
from iclip.domains.tasks.models import (
    STATUS_CONFIRMED,
    STATUS_DRAFT,
    STATUS_PUBLISHED,
    STATUS_WITHDRAWN,
    TaskStatus,
)
from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.tasks import STYLE_NO, URL, create, future, make_inputs, make_task


def _body_of(task: dict[str, Any], **overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        key: task[key] for key in ("title", "priority", "deadline", "inputs")
    }
    payload.update(overrides)
    return payload


async def test_draft_editing_ownership_and_style_number_immutability(
    app: FastAPI, client: httpx.AsyncClient, pg_url: str
) -> None:
    assert (await client.get(URL)).status_code == 401
    await login_as_editor(client, pg_url)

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

    async with make_client(app) as other, make_client(app) as root:
        await login_as_editor(other, pg_url, username="mallory")
        assert (await other.put(f"{URL}/{task_id}", json=_body_of(after))).status_code == 403
        assert (await other.delete(f"{URL}/{task_id}")).status_code == 403
        assert (await other.post(f"{URL}/{task_id}/publish")).status_code == 403

        await register_and_login(root, username="root", email="root@example.com")
        await set_roles_in_db(pg_url, "root@example.com", ["root"])
        assert (
            await root.put(f"{URL}/{task_id}", json=_body_of(after, title="主管改名"))
        ).status_code == 200

    assert (await client.delete(f"{URL}/{task_id}")).status_code == 204
    assert (await client.get(f"{URL}/{task_id}")).status_code == 404


async def test_publishing_requires_creative_content_or_supplied_media_asset(
    client: httpx.AsyncClient, pg_url: str
) -> None:
    await login_as_editor(client, pg_url)
    bare = (await create(client, inputs=make_inputs(creative_requirement="").model_dump())).json()[
        "task"
    ]
    assert (await client.post(f"{URL}/{bare['id']}/publish")).status_code == 422

    filled = _body_of(bare, inputs=make_inputs().model_dump())
    assert (await client.put(f"{URL}/{bare['id']}", json=filled)).status_code == 200
    published = await client.post(f"{URL}/{bare['id']}/publish")
    assert published.status_code == 200, published.text
    assert published.json()["task"]["status"] == STATUS_PUBLISHED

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


async def test_published_task_freezes_products_and_spec_keys_but_allows_planner_edits(
    client: httpx.AsyncClient, pg_url: str
) -> None:
    await login_as_editor(client, pg_url)
    task = (
        await create(client, status=STATUS_PUBLISHED, inputs=make_inputs().model_dump())
    ).json()["task"]
    task_id = task["id"]

    for field in ("name", "brand", "category", "color_name", "image_oss_urls"):
        broken = (await client.get(f"{URL}/{task_id}")).json()["task"]
        broken["inputs"]["products"][0][field] = (
            ["https://example.com/new.jpg"] if field == "image_oss_urls" else "new value"
        )
        res = await client.put(f"{URL}/{task_id}", json=_body_of(broken))
        assert res.status_code == 409, field
        assert "products" in res.json()["detail"]

    for field in ("platform", "video_type", "content_type"):
        broken = (await client.get(f"{URL}/{task_id}")).json()["task"]
        broken["inputs"]["video_spec"][field] = "changed"
        assert (await client.put(f"{URL}/{task_id}", json=_body_of(broken))).status_code == 409

    current = (await client.get(f"{URL}/{task_id}")).json()["task"]
    inputs = current["inputs"]
    inputs["video_spec"].update(duration_seconds=30, aspect_ratio="9:16", resolution="1080p")
    inputs["creative_requirement"] = "新创作要求"
    inputs["reference_image_oss_urls"] = {
        "model": ["https://example.com/model.jpg"],
        "outfit": ["https://example.com/outfit.jpg"],
        "prop": ["https://example.com/prop.jpg"],
    }
    inputs["reference_video_oss_url"] = "https://example.com/video.mp4"
    saved = await client.put(
        f"{URL}/{task_id}", json=_body_of(current, title="策划师改的标题", deadline=None)
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["task"]["inputs"] == inputs
    assert (saved.json()["task"]["title"], saved.json()["task"]["deadline"]) == (
        "策划师改的标题",
        None,
    )


async def test_state_machine_transitions_delete_guards_and_withdrawn_freeze(
    client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    owner_id = uuid.UUID(await login_as_editor(client, pg_url))
    await set_roles_in_db(pg_url, "logan@example.com", ["root"])
    repo = SqlTaskRepository(engine)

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
            make_task(status=status, creator_user_id=owner_id, deadline=future())
        )
        res = await client.post(f"{URL}/{seeded.id}/{action}")
        assert res.status_code == expected, (status, action, res.text)

    for status in (STATUS_PUBLISHED, STATUS_CONFIRMED, STATUS_WITHDRAWN):
        seeded, _ = await repo.create_if_absent(
            make_task(status=status, creator_user_id=owner_id, deadline=future())
        )
        assert (await client.delete(f"{URL}/{seeded.id}")).status_code == 409
        if status == STATUS_WITHDRAWN:
            current = (await client.get(f"{URL}/{seeded.id}")).json()["task"]
            assert (
                await client.put(f"{URL}/{seeded.id}", json=_body_of(current))
            ).status_code == 409


async def test_list_filters_by_status_and_rejects_invalid_parameters(
    client: httpx.AsyncClient, pg_url: str
) -> None:
    await login_as_editor(client, pg_url)
    assert (await create(client)).status_code == 201
    assert (await create(client, status=STATUS_PUBLISHED)).status_code == 201

    assert len((await client.get(URL)).json()["items"]) == 2
    assert len((await client.get(f"{URL}?status={STATUS_DRAFT}")).json()["items"]) == 1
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
