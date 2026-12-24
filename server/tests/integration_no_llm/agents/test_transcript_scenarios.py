from __future__ import annotations

import asyncio
import difflib
import json
import uuid
from collections.abc import AsyncIterator
from typing import Any

from agent_runtime.file_store.store import FileSpace
from agent_runtime.harness.agents import DELEGATE_TOOL, delegate_display_table
from agent_runtime.harness.background import (
    BackgroundOutcome,
    BackgroundTools,
    is_receipt,
    parse_outcome,
)
from agent_runtime.harness.jobs import JobQueue, JobRow
from agent_runtime.harness.skills import skill_display_table
from agent_runtime.harness.step_store_pg import PgMediaStore, PgStepStore
from agent_runtime.harness.transcript.runner import ConversationRunner
from agent_runtime.plugins.workspace.scope import workspace_namespace
from agent_runtime.run_deps import AgentRunDeps
from agent_runtime.transcript.display import (
    FileIoDisplay,
    GenericDisplay,
    ToolDisplay,
    ToolDisplayEntry,
    ToolDisplayRegistry,
)
from agent_runtime.transcript.legacy.ops import TextFrame, ToolFrame, TranscriptTask
from agent_runtime.transcript.legacy.wire import TranscriptPage
from agent_runtime.transcript.prompts import TextContent
from agent_runtime.transcript.turns import MAIN_AGENT_ID
from iclip_video.video_breakdown.capability import VideoBreakdown
from iclip_video.video_breakdown.ports import FailedBreakdown
from pydantic_ai import Tool
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ToolReturn,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models.function import (
    AgentInfo,
    DeltaToolCall,
    DeltaToolCalls,
    FunctionModel,
)
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.helpers.file_store import FakeFileStore
from tests.helpers.runtime import (
    AGENT_ID,
    build_runner,
    delegates,
    delegating_agent,
    drained,
    make_runner,
    new_conversation_id,
    says,
    submit_text,
    texts,
    tool_cards,
)
from tests.helpers.transcript import (
    RecordingLive,
    check_golden,
    cold_page,
    comparable,
    frames_of,
    live_page,
    normalize,
    ws_frames,
)

BREAKDOWN_CALL = "call_bd"
BREAKDOWN_DONE = "视频拆解完毕，文档在 references/ref.md。"
BREAKDOWN_ARGS = '{"video_url": "https://cdn.test/ref.mp4"}'
BREAKDOWN_TITLE = "拆解视频 ref.mp4"
CALL_AGAIN = "拆解失败，再调用一次。"
WRITER = "shot-writer"
TASK = "写第 3 组的三个镜头"


def _read_display(args: Any) -> ToolDisplay | None:
    path = args.get("path") if isinstance(args, dict) else None
    return FileIoDisplay(operation="read", path=path) if isinstance(path, str) and path else None


DISPLAYS = ToolDisplayRegistry.merged(
    {
        "Read": ToolDisplayEntry(draw=_read_display, view="file_content"),
        "breakdown_video": lambda _args: GenericDisplay(summary="拆解视频", detail="ref.mp4"),
    },
    delegate_display_table(),
    skill_display_table(),
)


def reads_then_says(path: str, reply: str) -> FunctionModel:
    asked = 0

    async def stream(
        _messages: list[ModelMessage], _info: AgentInfo
    ) -> AsyncIterator[str | DeltaToolCalls]:
        nonlocal asked
        asked += 1
        if asked == 1:
            yield {
                0: DeltaToolCall(
                    name="Read", json_args=f'{{"path": "{path}"}}', tool_call_id="call_read"
                )
            }
        else:
            yield reply

    return FunctionModel(stream_function=stream)


def read_tool() -> Tool[Any]:
    def read(path: str) -> ToolReturn:
        return ToolReturn(
            return_value="# 简报\n运动鞋，三组镜头。", metadata={"path": path, "lines": 2}
        )

    return Tool(read, name="Read")


async def both_pages(
    recorded: RecordingLive,
    step_store: PgStepStore,
    queue: JobQueue,
    runner: ConversationRunner,
    conversation_id: str,
    agent_id: str = MAIN_AGENT_ID,
) -> tuple[TranscriptPage, TranscriptPage]:
    live = await live_page(
        recorded,
        conversation_id,
        agent_id,
        queue=queue,
        runner=runner,
        display=DISPLAYS,
        runtime_agent_id=AGENT_ID,
    )
    cold = await cold_page(
        step_store,
        conversation_id,
        agent_id,
        queue=queue,
        runner=runner,
        display=DISPLAYS,
        runtime_agent_id=AGENT_ID,
        delegate_tool=DELEGATE_TOOL,
    )
    assert_same_page(live, cold)
    return live, cold


