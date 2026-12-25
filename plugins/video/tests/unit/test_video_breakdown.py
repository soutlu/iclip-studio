from __future__ import annotations

import asyncio
import inspect
import uuid
from collections.abc import Sequence

import httpx
import pytest
from agent_runtime.file_store.store import FileSpace
from agent_runtime.harness.background import is_receipt, parse_outcome
from agent_runtime.plugins.workspace.scope import workspace_namespace
from agent_runtime.run_deps import AgentRunDeps
from pydantic_ai import Agent, ModelRetry, ToolFailed
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel
from pydantic_ai.tools import RunContext
from pydantic_ai.usage import RunUsage

from iclip_video.video_breakdown.capability import (
    BREAKDOWN_RETRIES,
    VideoBreakdown,
    VideoBreakdownPlugin,
    breakdown_doc_path,
)
from iclip_video.video_breakdown.ports import BreakdownFailureReason, FailedBreakdown
from tests.helpers.file_store import FakeFileStore
from tests.helpers.media_probe import Answer, ScriptedMedia

USER = "11111111-1111-1111-1111-111111111111"
VIDEO, NS = "https://cdn.test/ref.mp4", f"{USER}/thread-1"
DOC = "# 出场元素\n……\n# 时间线\n……\n# 整片分析\n……"
PATH = breakdown_doc_path(VIDEO)
DONE, CALL_AGAIN, TRY_LATER = (
    f"视频拆解完毕，文档在 {PATH}。",
    "拆解失败，再调用一次。",
    "拆解失败，不要重试，告诉用户稍后再试。",
)


class FakeBreakdowns:
    def __init__(self, *results: str | FailedBreakdown) -> None:
        self._results: Sequence[str | FailedBreakdown] = results or (DOC,)
        self.calls: list[tuple[uuid.UUID, str]] = []

    async def ensure(self, user_id: uuid.UUID, video_url: str) -> str | FailedBreakdown:
        self.calls.append((user_id, video_url))
        return self._results[min(len(self.calls), len(self._results)) - 1]


def _deps() -> AgentRunDeps:
    return AgentRunDeps(app_id="iclip", user_id=USER, conversation_id="thread-1", user_name="logan")


def _ctx() -> RunContext[object]:
    return RunContext[object](
        deps=_deps(),
        model=TestModel(),
        usage=RunUsage(),
        messages=[],
    )


def _cap(files: FakeFileStore, breakdowns: FakeBreakdowns) -> VideoBreakdown[object]:
    return VideoBreakdown[object](
        space=FileSpace(store=files, namespace=workspace_namespace), breakdowns=breakdowns
    )


def _call_part(messages: list[ModelMessage]) -> ModelResponse:
    return ModelResponse(
        parts=[
            ToolCallPart("breakdown_video", {"video_url": VIDEO}, tool_call_id=f"c{len(messages)}")
        ]
    )


def _returns(messages: list[ModelMessage]) -> list[ToolReturnPart]:
    return [p for m in messages for p in m.parts if isinstance(p, ToolReturnPart)]


async def _validate(url: str) -> None:
    validator = (
        _cap(FakeFileStore(), FakeBreakdowns())
        .get_toolset()
        .tools["breakdown_video"]
        .args_validator
    )
    assert validator is not None
    out = validator(_ctx(), video_url=url)
    assert inspect.isawaitable(out)
    await out


def _outcomes(messages: list[ModelMessage]) -> list[tuple[str, str]]:
    return [
        (outcome.state, outcome.text)
        for message in messages
        if isinstance(message, ModelRequest)
        for part in message.parts
        if (outcome := parse_outcome(part)) is not None
    ]


async def _run_fg(bd: FakeBreakdowns) -> list[ModelMessage]:
    def script(m: list[ModelMessage], _: AgentInfo) -> ModelResponse:
        last = m[-1].parts[-1]
        return (
            _call_part(m)
            if len(m) == 1
            or (isinstance(last, ToolReturnPart) and CALL_AGAIN in last.model_response_str())
            else ModelResponse(parts=[TextPart("完")])
        )

    return (
        await Agent(FunctionModel(script), capabilities=[_cap(FakeFileStore(), bd)]).run(
            "拆解", deps=_deps()
        )
    ).all_messages()


def test_documents_of_two_videos_with_the_same_name_do_not_collide() -> None:
    assert breakdown_doc_path("https://a.test/ref.mp4") != breakdown_doc_path(
        "https://b.test/ref.mp4"
    )
    assert PATH.startswith("references/ref-") and PATH.endswith(".md")


async def test_the_breakdown_is_asked_for_the_run_owner_and_written_as_is() -> None:
    files, fresh = FakeFileStore(), FakeBreakdowns(DOC)

    assert await _cap(files, fresh).get_toolset().breakdown_video(_ctx(), VIDEO) == DONE
    stored = await files.read(NS, PATH)
    assert (
        fresh.calls == [(uuid.UUID(USER), VIDEO)] and stored is not None and stored.content == DOC
    )


async def test_a_document_already_in_the_workspace_is_left_alone() -> None:
    files, cached = FakeFileStore(), FakeBreakdowns()
    await files.write(NS, PATH, "用户指正过的文档")

    assert await _cap(files, cached).get_toolset().breakdown_video(_ctx(), VIDEO) == DONE
    kept = await files.read(NS, PATH)
    assert cached.calls == [] and kept is not None and kept.content == "用户指正过的文档"


