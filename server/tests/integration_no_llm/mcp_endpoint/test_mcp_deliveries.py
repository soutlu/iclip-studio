from __future__ import annotations

import uuid
from typing import Any, Final
from urllib.parse import urlsplit

import httpx
from fastapi import FastAPI

from tests.helpers import tasks as task_api
from tests.helpers.auth import login_as_editor, set_display_name_in_db
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.mcp_endpoint import Tools, grant, site
from tests.helpers.task_deliveries import upload_file

MIB: Final = 1024 * 1024


async def _tools(client: httpx.AsyncClient, user: httpx.AsyncClient) -> Tools:
    return Tools(client, (await grant(client, user))["access_token"])


async def _open(tools: Tools, number: int, content_type: str = "video/mp4") -> dict[str, Any]:
    return await tools.ok(
        "create_video_task_upload", number=number, content_type=content_type, size_bytes=9 * MIB
    )


async def _put(bucket: MemoryObjectStore, opened: dict[str, Any]) -> str:
    """照申请到的地址与请求头把一个视频传进桶，返回 ``upload_id``。"""

    assert opened["method"] == "PUT"
    await bucket.put_public_object(
        object_key=urlsplit(opened["url"]).path.lstrip("/"),
        content=f"cut-{uuid.uuid4()}".encode(),
        content_type=opened["headers"]["Content-Type"],
        metadata=opened["headers"],
    )
    return opened["upload_id"]


async def test_producer_finds_the_task_delivers_and_redelivers_after_changes(
    mcp_app: FastAPI, migrated_pg: str, bucket: MemoryObjectStore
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
        task = await task_api.producing(alice, bob)
        number = task["number"]
        creator, producer = await _tools(client, alice), await _tools(client, bob)

        assert (await producer.ok("list_video_tasks"))["tasks"] == []
        assert (await creator.ok("list_video_tasks", role="producer"))["tasks"] == []
        listed, view = await producer.card("list_video_tasks", role="producer")
        assert [(row["number"], row["creator"], row["producer"]) for row in listed["tasks"]] == [
            (number, "张三", "李四")
        ]
        assert [row["take_back"] for row in view["tasks"]] == [None]
        brief = await producer.ok("get_video_task", number=number)
        assert brief["description"] == task["description"]

        opened = await _open(producer, number)
        assert await producer.error(
            "deliver_video_task", number=number, upload_id=opened["upload_id"]
        ) == (
            "视频还没有上传完成，请先上传到申请的地址再交付",
            {"code": "conflict"},
        )
        upload_id = await _put(bucket, opened)
        first = {
            "number": number,
            "status": "delivered",
            "stage": "delivered",
            "stage_label": "待验收",
            "version": 1,
        }
        for _ in range(2):
            assert (
                await producer.ok("deliver_video_task", number=number, upload_id=upload_id) == first
            )

        await creator.ok(
            "request_video_task_changes", number=number, expected_version=1, feedback="背景换成白色"
        )
        sent_back = await producer.ok("get_video_task", number=number)
        assert [each["feedback"] for each in sent_back["deliveries"]] == ["背景换成白色"]
        again = await producer.ok("deliver_video_task", number=number, upload_id=upload_id)
        assert (again["stage"], again["version"]) == ("changes_requested", 1)

        upload_id = await _put(bucket, await _open(producer, number, "video/quicktime"))
        second = await producer.ok("deliver_video_task", number=number, upload_id=upload_id)
        assert second == {**first, "version": 2}
        detail = await creator.ok("get_video_task", number=number)
        assert [each["video"]["file_name"] for each in detail["deliveries"]] == [
            f"{task['title']}_V1.mp4",
            f"{task['title']}_V2.mov",
        ]

        for name, arguments in (
            ("accept_video_task", {}),
            ("request_video_task_changes", {"feedback": "再亮一点"}),
        ):
            assert await producer.error(name, number=number, expected_version=2, **arguments) == (
                "需求单不存在",
                {"code": "not_found"},
            )


async def test_an_upload_is_refused_before_it_starts_when_it_could_not_be_delivered(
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
        unclaimed = (await task_api.submitted(alice))["number"]
        others = (await task_api.producing(alice, alice))["number"]
        delivered = (await task_api.delivered(alice, bob, bucket))["number"]
        for_tiktok = (await task_api.producing(alice, bob, platform="TikTok"))["number"]
        elsewhere = (await task_api.producing(alice, bob, platform="Instagram"))["number"]
        foreign_draft = (await task_api.drafted(alice))["number"]
        tools = await _tools(client, bob)

        for number, size, refusal in (
            (unclaimed, MIB, ("需求单还没有认领，请先在网页上认领", {"code": "conflict"})),
            (others, MIB, ("只有制作人可以交付", {"code": "forbidden"})),
            (delivered, MIB, ("只有进行中的需求单可以交付", {"code": "conflict"})),
            (foreign_draft, MIB, ("需求单不存在", {"code": "not_found"})),
            (
                for_tiktok,
                100 * MIB + 1,
                ("投放平台为 TikTok 的需求单，交付视频不能超过 100 MB", {"code": "invalid"}),
            ),
            (elsewhere, 512 * MIB + 1, ("交付视频不能超过 512 MB", {"code": "invalid"})),
        ):
            assert (
                await tools.error(
                    "create_video_task_upload",
                    number=number,
                    content_type="video/mp4",
                    size_bytes=size,
                )
                == refusal
            ), number
        for number, sentence in (
            (unclaimed, "需求单还没有认领，请先在网页上认领"),
            (others, "只有制作人可以交付"),
            (delivered, "只有进行中的需求单可以交付"),
        ):
            refused, _ = await tools.error(
                "deliver_video_task", number=number, upload_id=str(uuid.uuid4())
            )
            assert refused == sentence


async def test_only_a_video_the_producer_uploaded_can_be_delivered(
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
        number = (await task_api.producing(alice, bob))["number"]
        foreign = await upload_file(alice, bucket, b"cut")
        tools = await _tools(client, bob)

        assert await tools.error("deliver_video_task", number=number, upload_id=foreign["id"]) == (
            "视频须为本人上传的视频",
            {"code": "invalid"},
        )
        assert (await tools.ok("get_video_task", number=number))["deliveries"] == []