def assert_same_page(live: TranscriptPage, cold: TranscriptPage) -> None:
    a = json.dumps(comparable(live), ensure_ascii=False, indent=1).splitlines()
    b = json.dumps(comparable(cold), ensure_ascii=False, indent=1).splitlines()
    if a != b:
        diff = "\n".join(difflib.unified_diff(a, b, "实时重放", "冷启动重建", lineterm="", n=2))
        raise AssertionError(f"两条路的页不一样：\n{diff}")


def slow_breakdown(release: asyncio.Event) -> Tool[Any]:
    async def breakdown_video(video_url: str) -> str:
        await release.wait()
        return BREAKDOWN_DONE

    return Tool(breakdown_video, name="breakdown_video", metadata={"background": True})


def sequential_write() -> Tool[Any]:
    def write_file(path: str) -> str:
        return f"{path} 写好了"

    return Tool(write_file, name="write_file", sequential=True)


def _outcomes(messages: list[ModelMessage]) -> list[BackgroundOutcome]:
    return [
        outcome
        for message in messages
        if isinstance(message, ModelRequest)
        for part in message.parts
        if (outcome := parse_outcome(part)) is not None
    ]


def _shown(messages: list[ModelMessage], text: str) -> int:
    return sum(
        isinstance(part, UserPromptPart) and text in str(part.content)
        for message in messages
        for part in message.parts
    )


def _breakdown_call(tool_call_id: str = BREAKDOWN_CALL) -> DeltaToolCall:
    return DeltaToolCall(
        name="breakdown_video", json_args=BREAKDOWN_ARGS, tool_call_id=tool_call_id
    )


def waits_for_breakdown(ended: asyncio.Event, *, write: bool = False) -> FunctionModel:
    async def stream(
        messages: list[ModelMessage], _info: AgentInfo
    ) -> AsyncIterator[str | DeltaToolCalls]:
        last = messages[-1]
        if len(messages) == 1:
            calls = {0: _breakdown_call()}
            if write:
                calls[1] = DeltaToolCall(
                    name="write_file", json_args='{"path": "brief.md"}', tool_call_id="call_write"
                )
            yield calls
        elif isinstance(last, ModelRequest) and texts([last]) == ["继续"]:
            yield "好，接着来。"
        elif _shown(messages, BREAKDOWN_DONE):
            yield "拆解好了，接着写分镜。"
        else:
            yield "简报写好了，等拆解。"
            ended.set()

    return FunctionModel(stream_function=stream)


async def _history(step_store: PgStepStore, conversation_id: str) -> list[ModelMessage]:
    head = await step_store.conversation_head(conversation_id)
    assert head.messages
    return head.messages


def _user_frames(page: TranscriptPage) -> list[TextFrame]:
    return [
        frame
        for turn in page.items
        for step in turn.steps
        for frame in step.frames
        if isinstance(frame, TextFrame) and frame.role == "user"
    ]


def _breakdown_card(page: TranscriptPage, tool_call_id: str = BREAKDOWN_CALL) -> ToolFrame:
    (card,) = [card for card in tool_cards(page.items) if card.tool_call_id == tool_call_id]
    return card


def _breakdown_task(page: TranscriptPage, tool_call_id: str = BREAKDOWN_CALL) -> TranscriptTask:
    (task,) = [task for task in page.tasks if task.task_id == tool_call_id]
    assert (task.kind, task.detached, task.description) == ("tool", True, BREAKDOWN_TITLE)
    assert task.started_at is not None
    return task


def _receipt(messages: list[ModelMessage], tool_call_id: str = BREAKDOWN_CALL) -> ToolReturnPart:
    (receipt,) = [
        part
        for message in messages
        for part in message.parts
        if isinstance(part, ToolReturnPart) and part.tool_call_id == tool_call_id
    ]
    assert is_receipt(receipt)
    return receipt


def _assert_settled_by_receipt(card: ToolFrame, receipt: ToolReturnPart) -> None:
    assert (card.state, card.output, card.error) == ("done", receipt.content, None)


class FailingBreakdowns:
    def __init__(self) -> None:
        self.calls = 0

    async def ensure(self, user_id: uuid.UUID, video_url: str) -> str | FailedBreakdown:
        self.calls += 1
        return FailedBreakdown(reason="model_call_failed")


