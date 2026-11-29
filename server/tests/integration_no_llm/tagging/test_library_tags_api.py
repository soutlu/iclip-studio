from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncGenerator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.common.errors import ValidationFailed
from iclip.domains.tagging.infra_sql import SqlTagStore
from iclip.domains.tagging.models import AI_VALUE_LIMIT
from iclip.domains.tagging.schemas import LibraryTagCreateIn
from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.references import plant_reference, plant_user
from tests.helpers.tagging import plant_entry, tag_id, tagging_service

PREFIX = "测试"


@pytest.fixture
async def scratch(engine: AsyncEngine) -> AsyncGenerator[None]:
    yield
    async with engine.begin() as conn:
        await conn.execute(
            text("DELETE FROM iclip.library_tags WHERE parent_id IS NULL AND name LIKE :prefix"),
            {"prefix": f"{PREFIX}%"},
        )


def find(nodes: list[dict[str, Any]], *path: str) -> dict[str, Any]:
    node: dict[str, Any] = {"children": nodes}
    for name in path:
        (node,) = [one for one in node["children"] if one["name"] == name]
    return node


async def login_as_governor(client: httpx.AsyncClient, pg_url: str) -> None:
    await register_and_login(client, username="root", email="root@example.com")
    await set_roles_in_db(pg_url, "root@example.com", ["root"])


async def create(client: httpx.AsyncClient, **body: Any) -> dict[str, Any]:
    response = await client.post("/library-tags", json=body)
    assert response.status_code == 201, response.text
    return response.json()


async def dimension(client: httpx.AsyncClient, name: str) -> dict[str, Any]:
    (found,) = [
        one
        for one in (await client.get("/library-tags")).json()["dimensions"]
        if one["name"] == name
    ]
    return found


async def plant_values(engine: AsyncEngine, parent: str, count: int) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO iclip.library_tags (id, parent_id, name, position)"
                " SELECT gen_random_uuid(), CAST(:parent AS uuid), '塞' || g, g"
                " FROM generate_series(1, :count) AS g"
            ),
            {"parent": parent, "count": count},
        )


async def ai_value_count(client: httpx.AsyncClient) -> int:
    def size(node: dict[str, Any]) -> int:
        return sum(1 + size(child) for child in node["children"])

    dimensions = (await client.get("/library-tags")).json()["dimensions"]
    return sum(size(one) for one in dimensions if one["autoFill"] == "ai")


async def entry_tags(engine: AsyncEngine, entry_id: uuid.UUID) -> set[uuid.UUID]:
    async with engine.connect() as conn:
        return set(
            (
                await conn.execute(
                    text("SELECT tag_id FROM iclip.library_entry_tags WHERE entry_id = :id"),
                    {"id": entry_id},
                )
            ).scalars()
        )


