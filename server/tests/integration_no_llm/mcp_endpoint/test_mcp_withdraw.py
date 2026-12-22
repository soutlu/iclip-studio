from __future__ import annotations

from fastapi import FastAPI

from tests.helpers import tasks as task_api
from tests.helpers.auth import login_as_editor
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.mcp_endpoint import Tools, grant, site


async def test_withdrawing_and_deleting_several_tasks_is_all_or_nothing(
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
        queued = (await task_api.submitted(alice))["number"]
        claimed = (await task_api.producing(alice, bob))["number"]
        delivered = (await task_api.delivered(alice, bob, bucket))["number"]
        tools = Tools(client, (await grant(client, alice))["access_token"])

        for name, undone in (("withdraw_video_tasks", "撤回"), ("delete_video_tasks", "删除")):
            sentence, error = await tools.error(name, numbers=[queued, delivered, claimed])
            blocked = f"已开始制作的需求单不能{undone}"
            assert sentence == (
                f"本批需求单未{undone}，请处理提示的问题后重试\n#{delivered}：{blocked}"
            )
            assert error == {
                "code": "task_batch_refused",
                "problems": [{"number": delivered, "code": "conflict", "message": blocked}],
            }
        assert [
            (task["number"], task["stage_label"])
            for task in (await tools.ok("list_video_tasks"))["tasks"]
        ] == [(delivered, "待验收"), (claimed, "已认领"), (queued, "待认领")]

        assert await tools.ok("withdraw_video_tasks", numbers=[queued, claimed]) == {
            "drafts": [
                {"number": number, "status": "draft", "stage": "draft", "stage_label": "草稿"}
                for number in (queued, claimed)
            ]
        }
        assert await tools.ok("delete_video_tasks", numbers=[claimed, queued]) == {
            "numbers": [claimed, queued],
            "deleted": True,
        }
        assert (await tools.ok("get_video_task_drafts"))["drafts"] == []