async def test_a_tool_call_then_a_reply_make_two_steps(engine: AsyncEngine) -> None:
    recorded = RecordingLive()
    runner, step_store, queue = build_runner(
        engine,
        reads_then_says("brief.md", "读完了，开拆。"),
        live=recorded,
        tools=[read_tool()],
        display=DISPLAYS,
        context_limits={},
    )
    conversation_id = new_conversation_id()

    await submit_text(runner, queue, conversation_id, "先看简报再拆")
    await drained(queue, conversation_id)
    await runner.shutdown()
    live, cold = await both_pages(recorded, step_store, queue, runner, conversation_id)

    assert [step.step_id for step in live.items[0].steps] == ["t1.1", "t1.2"]
    card = frames_of(live, "t1", "t1.1")[0]
    assert isinstance(card, ToolFrame)
    assert (card.state, card.view, card.display) == (
        "done",
        "file_content",
        FileIoDisplay(operation="read", path="brief.md"),
    )
    assert card.metadata == {"path": "brief.md", "lines": 2}
    sample = {"ws": normalize(ws_frames(recorded, conversation_id)), "rest": comparable(cold)}
    check_golden("tool-turn", sample)


async def test_a_background_breakdown_lets_the_model_write_first_and_settles_later(
    engine: AsyncEngine,
) -> None:
    ended, release = asyncio.Event(), asyncio.Event()
    recorded = RecordingLive()
    runner, step_store, queue = build_runner(
        engine,
        waits_for_breakdown(ended, write=True),
        live=recorded,
        tools=[slow_breakdown(release), sequential_write()],
        capabilities=[BackgroundTools()],
        display=DISPLAYS,
        context_limits={},
    )
    conversation_id = new_conversation_id()

    await submit_text(runner, queue, conversation_id, "拆一下这条视频")
    await ended.wait()
    release.set()
    await drained(queue, conversation_id)
    await runner.shutdown()
    live, cold = await both_pages(recorded, step_store, queue, runner, conversation_id)

    assert [step.step_id for step in live.items[0].steps] == ["t1.1", "t1.2", "t1.3"]
    messages = await _history(step_store, conversation_id)
    card = _breakdown_card(live)
    _assert_settled_by_receipt(card, _receipt(messages))
    assert card.frame_id == f"t1.1.{BREAKDOWN_CALL}"
    notice = TextFrame(
        frame_id="t1.2.f2",
        role="user",
        text=f"已{BREAKDOWN_TITLE}",
        content=(TextContent(text=f"已{BREAKDOWN_TITLE}"),),
        task_id=BREAKDOWN_CALL,
    )
    assert frames_of(live, "t1", "t1.2")[-1] == notice
    assert _user_frames(live) == [notice]
    task = _breakdown_task(live)
    assert (task.state, task.result_summary, task.error) == ("completed", BREAKDOWN_DONE, None)
    assert task.ended_at is not None
    assert live.items[0].content == (TextContent(text="拆一下这条视频"),)
    written = next(
        index
        for index, message in enumerate(messages)
        if any(
            isinstance(part, ToolReturnPart) and part.tool_name == "write_file"
            for part in message.parts
        )
    )
    delivered = next(index for index, message in enumerate(messages) if _outcomes([message]))
    assert written < delivered

    sample = {"ws": normalize(ws_frames(recorded, conversation_id)), "rest": comparable(cold)}
    rest = sample["rest"]
    frames = [frame for turn in rest["items"] for step in turn["steps"] for frame in step["frames"]]
    assert [frame["taskId"] for frame in frames if "taskId" in frame] == [BREAKDOWN_CALL]
    assert [(item["kind"], item["detached"]) for item in rest["tasks"]] == [("tool", True)]
    check_golden("background-turn", sample)