@pytest.mark.usefixtures("scratch")
async def test_seeded_tree_counts_auth_and_direct_tag_management_grant(
    app: FastAPI, client: httpx.AsyncClient, migrated_pg: str, engine: AsyncEngine
) -> None:
    assert (await client.get("/library-tags")).status_code == 401
    some = str(await tag_id(engine, "场景", "居家/日常放松"))
    calls = (
        ("POST", "/library-tags", {"name": f"{PREFIX}维度"}),
        ("PATCH", f"/library-tags/{some}", {"name": "居家"}),
        ("DELETE", f"/library-tags/{some}", None),
    )
    for method, url, body in calls:
        assert (await client.request(method, url, json=body)).status_code == 401

    user_id = await login_as_editor(client, migrated_pg)
    for method, url, body in calls:
        assert (await client.request(method, url, json=body)).status_code == 403
    assert await tag_id(engine, "场景", "居家/日常放松") == uuid.UUID(some)

    # Seeded tree & hierarchical counts skip removed references
    owner = await plant_user(engine, "maya")
    review = await tag_id(engine, "内容结构", "开箱测评型")
    compare = await tag_id(engine, "内容结构", "开箱测评型", "对比测评")
    unbox = await tag_id(engine, "内容结构", "开箱测评型", "标准开箱流程")
    both = await plant_reference(engine, owner=owner, video_url="https://cdn.example.test/1.mp4")
    await plant_entry(engine, both, tags=[review, compare, unbox])
    child = await plant_reference(engine, owner=owner, video_url="https://cdn.example.test/2.mp4")
    await plant_entry(engine, child, tags=[compare])
    removed = await plant_reference(engine, owner=owner, video_url="https://cdn.example.test/3.mp4")
    await plant_entry(engine, removed, tags=[compare])
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE iclip.references SET deleted_at = now() WHERE id = :id"), {"id": removed}
        )

    dimensions = (await client.get("/library-tags")).json()["dimensions"]
    assert [(one["name"], one["autoFill"]) for one in dimensions] == [
        ("品牌", None),
        ("平台&渠道", None),
        ("品类", "ai"),
        ("场景", "ai"),
        ("内容结构", "ai"),
    ]
    assert [one["name"] for one in find(dimensions, "平台&渠道")["children"]] == [
        "AMZ",
        "DTC",
        "TikTok",
        "INS",
        "ADS",
    ]
    assert len(find(dimensions, "品类")["children"]) == 56
    assert len(find(dimensions, "内容结构")["children"]) == 7
    compare_node = find(dimensions, "内容结构", "开箱测评型", "对比测评")
    assert (compare_node["guide"], compare_node["autoFill"], compare_node["children"]) == (
        "Comparison Battle",
        None,
        [],
    )
    assert find(dimensions, "内容结构", "开箱测评型")["counts"] == {"references": 2, "hitCases": 0}
    assert compare_node["counts"] == {"references": 2, "hitCases": 0}
    assert find(dimensions, "内容结构", "开箱测评型", "标准开箱流程")["counts"] == {
        "references": 1,
        "hitCases": 0,
    }
    assert find(dimensions, "内容结构")["counts"] == {"references": 2, "hitCases": 0}
    assert find(dimensions, "品类")["counts"] == {"references": 0, "hitCases": 0}

    # Direct library_tags:manage grant allows tree mutations without users:manage
    async with make_client(app) as root:
        await login_as_governor(root, migrated_pg)
        granted = await root.patch(
            f"/users/{user_id}", json={"directPermissions": ["library_tags:manage"]}
        )
        assert granted.status_code == 200
        assert granted.json()["user"]["roles"] == ["editor"]
        assert granted.json()["user"]["directPermissions"] == ["library_tags:manage"]

    made = await create(client, name=f"{PREFIX}授权")
    assert (
        await client.patch(f"/library-tags/{made['id']}", json={"name": f"{PREFIX}改名"})
    ).status_code == 200
    assert (await dimension(client, f"{PREFIX}改名"))["id"] == made["id"]
    assert (await client.delete(f"/library-tags/{made['id']}")).status_code == 204
    assert (await client.get("/users")).status_code == 403
    assert (
        await client.patch(f"/users/{user_id}", json={"directPermissions": ["users:manage"]})
    ).status_code == 403