@pytest.mark.parametrize(
    ("reason", "msg"),
    (
        pytest.param(
            "video_unreadable",
            "拆解失败，视频无法打开，不要重试，告诉用户换一条视频。",
            id="video-unreadable",
        ),
        pytest.param("model_call_failed", CALL_AGAIN, id="model-call-failed"),
        pytest.param("model_failed", TRY_LATER, id="model-failed"),
        pytest.param(
            "model_unavailable",
            "拆解失败，拆解模型没有启用，不要重试，告诉用户需要管理员在配置页启用这个模型。",
            id="model-unavailable",
        ),
        pytest.param("timeout", "拆解超时，不要重试，告诉用户稍后再试。", id="timeout"),
    ),
)
async def test_each_failure_reason_gets_its_own_reply(
    reason: BreakdownFailureReason, msg: str
) -> None:
    empty = FakeFileStore()

    with pytest.raises(ToolFailed) as err:
        await (
            _cap(empty, FakeBreakdowns(FailedBreakdown(reason=reason)))
            .get_toolset()
            .breakdown_video(_ctx(), VIDEO)
        )
    assert err.value.message == msg
    assert await empty.read(NS, PATH) is None


async def test_the_address_must_be_http() -> None:
    with pytest.raises(ModelRetry):
        await _validate("ref.mp4")


@pytest.mark.parametrize(
    "ans",
    (
        pytest.param((404, None), id="404"),
        pytest.param((503, None), id="5xx"),
        pytest.param(httpx.ConnectError("连不上"), id="连不上"),
        pytest.param(httpx.ReadTimeout("慢"), id="超时"),
        pytest.param((200, "image/jpeg"), id="不是视频"),
    ),
)
async def test_a_wrong_video_address_never_reaches_the_backend(
    media: ScriptedMedia, ans: Answer
) -> None:
    bd = FakeBreakdowns()
    media.set(VIDEO, ans)

    res = await Agent(
        FunctionModel(
            lambda m, _: _call_part(m) if len(m) == 1 else ModelResponse(parts=[TextPart("完")])
        ),
        capabilities=[_cap(FakeFileStore(), bd)],
    ).run("拆解", deps=_deps())

    retried = [p for p in _returns(res.all_messages()) if p.outcome == "retried"]
    assert retried and VIDEO not in retried[0].model_response_str() and bd.calls == []


async def test_failed_model_calls_are_tried_four_times_and_the_run_survives() -> None:
    always_fail = FakeBreakdowns(FailedBreakdown(reason="model_call_failed"))

    rets = _returns(await _run_fg(always_fail))

    assert len(always_fail.calls) == 1 + BREAKDOWN_RETRIES
    assert [p.outcome for p in rets] == ["failed"] * (1 + BREAKDOWN_RETRIES)
    assert [CALL_AGAIN in p.model_response_str() for p in rets] == [True] * BREAKDOWN_RETRIES + [
        False
    ]
    assert TRY_LATER in rets[-1].model_response_str()


async def test_a_retry_that_succeeds_delivers_the_document() -> None:
    recovers = FakeBreakdowns(FailedBreakdown(reason="model_call_failed"), DOC)

    ok_rets = _returns(await _run_fg(recovers))

    assert len(recovers.calls) == 2 and ok_rets[-1].model_response_str() == DONE


async def test_in_the_background_the_retry_budget_still_ends_in_a_final_failure() -> None:
    bg_fail = FakeBreakdowns(FailedBreakdown(reason="model_call_failed"))
    plugin = (
        VideoBreakdownPlugin[object]
        .bind(
            space=FileSpace(store=FakeFileStore(), namespace=workspace_namespace),
            breakdowns=bg_fail,
        )
        .from_spec()
    )

    def bg_script(m: list[ModelMessage], _: AgentInfo) -> ModelResponse:
        if len(m) == 1 or any(
            isinstance(p, UserPromptPart) and CALL_AGAIN in str(p.content) for p in m[-1].parts
        ):
            return _call_part(m)
        return ModelResponse(parts=[TextPart("完")])

    bg = await Agent(FunctionModel(bg_script), capabilities=[plugin]).run("拆解", deps=_deps())

    outcomes = _outcomes(bg.all_messages())
    assert len(bg_fail.calls) == 1 + BREAKDOWN_RETRIES and all(
        is_receipt(p) for p in _returns(bg.all_messages())
    )
    assert outcomes == [("error", CALL_AGAIN)] * BREAKDOWN_RETRIES + [("error", TRY_LATER)]


async def test_several_videos_failing_one_after_another_do_not_end_the_run() -> None:
    videos = [f"https://cdn.test/{n}.mp4" for n in range(BREAKDOWN_RETRIES + 1)]

    class OneByOne(FakeBreakdowns):
        async def ensure(self, user_id: uuid.UUID, video_url: str) -> str | FailedBreakdown:
            await asyncio.sleep(0.02 * videos.index(video_url))
            return await super().ensure(user_id, video_url)

    plugin = (
        VideoBreakdownPlugin[object]
        .bind(
            space=FileSpace(store=FakeFileStore(), namespace=workspace_namespace),
            breakdowns=OneByOne(FailedBreakdown(reason="model_call_failed")),
        )
        .from_spec()
    )

    def script(m: list[ModelMessage], _: AgentInfo) -> ModelResponse:
        if len(m) > 1:
            return ModelResponse(parts=[TextPart("完")])
        return ModelResponse(
            parts=[
                ToolCallPart("breakdown_video", {"video_url": url}, tool_call_id=url)
                for url in videos
            ]
        )

    run = await Agent(FunctionModel(script), capabilities=[plugin]).run("拆解", deps=_deps())

    assert _outcomes(run.all_messages()) == [("error", CALL_AGAIN)] * len(videos)
