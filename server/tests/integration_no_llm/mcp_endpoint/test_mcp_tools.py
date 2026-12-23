from __future__ import annotations

import json
import uuid
from datetime import datetime
from typing import Any, Final

import httpx
from fastapi import FastAPI
from sqlalchemy import text

from iclip.common.time import business_date
from tests.helpers import tasks as task_api
from tests.helpers.auth import (
    login_as_editor,
    register_and_login,
    set_display_name_in_db,
    set_roles_in_db,
)
from tests.helpers.catalog import FakeCatalog, FakeCatalogStyle
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.mcp_endpoint import BOOT, BUCKET_BASE, Tools, grant, site, stored_cover
from tests.helpers.pg import connected
from tests.helpers.task_deliveries import replace_video_with_link

VIDEO: Final = "https://vm.tiktok.com/ZMfake01/"
BRIEF: Final = "https://example.com/brief.pdf"
IMAGE: Final = f"{BUCKET_BASE}/iclip/agent/uploads/mine.png"
VIEWER_REFUSED: Final = "当前账号是查看者，不能执行该操作，请联系管理员调整角色"


def _draft(**overrides: Any) -> dict[str, Any]:
    """一张可以直接提交的草稿（MCP 形状）。"""

    return {
        "products": [{"style_no": "A1001", "color": "BLACK"}],
        "delivery_type": "成片",
        "business_line": "MKT",
        "deadline": task_api.future().isoformat(),
        "description": "三十秒的上身效果",
    } | overrides


async def _tools(client: httpx.AsyncClient, user: httpx.AsyncClient) -> Tools:
    return Tools(client, (await grant(client, user))["access_token"])


async def _tasks_created_by(pg_url: str, user_id: str) -> int:
    async with connected(pg_url) as conn:
        found = await conn.execute(
            text("SELECT count(*) FROM iclip.tasks WHERE creator_user_id = CAST(:id AS uuid)"),
            {"id": user_id},
        )
        return int(found.scalar_one())


_OF_NUMBER: Final = "task_id = (SELECT id FROM iclip.tasks WHERE number = :number)"


async def _references(pg_url: str, number: int) -> list[tuple[Any, ...]]:
    async with connected(pg_url) as conn:
        found = await conn.execute(
            text(
                "SELECT id, status, source_url, url FROM iclip.task_references"
                f" WHERE {_OF_NUMBER} ORDER BY position"
            ),
            {"number": number},
        )
        return [tuple(row) for row in found]


async def _images(pg_url: str, number: int) -> list[list[str]]:
    async with connected(pg_url) as conn:
        found = await conn.execute(
            text(
                f"SELECT image_urls FROM iclip.task_products WHERE {_OF_NUMBER} ORDER BY position"
            ),
            {"number": number},
        )
        return [list(urls) for urls in found.scalars()]


async def _updated_at(pg_url: str, number: int) -> datetime:
    async with connected(pg_url) as conn:
        found = await conn.execute(
            text("SELECT updated_at FROM iclip.tasks WHERE number = :number"), {"number": number}
        )
        return found.scalar_one()


_FACTS_UNREADABLE: Final = ("商品资料读取失败，请稍后重试", {"code": "invalid"})