@pytest.mark.usefixtures("scratch")
async def test_tag_hierarchy_ordering_moving_deep_assignment_and_cascade_delete(
    client: httpx.AsyncClient, migrated_pg: str, engine: AsyncEngine
) -> None:
    await login_as_governor(client, migrated_pg)

    # Three-level creation & explicit position ordering
    made = await create(client, name=f"  {PREFIX}结构 ", autoFill="ai", guide=" 选最贴切的 ")
    assert {k: made[k] for k in ("name", "autoFill", "guide", "counts", "children")} == {
        "name": f"{PREFIX}结构",
        "autoFill": "ai",
        "guide": "选最贴切的",
        "counts": {"references": 0, "hitCases": 0},
        "children": [],
    }
    first = await create(client, parentId=made["id"], name="大类甲")
    second = await create(client, parentId=made["id"], name="大类乙", guide="")
    sub = await create(client, parentId=first["id"], name="小类")
    await create(client, parentId=sub["id"], name="具体场景乙")
    await create(client, parentId=sub["id"], name="具体场景甲", position=0)
    front = await create(client, parentId=made["id"], name="大类丙", position=0)
    assert (first["autoFill"], second["guide"], sub["position"], front["position"]) == (
        None,
        None,
        0,
        0,
    )
    tree = await dimension(client, f"{PREFIX}结构")
    assert [(o["name"], o["position"]) for o in tree["children"]] == [
        ("大类丙", 0),
        ("大类甲", 1),
        ("大类乙", 2),
    ]
    assert [
        (o["name"], o["position"], o["guide"])
        for o in tree["children"][1]["children"][0]["children"]
    ] == [("具体场景甲", 0, None), ("具体场景乙", 1, None)]

    # Rename, toggle guide & autoFill, move within siblings
    ch = await create(client, name=f"{PREFIX}渠道")
    a, b, c, d = [await create(client, parentId=ch["id"], name=name) for name in "甲乙丙丁"]
    renamed = await client.patch(
        f"/library-tags/{b['id']}", json={"name": " 乙二 ", "guide": "说明"}
    )
    assert (renamed.status_code, renamed.json()["name"], renamed.json()["guide"]) == (
        200,
        "乙二",
        "说明",
    )
    cleared = (await client.patch(f"/library-tags/{b['id']}", json={"guide": None})).json()
    assert (cleared["name"], cleared["guide"]) == ("乙二", None)
    switched = (await client.patch(f"/library-tags/{ch['id']}", json={"autoFill": "ai"})).json()
    assert switched["autoFill"] == "ai" and [o["name"] for o in switched["children"]] == [
        "甲",
        "乙二",
        "丙",
        "丁",
    ]
    assert (await client.patch(f"/library-tags/{ch['id']}", json={"autoFill": None})).json()[
        "autoFill"
    ] is None

    async def order() -> list[tuple[str, int]]:
        return [
            (o["name"], o["position"])
            for o in (await dimension(client, f"{PREFIX}渠道"))["children"]
        ]

    await client.patch(f"/library-tags/{c['id']}", json={"position": 0})
    assert await order() == [("丙", 0), ("甲", 1), ("乙二", 2), ("丁", 3)]
    await client.patch(f"/library-tags/{a['id']}", json={"position": 99})
    assert await order() == [("丙", 0), ("乙二", 1), ("丁", 2), ("甲", 3)]
    await client.patch(f"/library-tags/{d['id']}", json={"position": -1})
    assert await order() == [("丁", 0), ("丙", 1), ("乙二", 2), ("甲", 3)]

    # Deep assignment, filtering, counting, and cascading delete off entries
    sc = await create(client, name=f"{PREFIX}场景", autoFill="ai")
    city = await create(client, parentId=sc["id"], name="城市")
    commute = await create(client, parentId=city["id"], name="通勤")
    walk = await create(client, parentId=commute["id"], name="步行")
    other_cat = await create(client, parentId=sc["id"], name="郊外")
    kept = await tag_id(engine, "场景", "居家/日常放松")
    owner = await plant_user(engine, "maya")
    r1 = await plant_reference(engine, owner=owner, video_url="https://cdn.example.test/1.mp4")
    r2 = await plant_reference(engine, owner=owner, video_url="https://cdn.example.test/2.mp4")
    r3 = await plant_reference(engine, owner=owner, video_url="https://cdn.example.test/3.mp4")
    for rid, tags in (
        (r1, [city["id"], commute["id"], walk["id"], str(kept)]),
        (r2, [walk["id"]]),
        (r3, [other_cat["id"]]),
    ):
        assigned = await client.put(f"/references/videos/{rid}/tags", json={"tagIds": tags})
        assert assigned.status_code == 200 and set(assigned.json()["tagIds"]) == set(tags)

    sc_tree = await dimension(client, f"{PREFIX}场景")
    assert sc_tree["counts"] == {"references": 3, "hitCases": 0}
    for level in (
        sc_tree["children"][0],
        sc_tree["children"][0]["children"][0],
        sc_tree["children"][0]["children"][0]["children"][0],
    ):
        assert level["counts"] == {"references": 2, "hitCases": 0}
    for tag in (city, commute, walk):
        listed = (await client.get("/references/videos", params={"tags": tag["id"]})).json()
        assert ({i["id"] for i in listed["items"]}, listed["total"]) == ({str(r1), str(r2)}, 2)

    assert (await client.delete(f"/library-tags/{commute['id']}")).status_code == 204
    assert set((await client.get(f"/references/videos/{r1}")).json()["tagIds"]) == {
        city["id"],
        str(kept),
    }
    assert (await client.get(f"/references/videos/{r2}")).json()["tagIds"] == []

    assert (await client.delete(f"/library-tags/{sc['id']}")).status_code == 204
    assert f"{PREFIX}场景" not in [
        o["name"] for o in (await client.get("/library-tags")).json()["dimensions"]
    ]
    async with engine.connect() as conn:
        left = (
            await conn.execute(
                text("SELECT count(*) FROM iclip.library_entry_tags WHERE tag_id = :id"),
                {"id": other_cat["id"]},
            )
        ).scalar_one()
    assert left == 0


