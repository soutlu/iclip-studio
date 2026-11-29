from __future__ import annotations

import uuid
from typing import Any

import pytest
from agent_runtime.file_store.store import FileSpace
from agent_runtime.plugins.workspace.scope import workspace_namespace
from agent_runtime.run_deps import AgentRunDeps
from pydantic_ai import Agent, ToolFailed
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel
from pydantic_ai.tools import RunContext
from pydantic_ai.usage import RunUsage

from iclip_video.video.capability import Video
from iclip_video.video_document import video_doc_path
from iclip_video.video_understanding import VideoUnderstandingError, VideoUnderstandingUnavailable
from tests.helpers.file_store import FakeFileStore
from tests.helpers.plugins import with_requirements
from tests.helpers.video_understanding import FakeUnderstanding

USER = uuid.UUID("11111111-1111-1111-1111-111111111111")
VIDEO, NS = "https://cdn.test/ref.mp4", f"{USER}/thread-1"
DOC = "## 逐镜拉片表\n**[00:00.000-00:30.000]** 产品演示。"


def _deps(model_group: str | None = None) -> AgentRunDeps:
    return AgentRunDeps(
        user_id=USER, conversation_id="thread-1", user_name="logan", model_group=model_group
    )


def _ctx(deps: object) -> RunContext[object]:
    return RunContext[object](deps=deps, model=TestModel(), usage=RunUsage(), messages=[])


async def _invoke(
    cap: Video[object], args: dict[str, Any]
) -> tuple[list[ToolReturnPart], list[ToolReturnPart]]:
    def script(messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        return ModelResponse(
            parts=[ToolCallPart("video_parser", args, tool_call_id="v1")]
            if len(messages) == 1
            else [TextPart("完。")]
        )

    res = await Agent(FunctionModel(script), capabilities=with_requirements(cap, cap.space)).run(
        "处理。", deps=_deps()
    )
    parts = [p for m in res.all_messages() for p in m.parts if isinstance(p, ToolReturnPart)]
    return [p for p in parts if p.outcome == "retried"], [
        p for p in parts if p.outcome != "retried"
    ]


async def test_video_parser_storage_model_group_normalization_and_guards() -> None:
    files, und = FakeFileStore(), FakeUnderstanding(document=DOC)
    cap = Video.bind(
        space=FileSpace(store=files, namespace=workspace_namespace), understanding=und
    ).from_spec()
    tools = cap.get_toolset()

    with pytest.raises(RuntimeError, match="AgentRunDeps"):
        await tools.video_parser(_ctx(object()), VIDEO)
    for bad_url in ("reference.mp4", "file:///etc/passwd", "ftp://host/ref.mp4"):
        refused, _ = await _invoke(cap, {"video_url": bad_url})
        assert len(refused) == 1 and "http" in refused[0].model_response_str()
    assert und.calls == [] and await files.entries(NS) == []

    refused, delivered = await _invoke(cap, {"video_url": VIDEO})
    assert (
        refused == []
        and und.calls == [VIDEO]
        and len(delivered) == 1
        and delivered[0].outcome == "success"
        and video_doc_path(VIDEO) in str(delivered[0].content)
    )
    stored = await files.read(NS, video_doc_path(VIDEO))
    assert (
        stored is not None
        and stored.content == DOC
        and await files.entries(f"{USER}/thread-2") == []
    )

    for group in ("mkt", None):
        await tools.video_parser(_ctx(_deps(group)), VIDEO)
    assert und.model_groups[-2:] == ["mkt", None]

    norm_files = FakeFileStore()
    await (
        Video[object](
            space=FileSpace(store=norm_files, namespace=lambda _c: f"{USER}//thread-1"),
            understanding=und,
        )
        .get_toolset()
        .video_parser(_ctx(_deps()), VIDEO)
    )
    assert await norm_files.read(NS, video_doc_path(VIDEO)) is not None

    reason = "配置页的火山方舟里没有启用的模型 doubao-seed-test"
    und.error = VideoUnderstandingUnavailable(reason)
    with pytest.raises(ToolFailed) as raised:
        await tools.video_parser(_ctx(_deps()), VIDEO)
    assert (
        raised.value.message
        == f"拆解失败：{reason}。不要重试，告诉用户需要管理员在配置页启用这个模型。"
    )

    before_err = await files.read(NS, video_doc_path(VIDEO))
    und.error = VideoUnderstandingError("理解服务未完成")
    refused, returned = await _invoke(cap, {"video_url": VIDEO})
    assert (
        len(refused) == 1
        and returned == []
        and await files.read(NS, video_doc_path(VIDEO)) == before_err
    )

    und.error = None
    capped_files = FakeFileStore(max_file_bytes=4096)
    capped_cap = Video[object](
        space=FileSpace(store=capped_files, namespace=workspace_namespace), understanding=und
    )
    assert (await _invoke(capped_cap, {"video_url": VIDEO}))[0] == []
    before = await capped_files.read(NS, video_doc_path(VIDEO))
    und.document = DOC * 1000
    refused, returned = await _invoke(capped_cap, {"video_url": VIDEO})
    assert (
        len(refused) == 1
        and returned == []
        and await capped_files.read(NS, video_doc_path(VIDEO)) == before
    )