async def test_a_retryable_breakdown_failure_reaches_the_model_and_errors_the_card(
    engine: AsyncEngine,
) -> None:
    seen: list[list[ModelMessage]] = []

    async def stream(
        messages: list[ModelMessage], _info: AgentInfo
    ) -> AsyncIterator[str | DeltaToolCalls]:
        seen.append(list(messages))
        failed = _shown(messages, CALL_AGAIN)
        last_is_outcome = _shown(messages[-1:], CALL_AGAIN) > 0
        if len(messages) == 1:
            yield {0: _breakdown_call("call_bd1")}
        elif last_is_outcome and failed == 1:
            yield {0: _breakdown_call("call_bd2")}
        elif last_is_outcome:
            yield "拆解没成，请稍后再试。"
        else:
            yield "等拆解。"

    breakdowns = FailingBreakdowns()
    capability = VideoBreakdown[Any](
        space=FileSpace(store=FakeFileStore(), namespace=workspace_namespace),
        breakdowns=breakdowns,
    )

    async def deps_for(row: JobRow) -> AgentRunDeps:
        return AgentRunDeps(
            app_id="video",
            user_id=row.owner_user_id,
            conversation_id=row.conversation_id,
            user_name="logan",
        )

    recorded = RecordingLive()
    runner, step_store, queue = build_runner(
        engine,
        FunctionModel(stream_function=stream),
        live=recorded,
        capabilities=[capability, BackgroundTools()],
        deps_for=deps_for,
        display=DISPLAYS,
        context_limits={},
    )
    conversation_id = new_conversation_id()

    await submit_text(runner, queue, conversation_id, "拆一下这条视频")
    await drained(queue, conversation_id)
    await runner.shutdown()
    live, _cold = await both_pages(recorded, step_store, queue, runner, conversation_id)

    assert [(turn.state, turn.error) for turn in live.items] == [("completed", None)]
    messages = await _history(step_store, conversation_id)
    assert [(item.tool_call_id, item.state, item.text) for item in _outcomes(messages)] == [
        ("call_bd1", "error", CALL_AGAIN),
        ("call_bd2", "error", CALL_AGAIN),
    ]
    assert _shown(seen[-1], CALL_AGAIN) == 2, "两次失败都送到了模型"
    assert breakdowns.calls == 2, "每次再调都重新排一次拆解"
    for tool_call_id in ("call_bd1", "call_bd2"):
        _assert_settled_by_receipt(
            _breakdown_card(live, tool_call_id), _receipt(messages, tool_call_id)
        )
        task = _breakdown_task(live, tool_call_id)
        assert (task.state, task.result_summary, task.error) == ("failed", None, CALL_AGAIN)
    assert [(frame.text, frame.task_id) for frame in _user_frames(live)] == [
        (f"{BREAKDOWN_TITLE} 失败", "call_bd1"),
        (f"{BREAKDOWN_TITLE} 失败", "call_bd2"),
    ]


async def test_a_delegation_becomes_its_own_stream(engine: AsyncEngine) -> None:
    recorded = RecordingLive()
    writer = says("S3-1 特写；S3-2 中景；S3-3 全景")
    step_store = PgStepStore(engine)
    agent = delegating_agent(
        parent=delegates((WRITER, TASK)),
        children={WRITER: writer},
        step_store=step_store,
        live=recorded,
        media=PgMediaStore(engine),
        display=DISPLAYS,
    )
    runner, step_store, queue = make_runner(
        engine,
        agents={AGENT_ID: agent},
        step_store=step_store,
        live=recorded,
        display=DISPLAYS,
        context_limits={},
    )
    conversation_id = new_conversation_id()

    prompt_id = await submit_text(runner, queue, conversation_id, "给这条视频做分镜")
    await drained(queue, conversation_id)
    await runner.shutdown()
    live, cold = await both_pages(recorded, step_store, queue, runner, conversation_id)

    card = frames_of(live, "t1", "t1.1")[0]
    assert isinstance(card, ToolFrame)
    assert card.agent_refs is not None and len(card.agent_refs) == 1
    child_id = card.agent_refs[0].agent_id
    assert [
        (task.task_id, task.state, task.description, task.result_summary, task.model)
        for task in live.tasks
    ] == [(child_id, "completed", WRITER, "S3-1 特写；S3-2 中景；S3-3 全景", writer.model_name)]
    assert [(agent.agent_id, agent.type, agent.disposed_at) for agent in live.agents] == [
        (MAIN_AGENT_ID, "main", None),
        (child_id, "sub", live.tasks[0].ended_at),
    ]
    assert live.tasks[0].ended_at is not None
    child_live = await live_page(
        recorded,
        conversation_id,
        child_id,
        queue=queue,
        runner=runner,
        display=DISPLAYS,
        runtime_agent_id=AGENT_ID,
    )
    assert [(turn.turn_id, turn.state, turn.content) for turn in child_live.items] == [
        ("t1", "completed", (TextContent(text=TASK),))
    ]
    child_cold = await cold_page(
        step_store,
        conversation_id,
        child_id,
        queue=queue,
        runner=runner,
        display=DISPLAYS,
        runtime_agent_id=AGENT_ID,
        delegate_tool=DELEGATE_TOOL,
    )
    assert_same_page(child_live, child_cold)

    row = await queue.get(prompt_id)
    assert row is not None and row.run_id is not None
    effect = await step_store.get_tool_effect(run_id=row.run_id, tool_call_id=card.tool_call_id)
    assert effect is not None and effect.effect_summary == child_id
    record = await step_store.get_run(run_id=child_id)
    assert record is not None
    assert (record.parent_run_id, record.metadata["agent_name"]) == (row.run_id, WRITER)
    check_golden("delegate-turn", {"rest": comparable(cold), "child_rest": comparable(child_cold)})
