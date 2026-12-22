from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

import httpx
from fastapi import FastAPI

from tests.helpers import tasks as task_api
from tests.helpers.auth import (
    login_as_editor,
    register_and_login,
    set_display_name_in_db,
    set_roles_in_db,
)
from tests.helpers.catalog import FakeCatalog, original_url
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.mcp_endpoint import (
    BOOT,
    BUCKET_BASE,
    Tools,
    call_tool,
    grant,
    site,
    stored_cover,
    with_view,
)
from tests.integration_no_llm.mcp_endpoint.conftest import (
    CARD_FILES,
    CATALOG_IMAGES,
    DEMO_IMAGE,
    NAVY_IMAGE,
)

DRAFTS: Final = "ui://video-tasks/drafts.html"
TASK_LIST: Final = "ui://video-tasks/task-list.html"
TASK_REVIEW: Final = "ui://video-tasks/task-review.html"
CARD_TOOLS: Final = {
    "create_video_task_drafts": DRAFTS,
    "get_video_task_drafts": DRAFTS,
    "list_video_tasks": TASK_LIST,
    "get_video_task": TASK_REVIEW,
}
SHARED_TOOLS: Final = {
    "lookup_video_task_style",
    "update_video_task_draft",
    "delete_video_tasks",
    "submit_video_task_drafts",
    "withdraw_video_tasks",
    "accept_video_task",
    "request_video_task_changes",
}
VIEW_TOOLS: Final = {
    "app_get_video_task_drafts_view",
    "app_list_video_tasks_view",
    "app_get_video_task_view",
}
TITLES: Final = {
    "lookup_video_task_style": "查询视频需求单商品款号与颜色",
    "create_video_task_drafts": "创建视频需求单草稿",
    "get_video_task_drafts": "查询视频需求单草稿",
    "update_video_task_draft": "修改视频需求单草稿",
    "submit_video_task_drafts": "正式提交视频需求单",
    "withdraw_video_tasks": "撤回视频需求单",
    "delete_video_tasks": "删除视频需求单",
    "list_video_tasks": "查询视频需求单列表与制作进度",
    "get_video_task": "查看视频需求单详情与交付视频",
    "accept_video_task": "验收通过视频需求单",
    "request_video_task_changes": "提交视频需求单修改意见",
}
READ_ONLY: Final = {"readOnlyHint": True, "openWorldHint": False}
DESTRUCTIVE: Final = {"readOnlyHint": False, "destructiveHint": True, "openWorldHint": False}
ANNOTATIONS: Final = {
    "lookup_video_task_style": READ_ONLY,
    "create_video_task_drafts": {
        "readOnlyHint": False,
        "destructiveHint": False,
        "openWorldHint": True,
    },
    "get_video_task_drafts": READ_ONLY,
    "update_video_task_draft": {
        "readOnlyHint": False,
        "destructiveHint": True,
        "openWorldHint": True,
    },
    "submit_video_task_drafts": DESTRUCTIVE,
    "withdraw_video_tasks": DESTRUCTIVE,
    "delete_video_tasks": DESTRUCTIVE,
    "list_video_tasks": READ_ONLY,
    "get_video_task": READ_ONLY,
    "accept_video_task": DESTRUCTIVE,
    "request_video_task_changes": DESTRUCTIVE,
    "app_get_video_task_drafts_view": READ_ONLY,
    "app_list_video_tasks_view": READ_ONLY,
    "app_get_video_task_view": READ_ONLY,
}
BRIEF: Final = "https://example.com/brief.pdf"
VIEW_ONLY_KEYS: Final = (
    "image_urls",
    "references",
    "generated_at",
    "cover_urls",
    "colors",
    "latest_delivery_file_name",
    "resolved_at",
    "can_write",
    "can_resolve",
    "offset",
    "previous_cursor",
)


def _draft(**overrides: Any) -> dict[str, Any]:
    return {
        "products": [{"style_no": "a1001", "color": "black"}],
        "delivery_type": "成片",
        "business_line": "MKT",
        "deadline": task_api.future().isoformat(),
        "description": "三十秒的上身效果",
    } | overrides