@pytest.mark.usefixtures("scratch")
async def test_tag_validation_ai_value_limit_and_table_uniqueness(
    client: httpx.AsyncClient, migrated_pg: str, engine: AsyncEngine
) -> None:
    await login_as_governor(client, migrated_pg)
    made = await create(client, name=f"{PREFIX}结构")
    value = await create(client, parentId=made["id"], name="大类")
    sub = await create(client, parentId=value["id"], name="小类")
    last = await create(client, parentId=sub["id"], name="具体场景")

    cases: list[tuple[str, str, dict[str, Any], str]] = [
        ("POST", "", {"name": "   "}, "请填写名称"),
        ("POST", "", {"name": "字" * 51}, "名称最多 50 个字"),
        ("POST", "", {"name": f"{PREFIX}长", "guide": "字" * 1001}, "判断说明最多 1000 个字"),
        ("POST", "", {"name": "x", "parentId": str(uuid.uuid4())}, "上级标签不存在"),
        ("POST", "", {"name": "再一层", "parentId": last["id"]}, "标签最多三级"),
        ("POST", "", {"name": "品类"}, "已有名为「品类」的维度"),
        ("POST", "", {"name": "小类", "parentId": made["id"]}, f"「{PREFIX}结构」中已有「小类」"),
        ("POST", "", {"name": "大类", "parentId": value["id"]}, f"「{PREFIX}结构」中已有「大类」"),
        ("POST", "", {"name": "新", "parentId": made["id"], "autoFill": "ai"}, "只有维度可设"),
        ("PATCH", f"/{value['id']}", {"autoFill": "ai"}, "只有维度可设为 AI 打标"),
        ("PATCH", f"/{sub['id']}", {"name": "大类"}, f"「{PREFIX}结构」中已有「大类」"),
        ("PATCH", f"/{made['id']}", {"name": "内容结构"}, "已有名为「内容结构」的维度"),
        ("PATCH", f"/{made['id']}", {"name": ""}, "请填写名称"),
    ]
    for method, path, body, reason in cases:
        res = await client.request(method, f"/library-tags{path}", json=body)
        assert res.status_code == 422 and reason in res.json()["detail"], (body, res.text)
    assert (
        await client.patch(f"/library-tags/{sub['id']}", json={"parentId": made["id"]})
    ).status_code == 422
    missing = uuid.uuid4()
    assert (await client.patch(f"/library-tags/{missing}", json={"name": "x"})).status_code == 404
    assert (await client.delete(f"/library-tags/{missing}")).status_code == 404

    # DB uniqueness error maps to ValidationFailed (422)
    with pytest.raises(ValidationFailed, match="同一上级下已有同名标签"):
        async with SqlTagStore(engine).edit() as writer:
            await writer.insert(
                uuid.uuid4(),
                parent_id=uuid.UUID(made["id"]),
                name="大类",
                guide=None,
                auto_fill=None,
                position=1,
            )

    # AI value limit
    ai = await create(client, name=f"{PREFIX}AI", autoFill="ai")
    await plant_values(engine, ai["id"], AI_VALUE_LIMIT - await ai_value_count(client))
    assert await ai_value_count(client) == AI_VALUE_LIMIT
    full = await client.post("/library-tags", json={"parentId": ai["id"], "name": "多一个"})
    assert full.status_code == 422 and f"最多 {AI_VALUE_LIMIT} 个" in full.json()["detail"]

    manual = await create(client, name=f"{PREFIX}人工")
    await create(client, parentId=manual["id"], name="人工维度不受限")
    switched = await client.patch(f"/library-tags/{manual['id']}", json={"autoFill": "ai"})
    assert (
        switched.status_code == 422 and f"超过上限 {AI_VALUE_LIMIT} 个" in switched.json()["detail"]
    )
    assert (await client.delete(f"/library-tags/{ai['id']}")).status_code == 204
    assert (
        await client.patch(f"/library-tags/{manual['id']}", json={"autoFill": "ai"})
    ).status_code == 200


@pytest.mark.usefixtures("scratch")
async def test_a_concurrent_add_waits_and_then_sees_the_other_name(
    client: httpx.AsyncClient, migrated_pg: str, engine: AsyncEngine
) -> None:
    await login_as_governor(client, migrated_pg)
    made = await create(client, name=f"{PREFIX}结构")
    value = await create(client, parentId=made["id"], name="大类")
    service = tagging_service(engine)

    async with SqlTagStore(engine).edit() as first:
        second = asyncio.create_task(
            service.create(LibraryTagCreateIn(parent_id=uuid.UUID(value["id"]), name="撞名"))
        )
        await asyncio.sleep(0.15)
        assert not second.done()
        await first.insert(
            uuid.uuid4(),
            parent_id=uuid.UUID(made["id"]),
            name="撞名",
            guide=None,
            auto_fill=None,
            position=1,
        )

    with pytest.raises(ValidationFailed, match=f"「{PREFIX}结构」中已有「撞名」"):
        await second