async def test_drafts_are_checked_edited_and_submitted_before_they_become_tasks(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        await set_display_name_in_db(migrated_pg, "alice@example.com", "张三")
        tools = await _tools(client, alice)
        deadline = task_api.future().isoformat()

        first, second, third = (
            await tools.ok(
                "create_video_task_drafts",
                drafts=[
                    _draft(
                        products=[
                            {"style_no": " a1001 ", "color": "black"},
                            {"style_no": "zz9", "color": "不限颜色"},
                        ],
                        delivery_type="混剪",
                        business_line="AMZ",
                        deadline=deadline,
                        platform="TikTok",
                        duration_seconds=30,
                        reference_urls=[VIDEO, BRIEF, BRIEF],
                    ),
                    _draft(description="单独一条"),
                    _draft(description="不要了"),
                ],
            )
        )["drafts"]
        number = first["number"]
        assert first == {
            "number": number,
            "status": "draft",
            "stage": "draft",
            "stage_label": "草稿",
            "products": [
                {"style_no": "A1001", "color": "black", "brand": "DREAM PAIRS", "ct": "EXC"},
                {"style_no": "ZZ9", "color": "不限颜色", "brand": None, "ct": None},
            ],
        }

        # 网页端为第一款传了产品图，短视频链接已转存（转存由后台队列完成，这里直接写库）
        video_id = (await _references(migrated_pg, number))[0][0]
        stored = f"{BUCKET_BASE}/iclip/agent/task-references/{video_id}.mp4"
        async with connected(migrated_pg) as conn:
            await conn.execute(
                text(
                    "UPDATE iclip.task_products SET image_urls = CAST(:urls AS jsonb)"
                    f" WHERE {_OF_NUMBER} AND position = 0"
                ),
                {"urls": json.dumps([IMAGE]), "number": number},
            )
            await conn.execute(
                text(
                    "UPDATE iclip.task_references SET status = 'ready', url = :url WHERE id = :id"
                ),
                {"url": stored, "id": video_id},
            )
        references = await _references(migrated_pg, number)

        drafts = (await tools.ok("get_video_task_drafts"))["drafts"]
        assert [draft["number"] for draft in drafts] == [third["number"], second["number"], number]
        assert drafts[2].pop("created_at")
        assert drafts[2] == {
            "number": number,
            "title": None,
            "status": "draft",
            "stage": "draft",
            "stage_label": "草稿",
            "products": first["products"],
            "delivery_type": "混剪",
            "production_method": "AI",
            "business_line": "AMZ",
            "deadline": deadline,
            "description": "三十秒的上身效果",
            "country": "US",
            "platform": "TikTok",
            "duration_seconds": 30,
            "reference_urls": [stored, BRIEF],
        }

        # 只改一个字段：业务线、产品图与参考项原样保留，参考项不重建、不重新转存
        updated = await tools.ok(
            "update_video_task_draft", number=number, changes={"description": "改成四十五秒"}
        )
        assert updated == {
            "number": number,
            "status": "draft",
            "stage": "draft",
            "stage_label": "草稿",
        }
        assert await _references(migrated_pg, number) == references
        assert await _images(migrated_pg, number) == [[IMAGE], []]

        # 整体替换商品：款号相同的保留产品图，新款号不继承别的款的图
        replaced = await tools.ok(
            "update_video_task_draft",
            number=number,
            changes={
                "products": [
                    {"style_no": "B2002", "color": "不限颜色"},
                    {"style_no": "a1001", "color": "BLACK"},
                ]
            },
        )
        assert replaced["products"] == [
            {"style_no": "B2002", "color": "不限颜色", "brand": None, "ct": None},
            {"style_no": "A1001", "color": "BLACK", "brand": "DREAM PAIRS", "ct": "EXC"},
        ]
        assert await _images(migrated_pg, number) == [[], [IMAGE]]

        await tools.ok("delete_video_tasks", numbers=[third["number"]])
        assert [
            draft["number"] for draft in (await tools.ok("get_video_task_drafts"))["drafts"]
        ] == [
            second["number"],
            number,
        ]

        # 草稿不算正式需求单
        assert (await tools.ok("list_video_tasks"))["tasks"] == []
        sentence, error = await tools.error("get_video_task", number=number)
        assert error == {"code": "task_is_draft"}
        assert "get_video_task_drafts" in sentence

        submitted = (
            await tools.ok("submit_video_task_drafts", numbers=[number, second["number"]])
        )["tasks"]
        title = submitted[0]["title"]
        submitted_head = {"status": "submitted", "stage": "submitted", "stage_label": "待认领"}
        assert submitted == [
            {"number": number, "title": title, "style_nos": ["B2002", "A1001"]} | submitted_head,
            {
                "number": second["number"],
                "title": submitted[1]["title"],
                "style_nos": ["A1001"],
            }
            | submitted_head,
        ]

        listed = (await tools.ok("list_video_tasks"))["tasks"]
        assert [
            (task["number"], task["style_nos"], task["producer"], task["delivery_type"])
            for task in listed
        ] == [
            (second["number"], ["A1001"], None, "成片"),
            (number, ["B2002", "A1001"], None, "混剪"),
        ]
        # 没有产品图的款提交时以缩小权限后的调用者名义转存了封面；get_video_task 不给图片地址，经 HTTP 核对
        mine = (await alice.get(task_api.URL, params={"scope": "mine"})).json()["items"]
        assert [task["products"][0]["coverUrl"] for task in mine] == [stored_cover(BOOT), None]

        detail = await tools.ok("get_video_task", number=number)
        day = business_date(datetime.fromisoformat(detail["submitted_at"]))
        assert title == f"{day:%Y%m%d}_B2002_TikTok_{number}_US"
        assert {key: detail[key] for key in detail if not key.endswith("_at")} == {
            "number": number,
            "title": title,
            "status": "submitted",
            "stage": "submitted",
            "stage_label": "待认领",
            "creator": "张三",
            "producer": None,
            "products": replaced["products"],
            "delivery_type": "混剪",
            "production_method": "AI",
            "business_line": "AMZ",
            "deadline": deadline,
            "description": "改成四十五秒",
            "country": "US",
            "platform": "TikTok",
            "duration_seconds": 30,
            "reference_urls": [stored, BRIEF],
            "version": None,
            "deliveries": [],
        }
        assert detail["claimed_at"] is None

        # 按编号查草稿时，已提交的单如实给出当前状态与标题
        (again,) = (await tools.ok("get_video_task_drafts", numbers=[number]))["drafts"]
        assert (again["status"], again["stage_label"], again["title"]) == (
            "submitted",
            "待认领",
            title,
        )

        # 已提交的单改商品先按状态拒绝，不先报颜色问题
        assert await tools.error(
            "update_video_task_draft",
            number=number,
            changes={"products": [{"style_no": "A1001", "color": "RED"}]},
        ) == ("需求单提交后不能再修改", {"code": "conflict"})


async def test_drafts_are_read_a_page_at_a_time_or_by_number(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        tools = await _tools(client, alice)
        numbers: list[int] = []
        for size in (20, 1):
            created = await tools.ok(
                "create_video_task_drafts", drafts=[_draft() for _ in range(size)]
            )
            numbers += [draft["number"] for draft in created["drafts"]]
        newest_first = sorted(numbers, reverse=True)

        def shown(page: dict[str, Any]) -> tuple[list[int], str | None]:
            return [draft["number"] for draft in page["drafts"]], page["next_cursor"]

        first, first_view = await tools.card("get_video_task_drafts")
        cursor = first["next_cursor"]
        assert cursor is not None
        assert shown(first) == shown(first_view) == (newest_first[:20], cursor)
        rest, rest_view = await tools.card("get_video_task_drafts", cursor=cursor)
        assert shown(rest) == shown(rest_view) == (newest_first[20:], None)
        # 卡片的视图工具同样分页
        assert shown(await tools.view("app_get_video_task_drafts_view")) == (
            newest_first[:20],
            cursor,
        )
        assert shown(await tools.view("app_get_video_task_drafts_view", cursor=cursor)) == (
            newest_first[20:],
            None,
        )

        # 按编号查询按给的顺序返回，不分页
        picked = [numbers[0], numbers[20], numbers[5]]
        assert shown(await tools.ok("get_video_task_drafts", numbers=picked)) == (picked, None)

        for name in ("get_video_task_drafts", "app_get_video_task_drafts_view"):
            assert await tools.error(name, numbers=picked, cursor=cursor) == (
                "numbers 与 cursor 不能同时传：按编号查询时不传 cursor，继续翻页时不传 numbers",
                {"code": "invalid"},
            ), name


async def test_one_draft_with_a_color_outside_the_catalog_stops_the_whole_batch(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
    ):
        alice_id = await login_as_editor(alice, migrated_pg, username="alice")
        tools = await _tools(client, alice)

        sentence, error = await tools.error(
            "create_video_task_drafts",
            drafts=[_draft(), _draft(products=[{"style_no": "a1001", "color": "RED"}])],
        )
        problem = "第 1 款商品 A1001 没有颜色「RED」，可选颜色：BLACK"
        assert sentence == f"本批需求单未创建，请处理提示的问题后重试\n第 2 张草稿：{problem}"
        assert error == {
            "code": "task_batch_refused",
            "problems": [{"draft": 2, "code": "invalid", "message": problem}],
        }

        # 商品库里没有的款号先于颜色报出，一张里的几款一次列全；「不限颜色」的款同样要查
        made_up = [
            {"style_no": "x1001x", "color": "BLACK"},
            {"style_no": "A1001", "color": "BLACK"},
            {"style_no": "y2002y", "color": "不限颜色"},
        ]
        sentence, error = await tools.error(
            "create_video_task_drafts",
            drafts=[_draft(), _draft(products=made_up), _draft(products=made_up[2:])],
        )
        problems = [
            "商品库里没有款号 X1001X、Y2002Y，请核对款号",
            "商品库里没有款号 Y2002Y，请核对款号",
        ]
        assert sentence == (
            "本批需求单未创建，请处理提示的问题后重试\n"
            f"第 2 张草稿：{problems[0]}\n第 3 张草稿：{problems[1]}"
        )
        assert error == {
            "code": "task_batch_refused",
            "problems": [
                {"draft": 2, "code": "invalid", "message": problems[0]},
                {"draft": 3, "code": "invalid", "message": problems[1]},
            ],
        }

        # 内容本身不合格（同一张里有重复的商品）同样按第几张草稿指出
        duplicated = [
            {"style_no": "a1001", "color": "BLACK"},
            {"style_no": " A1001 ", "color": "BLACK"},
        ]
        sentence, _ = await tools.error(
            "create_video_task_drafts", drafts=[_draft(), _draft(products=duplicated)]
        )
        assert sentence == (
            "本批需求单未创建，请处理提示的问题后重试\n"
            "第 2 张草稿：products: 同一张需求单里，款号和颜色都相同的商品不能重复"
        )

        # 商品里多传的字段（如产品图）要报错，不能丢掉后照常建单
        with_images = [{"style_no": "A1001", "color": "BLACK", "image_urls": [IMAGE]}]
        await tools.error("create_video_task_drafts", drafts=[_draft(products=with_images)])

        assert await _tasks_created_by(migrated_pg, alice_id) == 0


async def test_web_drafts_missing_a_business_line_or_a_catalog_style_are_not_submitted(
    mcp_app: FastAPI, migrated_pg: str
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        tools = await _tools(client, alice)
        # 网页端存的草稿可以先不选业务线，也不查款号在不在商品库里
        number = (await task_api.drafted(alice, businessLine=None))["number"]
        made_up = (
            await task_api.drafted(alice, products=[{"styleNo": "X1001X", "color": "BLACK"}])
        )["number"]

        # 查看存着这种款号的草稿照常显示，品牌与 CT 为空
        (shown,) = (await tools.ok("get_video_task_drafts", numbers=[made_up]))["drafts"]
        assert shown["products"] == [
            {"style_no": "X1001X", "color": "BLACK", "brand": None, "ct": None}
        ]

        sentence, error = await tools.error("submit_video_task_drafts", numbers=[number, made_up])
        missing = "商品库里没有款号 X1001X，请核对款号"
        assert sentence == (
            "本批需求单未提交，请处理提示的问题后重试\n"
            f"#{number}：须选择业务线\n#{made_up}：{missing}"
        )
        assert error == {
            "code": "task_batch_refused",
            "problems": [
                {"number": number, "code": "invalid", "message": "须选择业务线"},
                {"number": made_up, "code": "invalid", "message": missing},
            ],
        }


async def test_arguments_outside_the_declared_limits_are_refused_without_writing(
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
        tools = await _tools(client, alice)
        (draft,) = (await tools.ok("create_video_task_drafts", drafts=[_draft()]))["drafts"]
        number = draft["number"]
        delivered = (await task_api.delivered(alice, bob, bucket))["number"]

        # 布尔值不当作编号 1，起草缺业务线、时长不足下限、意见全是空白都在工具运行前被入参校验拒绝：业务报错
        # 都带错误码，入参校验的报错没有
        without_business_line = {
            key: value for key, value in _draft().items() if key != "business_line"
        }
        for name, arguments in (
            ("submit_video_task_drafts", {"numbers": [True]}),
            ("create_video_task_drafts", {"drafts": [without_business_line]}),
            ("update_video_task_draft", {"number": number, "changes": {"duration_seconds": 2}}),
            (
                "request_video_task_changes",
                {"number": delivered, "expected_version": 1, "feedback": "   "},
            ),
            ("list_video_tasks", {"query": "A" * 65}),
            ("app_list_video_tasks_view", {"query": "A" * 65}),
        ):
            _, error = await tools.error(name, **arguments)
            assert error == {}, name

        (kept,) = (await tools.ok("get_video_task_drafts", numbers=[number]))["drafts"]
        assert (kept["status"], kept["duration_seconds"]) == ("draft", None)
        detail = await tools.ok("get_video_task", number=delivered)
        assert (detail["status"], detail["deliveries"][0]["outcome"]) == ("delivered", None)


async def test_accepting_or_sending_back_needs_the_version_the_user_saw(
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
        task = await task_api.delivered(alice, bob, bucket)
        await task_api.act(alice, task["id"], "request-changes", feedback="换个背景")
        await task_api.deliver_video(bob, bucket, task["id"])
        tools = await _tools(client, alice)
        number = task["number"]

        for name, arguments in (
            ("accept_video_task", {}),
            ("request_video_task_changes", {"feedback": "再亮一点"}),
        ):
            sentence, error = await tools.error(
                name, number=number, expected_version=1, **arguments
            )
            assert (sentence, error) == (
                "交付内容已更新至第 2 版，请查看最新版本后重新确认",
                {"code": "task_delivery_changed"},
            )

        sent_back = await tools.ok(
            "request_video_task_changes", number=number, expected_version=2, feedback="再亮一点"
        )
        assert sent_back == {
            "number": number,
            "status": "producing",
            "stage": "changes_requested",
            "stage_label": "待修改",
            "version": 2,
            "outcome": "changes_requested",
        }

        await task_api.deliver_video(bob, bucket, task["id"])
        assert await tools.ok("accept_video_task", number=number, expected_version=3) == {
            "number": number,
            "status": "accepted",
            "stage": "accepted",
            "stage_label": "已验收",
            "version": 3,
            "outcome": "accepted",
        }


async def test_tasks_of_others_do_not_exist_and_viewers_only_read(
    mcp_app: FastAPI, migrated_pg: str, bucket: MemoryObjectStore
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
        viewer_id = await register_and_login(viewer, username="vera", email="vera@example.com")
        await set_roles_in_db(migrated_pg, "vera@example.com", ["viewer"])
        foreign_draft = await task_api.drafted(bob)
        foreign_delivered = await task_api.delivered(bob, bob, bucket)
        tools = await _tools(client, alice)

        for number in (foreign_draft["number"], foreign_delivered["number"], 2**63):
            for name, arguments in (
                ("get_video_task", {"number": number}),
                ("get_video_task_drafts", {"numbers": [number]}),
                ("update_video_task_draft", {"number": number, "changes": {"description": "改"}}),
                ("withdraw_video_tasks", {"numbers": [number]}),
                ("delete_video_tasks", {"numbers": [number]}),
                ("submit_video_task_drafts", {"numbers": [number]}),
                ("accept_video_task", {"number": number, "expected_version": 1}),
                (
                    "request_video_task_changes",
                    {"number": number, "expected_version": 1, "feedback": "改"},
                ),
            ):
                sentence, _ = await tools.error(name, **arguments)
                assert "需求单不存在" in sentence, (name, number)
        untouched = (await bob.get(f"{task_api.URL}/{foreign_draft['id']}")).json()["task"]
        assert (untouched["status"], untouched["description"]) == (
            "draft",
            foreign_draft["description"],
        )
        assert (await bob.get(f"{task_api.URL}/{foreign_delivered['id']}")).json()["task"][
            "status"
        ] == "delivered"

        reader = await _tools(client, viewer)
        assert (await reader.ok("list_video_tasks"))["tasks"] == []
        assert (await reader.ok("get_video_task_drafts"))["drafts"] == []
        for name, arguments in (
            ("lookup_video_task_style", {"style_no": "A1001"}),
            ("create_video_task_drafts", {"drafts": [_draft()]}),
            ("update_video_task_draft", {"number": 1, "changes": {"description": "改"}}),
            ("withdraw_video_tasks", {"numbers": [1]}),
            ("delete_video_tasks", {"numbers": [1]}),
            ("submit_video_task_drafts", {"numbers": [1]}),
            ("accept_video_task", {"number": 1, "expected_version": 1}),
            ("request_video_task_changes", {"number": 1, "expected_version": 1, "feedback": "改"}),
            (
                "create_video_task_upload",
                {"number": 1, "content_type": "video/mp4", "size_bytes": 1},
            ),
            ("deliver_video_task", {"number": 1, "upload_id": str(uuid.uuid4())}),
        ):
            assert await reader.error(name, **arguments) == (
                VIEWER_REFUSED,
                {"code": "forbidden"},
            ), name
        assert await _tasks_created_by(migrated_pg, viewer_id) == 0


async def test_lookup_video_task_style_gives_brand_ct_and_colors_and_fails_when_unreadable(
    mcp_app: FastAPI, migrated_pg: str, catalog: FakeCatalog, catalog_style: FakeCatalogStyle
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        tools = await _tools(client, alice)

        assert await tools.ok("lookup_video_task_style", style_no=" a1001 ") == {
            "style_no": "A1001",
            "brand": "DREAM PAIRS",
            "ct": "EXC",
            "colors": ["BLACK"],
        }
        assert await tools.ok("lookup_video_task_style", style_no="zz9") == {
            "style_no": "ZZ9",
            "brand": None,
            "ct": None,
            "colors": [],
        }
        assert await tools.error("lookup_video_task_style", style_no="x1001x") == (
            "商品库里没有款号 X1001X，请核对款号",
            {"code": "not_found"},
        )

        unreadable = ("商品资料读取失败，请稍后重试", {"code": "style_lookup_unavailable"})
        catalog.failure = "status"
        assert await tools.error("lookup_video_task_style", style_no="A1001") == unreadable

        # 颜色读得到、品牌与 CT 读不到，同样报错，不当成商品库里没有这些资料
        catalog.failure = None
        catalog_style.failure = "status"
        assert await tools.error("lookup_video_task_style", style_no="A1001") == unreadable


async def test_drafting_needs_readable_style_facts_and_leaves_covers_for_submit(
    mcp_app: FastAPI,
    migrated_pg: str,
    catalog: FakeCatalog,
    catalog_style: FakeCatalogStyle,
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
    ):
        alice_id = await login_as_editor(alice, migrated_pg, username="alice")
        tools = await _tools(client, alice)

        catalog_style.failure = "status"
        assert (
            await tools.error("create_video_task_drafts", drafts=[_draft(), _draft()])
            == _FACTS_UNREADABLE
        )
        assert await _tasks_created_by(migrated_pg, alice_id) == 0

        catalog_style.failure = None
        created = (await tools.ok("create_video_task_drafts", drafts=[_draft()]))["drafts"]
        assert created[0]["products"] == [
            {"style_no": "A1001", "color": "BLACK", "brand": "DREAM PAIRS", "ct": "EXC"}
        ]
        # 草稿不一定提交，起草时不取原图转存封面
        assert [
            request for request in catalog.requests if request.url.params.get("original") == "true"
        ] == []


async def test_existing_drafts_show_and_take_other_edits_while_style_facts_are_unreadable(
    mcp_app: FastAPI, migrated_pg: str, catalog_style: FakeCatalogStyle
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        tools = await _tools(client, alice)
        created = await tools.ok("create_video_task_drafts", drafts=[_draft(), _draft()])
        numbers = [draft["number"] for draft in created["drafts"]]
        catalog_style.failure = "status"

        # 查看已有草稿时品牌与 CT 为空、不报错
        shown = (await tools.ok("get_video_task_drafts", numbers=numbers))["drafts"]
        unknown = [{"style_no": "A1001", "color": "BLACK", "brand": None, "ct": None}]
        assert [draft["products"] for draft in shown] == [unknown, unknown]

        number = numbers[0]
        before = await _updated_at(migrated_pg, number)
        assert (
            await tools.error(
                "update_video_task_draft",
                number=number,
                changes={"products": [{"style_no": "B2002", "color": "不限颜色"}]},
            )
            == _FACTS_UNREADABLE
        )
        (unchanged,) = (await tools.ok("get_video_task_drafts", numbers=[number]))["drafts"]
        assert unchanged["products"] == unknown
        assert await _updated_at(migrated_pg, number) == before

        assert await tools.ok(
            "update_video_task_draft", number=number, changes={"description": "改成四十五秒"}
        ) == {"number": number, "status": "draft", "stage": "draft", "stage_label": "草稿"}
        (edited,) = (await tools.ok("get_video_task_drafts", numbers=[number]))["drafts"]
        assert edited["description"] == "改成四十五秒"

        assert await tools.error("submit_video_task_drafts", numbers=numbers) == _FACTS_UNREADABLE
        kept = (await tools.ok("get_video_task_drafts", numbers=numbers))["drafts"]
        assert [(draft["status"], draft["title"]) for draft in kept] == [
            ("draft", None),
            ("draft", None),
        ]


async def test_draft_products_are_saved_only_with_colors_from_the_catalog(
    mcp_app: FastAPI, migrated_pg: str, catalog: FakeCatalog
) -> None:
    async with (
        mcp_app.router.lifespan_context(mcp_app),
        site(mcp_app) as client,
        site(mcp_app) as alice,
    ):
        await login_as_editor(alice, migrated_pg, username="alice")
        tools = await _tools(client, alice)
        (created,) = (await tools.ok("create_video_task_drafts", drafts=[_draft()]))["drafts"]
        number = created["number"]
        before = await _updated_at(migrated_pg, number)

        async def unchanged() -> None:
            (kept,) = (await tools.ok("get_video_task_drafts", numbers=[number]))["drafts"]
            assert [(product["style_no"], product["color"]) for product in kept["products"]] == [
                ("A1001", "BLACK")
            ]
            assert await _updated_at(migrated_pg, number) == before

        # 第几款按新的商品列表数；没填颜色的款不算对不上
        assert await tools.error(
            "update_video_task_draft",
            number=number,
            changes={
                "products": [
                    {"style_no": "B2002", "color": ""},
                    {"style_no": "a1001", "color": "RED"},
                ]
            },
        ) == ("第 2 款商品 A1001 没有颜色「RED」，可选颜色：BLACK", {"code": "invalid"})
        await unchanged()

        # 商品库里没有的款号先于颜色报出
        assert await tools.error(
            "update_video_task_draft",
            number=number,
            changes={
                "products": [
                    {"style_no": "a1001", "color": "RED"},
                    {"style_no": "x1001x", "color": "BLACK"},
                ]
            },
        ) == ("商品库里没有款号 X1001X，请核对款号", {"code": "invalid"})
        await unchanged()

        catalog.failure = "status"
        assert await tools.error(
            "update_video_task_draft",
            number=number,
            changes={
                "products": [
                    {"style_no": "A1001", "color": "BLACK"},
                    {"style_no": "B2002", "color": "不限颜色"},
                ]
            },
        ) == ("商品颜色读取失败，请稍后重试", {"code": "invalid"})
        await unchanged()

        # 不限颜色与没填的颜色不用按商品库核对，读不到颜色时照常保存
        saved = await tools.ok(
            "update_video_task_draft",
            number=number,
            changes={
                "products": [
                    {"style_no": "A1001", "color": ""},
                    {"style_no": "B2002", "color": "不限颜色"},
                ]
            },
        )
        assert saved["products"] == [
            {"style_no": "A1001", "color": "", "brand": "DREAM PAIRS", "ct": "EXC"},
            {"style_no": "B2002", "color": "不限颜色", "brand": None, "ct": None},
        ]


async def test_get_video_task_lists_each_delivered_version(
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
        task = await task_api.producing(alice, bob)
        done = await task_api.deliver_video(bob, bucket, task["id"], durationMs=15000)
        video = done["deliveries"][0]["video"]
        await task_api.act(alice, task["id"], "request-changes", feedback="背景换成白色")
        done = await task_api.deliver_video(bob, bucket, task["id"])
        link = "https://drive.example.com/v2"
        await replace_video_with_link(migrated_pg, done["deliveries"][1]["id"], link)
        tools = await _tools(client, alice)

        async def deliveries() -> tuple[str, int | None, list[dict[str, Any]]]:
            detail = await tools.ok("get_video_task", number=task["number"])
            for item in detail["deliveries"]:
                assert item.pop("delivered_at")
            return detail["status"], detail["version"], detail["deliveries"]

        first = {
            "version": 1,
            "delivery_url": None,
            "video": {
                "file_name": f"{task['title']}_V1.mp4",
                "url": video["url"],
                "size_bytes": video["sizeBytes"],
                "duration_ms": 15000,
            },
            "outcome": "changes_requested",
            "outcome_label": "有修改意见",
            "feedback": "背景换成白色",
        }
        second = {
            "version": 2,
            "delivery_url": link,
            "video": None,
            "feedback": None,
        }
        pending = {**second, "outcome": None, "outcome_label": "待验收"}
        assert await deliveries() == ("delivered", 2, [first, pending])

        await task_api.act(alice, task["id"], "accept")
        accepted = {**second, "outcome": "accepted", "outcome_label": "已验收"}
        assert await deliveries() == ("accepted", None, [first, accepted])


async def test_producing_filter_includes_tasks_sent_back_for_changes(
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
        await set_display_name_in_db(migrated_pg, "bob@example.com", "李四")
        sent_back = await task_api.delivered(alice, bob, bucket)
        await task_api.act(alice, sent_back["id"], "request-changes", feedback="换个背景")
        await task_api.submitted(alice)
        tools = await _tools(client, alice)

        listed = (await tools.ok("list_video_tasks", status="producing"))["tasks"]

    assert [
        (task["number"], task["producer"], task["status"], task["stage"], task["stage_label"])
        for task in listed
    ] == [(sent_back["number"], "李四", "producing", "changes_requested", "待修改")]


def _styles(*style_nos: str) -> list[dict[str, str]]:
    """HTTP 建单用的商品；款号不带数字，按编号搜索时不会顺带命中款号。"""

    return [{"styleNo": style_no, "color": "不限颜色"} for style_no in style_nos]


async def test_list_video_tasks_searches_own_tasks_by_number_style_no_or_ct_code(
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
        north = (await task_api.submitted(alice, products=_styles("WAVE-NORTH")))["number"]
        # A1001 在款号资料里的 CT 是 EXC
        coded_and_south = [{"styleNo": "A1001", "color": "BLACK"}, *_styles("WAVE-SOUTH")]
        south = (await task_api.delivered(alice, bob, bucket, products=coded_and_south))["number"]
        coded = (await task_api.submitted(alice, products=_styles("A1001")))["number"]
        plain = (await task_api.submitted(alice, products=_styles("PLAIN-ONE")))["number"]
        foreign = (await task_api.submitted(bob, products=_styles("WAVE-NORTH")))["number"]
        draft = (await task_api.drafted(alice, products=_styles("WAVE-NORTH")))["number"]
        tools = await _tools(client, alice)

        async def found(**arguments: Any) -> list[int]:
            listed = await tools.ok("list_video_tasks", **arguments)
            return [task["number"] for task in listed["tasks"]]

        # 款号与 CT 包含即可、不分大小写；别人的单与自己的草稿搜不到
        assert await found(query="wave") == [south, north]
        assert await found(query="exc") == [coded, south]
        # 编号须完全一致
        assert await found(query=str(north)) == [north]
        assert north not in await found(query=str(north)[:-1])
        assert await found(query=str(foreign)) == []
        assert await found(query=str(draft)) == []
        # 与主状态同时满足
        assert await found(query="wave", status="submitted") == [north]
        assert await found(query="north", status="delivered") == []
        # 首尾空白去掉；全是空白等于不搜索
        assert await found(query="  south ") == [south]
        assert await found(query="   ") == [plain, coded, south, north]