def _steady(value: Any) -> Any:
    """去掉每次都会变的部分，便于比较两次取到的视图：生成时间，以及商品库缩略图每次不同的签名。"""

    if isinstance(value, dict):
        return {key: _steady(item) for key, item in value.items() if key != "generated_at"}
    if isinstance(value, list):
        return [_steady(item) for item in value]
    if isinstance(value, str) and value.startswith(CATALOG_IMAGES):
        return value.split("?", 1)[0]
    return value


def _model_sees_no_view_data(structured: dict[str, Any]) -> None:
    text = json.dumps(structured, ensure_ascii=False)
    assert CATALOG_IMAGES not in text
    for key in VIEW_ONLY_KEYS:
        assert f'"{key}"' not in text, key


async def _tools(client: httpx.AsyncClient, user: httpx.AsyncClient) -> Tools:
    return Tools(client, (await grant(client, user))["access_token"])


async def test_tools_and_card_pages_are_declared_for_the_model_and_the_cards(
    mcp_app: FastAPI, migrated_pg: str, card_pages: Path
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        tools = await _tools(client, alice)

        listed = {tool["name"]: tool for tool in (await tools.rpc("tools/list"))["result"]["tools"]}
        assert listed.keys() == CARD_TOOLS.keys() | SHARED_TOOLS | VIEW_TOOLS
        assert TITLES.keys() == CARD_TOOLS.keys() | SHARED_TOOLS
        assert {name: listed[name]["title"] for name in TITLES} == TITLES
        assert {name: tool["annotations"] for name, tool in listed.items()} == ANNOTATIONS
        for name, uri in CARD_TOOLS.items():
            assert listed[name]["_meta"] == {"ui": {"resourceUri": uri, "visibility": ["model"]}}
        for name in SHARED_TOOLS:
            assert listed[name]["_meta"] == {"ui": {"visibility": ["model", "app"]}}, name
        for name in VIEW_TOOLS:
            assert listed[name]["_meta"] == {"ui": {"visibility": ["app"]}}, name
            assert "title" not in listed[name], name
            assert "generated_at" in listed[name]["outputSchema"]["properties"], name

        ui = {
            "csp": {"resourceDomains": [BUCKET_BASE, CATALOG_IMAGES]},
            "prefersBorder": False,
        }
        resources = (await tools.rpc("resources/list"))["result"]["resources"]
        assert [
            (resource["uri"], resource["name"], resource["mimeType"], resource["_meta"])
            for resource in resources
        ] == [
            (DRAFTS, "需求草稿卡", "text/html;profile=mcp-app", {"ui": ui}),
            (TASK_LIST, "需求查询卡", "text/html;profile=mcp-app", {"ui": ui}),
            (TASK_REVIEW, "需求详情及验收反馈卡", "text/html;profile=mcp-app", {"ui": ui}),
        ]
        assert all(resource["description"] for resource in resources)

        for uri, name in zip((DRAFTS, TASK_LIST, TASK_REVIEW), CARD_FILES, strict=True):
            (content,) = (await tools.rpc("resources/read", {"uri": uri}))["result"]["contents"]
            assert content == {
                "uri": uri,
                "mimeType": "text/html;profile=mcp-app",
                "text": (card_pages / name).read_text(encoding="utf-8"),
                "_meta": {"ui": ui},
            }

        # 页面每次读取时现读文件：构建产物不在时读资源报错，服务照常
        (card_pages / "drafts.html").unlink()
        failed = await tools.rpc("resources/read", {"uri": DRAFTS})
        assert failed["error"]["message"] == "卡片页面「需求草稿卡」尚未构建，暂时无法显示"
        assert "result" in await tools.rpc("resources/read", {"uri": TASK_LIST})


async def test_card_tools_keep_the_model_output_and_add_the_full_view_for_the_card(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
        site(mcp_app) as bob,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        await set_display_name_in_db(migrated_pg, "alice@example.com", "张三")
        await login_as_editor(bob, migrated_pg, username="bob")
        await set_display_name_in_db(migrated_pg, "bob@example.com", "李四")
        granted = await grant(client, alice)
        tools = Tools(client, granted["access_token"])

        created, view = await tools.card(
            "create_video_task_drafts",
            drafts=[
                _draft(
                    products=[
                        {"style_no": "a1001", "color": "black"},
                        {"style_no": task_api.STYLE_NO, "color": "不限颜色"},
                        {"style_no": "zz9", "color": "不限颜色"},
                    ],
                    reference_urls=[BRIEF],
                )
            ],
        )
        (draft,) = created["drafts"]
        assert draft == {
            "number": draft["number"],
            "status": "draft",
            "stage": "draft",
            "stage_label": "草稿",
            "products": [
                {"style_no": "A1001", "color": "black", "brand": "DREAM PAIRS", "ct": "EXC"},
                {"style_no": task_api.STYLE_NO, "color": "不限颜色", "brand": None, "ct": None},
                {"style_no": "ZZ9", "color": "不限颜色", "brand": None, "ct": None},
            ],
        }
        _model_sees_no_view_data(created)
        (shown,) = view["drafts"]
        assert view["generated_at"]
        assert (view["next_cursor"], view["can_write"]) == (None, True)
        # 没上传产品图时取商品库里所选颜色的图（颜色不分大小写），「不限颜色」取这款的第一张图；
        # 商品库里没有的款没有颜色也没有图
        assert _steady(shown["products"]) == [
            {
                "style_no": "A1001",
                "color": "black",
                "brand": "DREAM PAIRS",
                "ct": "EXC",
                "image_urls": [original_url(BOOT)],
                "colors": [{"color": "BLACK", "image_url": original_url(BOOT)}],
            },
            {
                "style_no": task_api.STYLE_NO,
                "color": "不限颜色",
                "brand": None,
                "ct": None,
                "image_urls": [original_url(DEMO_IMAGE)],
                "colors": [
                    {"color": "BLACK", "image_url": original_url(DEMO_IMAGE)},
                    {"color": "NAVY", "image_url": original_url(NAVY_IMAGE)},
                ],
            },
            {
                "style_no": "ZZ9",
                "color": "不限颜色",
                "brand": None,
                "ct": None,
                "image_urls": [],
                "colors": [],
            },
        ]
        assert shown["references"] == [
            {
                "url": BRIEF,
                "source_url": BRIEF,
                "status": "link",
                "duration_ms": None,
                "error": None,
            }
        ]

        # 2026-07-28 协议下 _meta 另有库加的键，视图照样在
        drafts, modern_view = with_view(
            await call_tool(
                client, granted["access_token"], "get_video_task_drafts", {}, modern=True
            )
        )
        _model_sees_no_view_data(drafts)
        assert drafts["drafts"][0]["reference_urls"] == [BRIEF]
        assert drafts["next_cursor"] is None
        assert _steady(modern_view) == _steady(view)

        task = await task_api.delivered(alice, bob, referenceUrls=[BRIEF])
        listed, list_view = await tools.card("list_video_tasks")
        _model_sees_no_view_data(listed)
        (item,) = listed["tasks"]
        assert {key: item[key] for key in ("number", "style_nos", "producer", "version")} == {
            "number": task["number"],
            "style_nos": [task_api.STYLE_NO],
            "producer": "李四",
            "version": 1,
        }
        assert list_view["account"] == "张三" and list_view["next_cursor"] is None
        (row,) = list_view["tasks"]
        assert {key: row[key] for key in item} == item
        assert {key: row[key] for key in row if key not in item} == {
            "cover_urls": [stored_cover(DEMO_IMAGE)],
            "latest_delivery_file_name": None,
            "products": [
                {"style_no": task_api.STYLE_NO, "color": "BLACK", "brand": None, "ct": None}
            ],
            "production_method": "AI",
            "country": "US",
            "platform": "TikTok",
            "duration_seconds": 30,
        }

        detail, detail_view = await tools.card("get_video_task", number=task["number"])
        _model_sees_no_view_data(detail)
        assert detail["reference_urls"] == [BRIEF]
        assert (detail_view["creator"], detail_view["producer"]) == ("张三", "李四")
        assert detail_view["products"] == [
            {
                "style_no": task_api.STYLE_NO,
                "color": "BLACK",
                "brand": None,
                "ct": None,
                "image_urls": [stored_cover(DEMO_IMAGE)],
            }
        ]
        assert detail_view["references"] == shown["references"]
        assert detail_view["deliveries"] == [
            {**detail["deliveries"][0], "producer": "李四", "resolved_at": None}
        ]
        assert detail_view["can_resolve"] is True


async def test_view_tools_give_the_same_views_under_the_same_access_rules(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
        site(mcp_app) as bob,
        site(mcp_app) as viewer,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        await login_as_editor(bob, migrated_pg, username="bob")
        await register_and_login(viewer, username="vera", email="vera@example.com")
        await set_roles_in_db(migrated_pg, "vera@example.com", ["viewer"])
        tools = await _tools(client, alice)
        (draft,) = (await tools.ok("create_video_task_drafts", drafts=[_draft()]))["drafts"]
        delivered = (await task_api.delivered(alice, bob))["number"]
        foreign_draft = (await task_api.drafted(bob))["number"]
        foreign_delivered = (await task_api.delivered(bob, alice))["number"]

        for card, view_tool, arguments in (
            ("get_video_task_drafts", "app_get_video_task_drafts_view", {}),
            (
                "get_video_task_drafts",
                "app_get_video_task_drafts_view",
                {"numbers": [delivered, draft["number"]]},
            ),
            ("list_video_tasks", "app_list_video_tasks_view", {"status": "delivered", "limit": 5}),
            ("get_video_task", "app_get_video_task_view", {"number": delivered}),
        ):
            _, shown = await tools.card(card, **arguments)
            assert _steady(await tools.view(view_tool, **arguments)) == _steady(shown), view_tool

        for number in (foreign_draft, foreign_delivered, 2**63, draft["number"]):
            assert await tools.error("app_get_video_task_view", number=number) == await tools.error(
                "get_video_task", number=number
            ), number
        for number in (foreign_draft, foreign_delivered):
            assert await tools.error(
                "app_get_video_task_drafts_view", numbers=[number]
            ) == await tools.error("get_video_task_drafts", numbers=[number])
        assert (await tools.error("app_get_video_task_view", number=draft["number"]))[1] == {
            "code": "task_is_draft"
        }

        # 查看者能看不能写：视图工具与查看类业务工具一样放行，草稿卡标明不能写
        reader = await _tools(client, viewer)
        empty = await reader.view("app_get_video_task_drafts_view")
        assert (empty["drafts"], empty["can_write"]) == ([], False)
        assert (await reader.card("get_video_task_drafts"))[1]["can_write"] is False
        assert (await reader.view("app_list_video_tasks_view"))["tasks"] == []
        assert await reader.error(
            "app_get_video_task_view", number=delivered
        ) == await reader.error("get_video_task", number=delivered)


async def _deliver_video(
    producer: httpx.AsyncClient, bucket: MemoryObjectStore, task_id: str, file_name: str
) -> None:
    """制作人上传一段视频并作为新一版交付。"""

    signed = await producer.post(
        "/uploads/sign", json={"contentType": "video/mp4", "width": 1080, "height": 1920}
    )
    upload_id = signed.json()["uploadId"]
    await bucket.put_public_object(
        object_key=f"iclip/agent/uploads/{upload_id}.mp4",
        content=b"final-cut",
        content_type="video/mp4",
    )
    confirmed = await producer.post(f"/uploads/{upload_id}/confirm")
    assert confirmed.status_code == 200, confirmed.text
    await task_api.act(
        producer,
        task_id,
        "deliver",
        video={"uploadId": upload_id, "fileName": file_name, "durationMs": 15000},
    )


async def test_rows_show_covers_and_the_latest_video_and_details_show_when_versions_were_resolved(
    mcp_app: FastAPI, migrated_pg: str, bucket: MemoryObjectStore
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
        site(mcp_app) as bob,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        await login_as_editor(bob, migrated_pg, username="bob")
        front, side, back, sole = (
            f"{BUCKET_BASE}/iclip/agent/uploads/{name}.png"
            for name in ("front", "side", "back", "sole")
        )
        # 第一款没有封面；第三款提交时转存商品库的图为封面；有产品图的款以第一张产品图为封面
        task = await task_api.producing(
            alice,
            bob,
            products=[
                {"styleNo": "ZZ1", "color": "不限颜色"},
                {"styleNo": "ZZ2", "color": "不限颜色", "imageUrls": [front]},
                {"styleNo": "A1001", "color": "BLACK"},
                {"styleNo": "ZZ3", "color": "不限颜色", "imageUrls": [side, back]},
                {"styleNo": "ZZ4", "color": "不限颜色", "imageUrls": [sole]},
            ],
        )
        number = task["number"]
        await _deliver_video(bob, bucket, task["id"], "成片-A.mp4")
        before_changes = datetime.now(UTC)
        await task_api.act(alice, task["id"], "request-changes", feedback="背景换成白色")
        after_changes = datetime.now(UTC)
        await _deliver_video(bob, bucket, task["id"], "成片-B.mp4")
        before_withdrawal = datetime.now(UTC)
        await task_api.act(bob, task["id"], "withdraw-delivery")
        after_withdrawal = datetime.now(UTC)
        tools = await _tools(client, alice)

        async def row() -> dict[str, Any]:
            (found,) = (await tools.view("app_list_video_tasks_view"))["tasks"]
            return found

        # 最近一版已撤回，文件名取上一版的；封面按商品顺序，只取前三款有封面的
        shown = await row()
        assert shown["cover_urls"] == [front, stored_cover(BOOT), side]
        assert shown["latest_delivery_file_name"] == f"{task['title']}_V1.mp4"

        detail = await tools.view("app_get_video_task_view", number=number)
        assert detail["can_resolve"] is True
        changes_at, withdrawn_at = (
            datetime.fromisoformat(delivery["resolved_at"]) for delivery in detail["deliveries"]
        )
        assert before_changes <= changes_at <= after_changes
        assert before_withdrawal <= withdrawn_at <= after_withdrawal

        # 新交的一版没带视频时没有文件名，不回退到更早的版本；还没有结论的一版没有结论时刻
        await task_api.act(bob, task["id"], "deliver", deliveryUrl="https://example.com/v3.mp4")
        assert (await row())["latest_delivery_file_name"] is None
        detail = await tools.view("app_get_video_task_view", number=number)
        assert detail["deliveries"][-1]["resolved_at"] is None
        assert detail["can_resolve"] is True

        # 下单人只剩查看权限后不能再验收与提修改意见
        await set_roles_in_db(migrated_pg, "alice@example.com", ["viewer"])
        assert (await tools.view("app_get_video_task_view", number=number))["can_resolve"] is False


def _page(view: dict[str, Any], rows: str) -> tuple[list[int], int, str | None, str | None]:
    """视图里的一页：编号、``offset``、上一页与下一页的游标。"""

    return (
        [row["number"] for row in view[rows]],
        view["offset"],
        view["previous_cursor"],
        view["next_cursor"],
    )


async def test_views_give_the_page_position_from_the_cursor_so_any_page_can_go_back(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
        site(mcp_app) as bob,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        await login_as_editor(bob, migrated_pg, username="bob")
        tools = await _tools(client, alice)

        # 正式需求单：五张待认领，之后两张待验收；按编号从新到旧，待验收的两张排在待认领的前面
        queued = [(await task_api.submitted(alice))["number"] for _ in range(5)]
        for _ in range(2):
            await task_api.delivered(alice, bob)
        newest = sorted(queued, reverse=True)

        async def tasks(**arguments: Any) -> tuple[list[int], int, str | None, str | None]:
            view = await tools.view("app_list_video_tasks_view", limit=2, **arguments)
            return _page(view, "tasks")

        first = await tasks(status="submitted")
        assert first[:3] == (newest[:2], 0, None)
        second = await tasks(status="submitted", cursor=first[3])
        # 第二页之前只数待认领的两张，排在前面的待验收不算；它的上一页是第一页
        assert second[:3] == (newest[2:4], 2, None)
        assert second[1] == first[1] + len(first[0])
        third = await tasks(status="submitted", cursor=second[3])
        assert third == (newest[4:], 4, first[3], None)
        assert third[1] == second[1] + len(second[0])
        assert await tasks(status="submitted", cursor=third[2]) == second
        # 同一个游标不带筛选时，前面的待验收也算
        assert (await tasks(cursor=first[3]))[1] == 4
        # 出卡工具的视图同样带位置，给模型的结果不带
        listed, list_view = await tools.card(
            "list_video_tasks", status="submitted", cursor=second[3], limit=2
        )
        _model_sees_no_view_data(listed)
        assert _page(list_view, "tasks") == third

        # 最后一页的单删除后，那一页空了，位置照样给出，能退回上一页
        await tools.ok("delete_video_tasks", numbers=third[0])
        assert await tasks(status="submitted", cursor=second[3]) == ([], 4, first[3], None)

        # 草稿：每页 20 张，共 41 张
        numbers: list[int] = []
        for size in (20, 20, 1):
            created = await tools.ok(
                "create_video_task_drafts", drafts=[_draft() for _ in range(size)]
            )
            numbers += [draft["number"] for draft in created["drafts"]]
        drafts_first = sorted(numbers, reverse=True)

        async def drafts(**arguments: Any) -> tuple[list[int], int, str | None, str | None]:
            return _page(await tools.view("app_get_video_task_drafts_view", **arguments), "drafts")

        page_one = await drafts()
        assert page_one[:3] == (drafts_first[:20], 0, None)
        page_two = await drafts(cursor=page_one[3])
        assert page_two[:3] == (drafts_first[20:40], 20, None)
        page_three = await drafts(cursor=page_two[3])
        assert page_three == (drafts_first[40:], 40, page_one[3], None)
        assert await drafts(cursor=page_three[2]) == page_two
        found, found_view = await tools.card("get_video_task_drafts", cursor=page_two[3])
        _model_sees_no_view_data(found)
        assert _page(found_view, "drafts") == page_three

        await tools.ok("delete_video_tasks", numbers=[drafts_first[40]])
        assert await drafts(cursor=page_two[3]) == ([], 40, page_one[3], None)
        # 按编号读草稿不分页
        assert await drafts(numbers=drafts_first[:3]) == (drafts_first[:3], 0, None, None)


async def test_searching_pages_through_only_the_matching_tasks(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        tools = await _tools(client, alice)
        # 五张命中、三张没命中，交错着提交
        matching: list[int] = []
        for matches in (True, False, True, False, True, True, False, True):
            style_no = "WAVE-KIT" if matches else "PLAIN-KIT"
            products = [{"styleNo": style_no, "color": "不限颜色"}]
            number = (await task_api.submitted(alice, products=products))["number"]
            if matches:
                matching.append(number)
        newest = sorted(matching, reverse=True)

        async def tasks(**arguments: Any) -> tuple[list[int], int, str | None, str | None]:
            view = await tools.view("app_list_video_tasks_view", query="wave", limit=2, **arguments)
            return _page(view, "tasks")

        # 三页合起来正好是全部命中的单；位置只数命中的，排在前面没命中的不算
        first = await tasks()
        assert first[:3] == (newest[:2], 0, None)
        second = await tasks(cursor=first[3])
        assert second[:3] == (newest[2:4], 2, None)
        third = await tasks(cursor=second[3])
        assert third == (newest[4:], 4, first[3], None)
        assert await tasks(cursor=third[2]) == second
        # 出卡工具带同一个搜索词翻页，这一页与位置相同
        listed, list_view = await tools.card(
            "list_video_tasks", query="wave", cursor=second[3], limit=2
        )
        assert [task["number"] for task in listed["tasks"]] == newest[4:]
        assert _page(list_view, "tasks") == third


async def test_draft_view_shows_no_catalog_colors_while_the_catalog_is_unreadable(
    mcp_app: FastAPI, migrated_pg: str, catalog: FakeCatalog
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        tools = await _tools(client, alice)
        style, style_view = await tools.card("lookup_video_task_style", style_no=" a1001 ")
        assert style == {
            "style_no": "A1001",
            "brand": "DREAM PAIRS",
            "ct": "EXC",
            "colors": ["BLACK"],
        }
        assert _steady(style_view) == {
            "style_no": "A1001",
            "brand": "DREAM PAIRS",
            "ct": "EXC",
            "colors": [{"color": "BLACK", "image_url": original_url(BOOT)}],
        }
        (draft,) = (await tools.ok("create_video_task_drafts", drafts=[_draft()]))["drafts"]

        catalog.failure = "status"
        _, view = await tools.card("get_video_task_drafts", numbers=[draft["number"]])
        (product,) = view["drafts"][0]["products"]
        assert product == {
            "style_no": "A1001",
            "color": "black",
            "brand": "DREAM PAIRS",
            "ct": "EXC",
            "image_urls": [],
            "colors": None,
        }
        assert await tools.error("lookup_video_task_style", style_no="A1001") == (
            "商品资料读取失败，请稍后重试",
            {"code": "style_lookup_unavailable"},
        )
