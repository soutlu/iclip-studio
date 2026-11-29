from __future__ import annotations

import inspect
import json
import uuid
from dataclasses import dataclass, replace
from typing import Any

import httpx
import pytest
from agent_runtime.file_store.store import FileSpace
from agent_runtime.plugins.workspace.scope import workspace_namespace
from agent_runtime.run_deps import AgentRunDeps
from pydantic_ai import Agent, ModelRetry, ToolFailed
from pydantic_ai.messages import (
    ModelMessage,
    ModelResponse,
    TextPart,
    ToolCallPart,
    ToolReturn,
    ToolReturnPart,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel
from pydantic_ai.tools import RunContext
from pydantic_ai.usage import RunUsage
from structlog.testing import capture_logs

from iclip_video.internal_api import HttpImageGenerations, InternalApi, InternalApiError
from iclip_video.shot_video.capability import GenerationPolicy, ShotVideo
from iclip_video.shot_video.delivery import FrameRequest
from iclip_video.shot_video.extraction import EXTRACTION_PATH
from iclip_video.shot_video.generation import ANCHOR_ASPECT, GRID_RESOLUTION
from iclip_video.shot_video.ports import (
    AnchorSheets,
    BoardsNotStored,
    BoardsUnreadable,
    GridCutFailed,
    ShotCells,
    ShotsOutOfRange,
)
from iclip_video.shot_video.shots import parse_shot_rows
from iclip_video.shot_video.toolset import ShotVideoToolset
from iclip_video.video_document import video_doc_path
from tests.helpers.file_store import FakeFileStore
from tests.helpers.media_probe import ScriptedMedia
from tests.helpers.plugins import with_requirements
from tests.helpers.shot_video import (
    FakeBoards,
    FakeCuts,
    FakeGenerations,
    Outcome,
    board_url,
    cut_url,
    mount_shot_video,
)

USER = uuid.UUID("11111111-1111-1111-1111-111111111111")
CID, VIDEO, GRID = (
    "33333333-3333-3333-3333-333333333333",
    "https://cdn.test/ref.mp4",
    "https://cdn.test/out.png",
)
HTTP_JOB = uuid.UUID("44444444-4444-4444-4444-444444444444")
NS = f"{USER}/{CID}"
DOC = "## 4、逐镜拉片表\n| 结构层级 | Storyline |\n| Hook | **[00:00.000-00:02.000]** 中景<br>**[00:02.000-00:04.000]** 特写 |\n"
FAST = GenerationPolicy(0.001, 2, 1, 0.001, 1.0, 5.0)
ONE = [FrameRequest(no="S1-1", prompt="猫")]


def _deps(**kw: Any) -> AgentRunDeps:
    return replace(AgentRunDeps(user_id=USER, conversation_id=CID, user_name="logan"), **kw)


def _ctx(deps: object | None = None) -> RunContext[object]:
    return RunContext[object](
        deps=_deps() if deps is None else deps, model=TestModel(), usage=RunUsage(), messages=[]
    )


def _ledger() -> str:
    return json.dumps(
        {"extractionVersion": 1, "extractionKey": "k", "boards": [{"board": 1, "url": board_url()}]}
    )


def _mount(
    files: FakeFileStore,
    *,
    gens: FakeGenerations | None = None,
    boards: FakeBoards | None = None,
    cuts: FakeCuts | None = None,
    policy: GenerationPolicy = FAST,
) -> tuple[ShotVideo[object], ShotVideoToolset[object]]:
    cap = mount_shot_video(
        space=FileSpace(store=files, namespace=workspace_namespace),
        generations=gens or FakeGenerations(),
        boards=boards or FakeBoards(),
        cuts=cuts or FakeCuts(),
        policy=policy,
    )
    ts = cap.get_toolset()
    assert isinstance(ts, ShotVideoToolset)
    return cap, ts


async def _check(
    tools: ShotVideoToolset[object], name: str, ctx: RunContext[object], **args: Any
) -> None:
    validator = tools.tools[name].args_validator
    assert validator is not None
    out = validator(ctx, **args)
    assert inspect.isawaitable(out)
    await out


async def _agent_once(cap: ShotVideo[object], args: dict[str, Any]) -> list[ToolReturnPart]:
    def call_once(messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        return ModelResponse(
            parts=[ToolCallPart("generate_shot_frames", args, tool_call_id="c1")]
            if len(messages) == 1
            else [TextPart("好")]
        )

    res = await Agent(FunctionModel(call_once), capabilities=with_requirements(cap, cap.space)).run(
        "出帧", deps=_deps()
    )
    return [
        p
        for m in res.all_messages()
        for p in m.parts
        if isinstance(p, ToolReturnPart) and p.outcome == "retried"
    ]


async def test_argument_reference_and_plan_shot_frames_guards_and_reuse(
    media: ScriptedMedia,
) -> None:
    files, gens, boards = FakeFileStore(), FakeGenerations(), FakeBoards()
    cap, tools = _mount(files, gens=gens, boards=boards)
    ctx = _ctx()

    with pytest.raises(RuntimeError, match="AgentRunDeps"):
        await tools.plan_shot_frames(_ctx(object()), VIDEO)
    for bad_url in ("ref.mp4", "file:///etc/passwd", "ftp://host/a.mp4"):
        with pytest.raises(ModelRetry, match="http"):
            await _check(tools, "plan_shot_frames", ctx, video_url=bad_url)
    await _check(tools, "plan_shot_frames", ctx, video_url="https://cdn.test/unseen.mp4")
    assert media.asked == []

    def check_gen(refs: list[str]) -> Any:
        return _check(
            tools,
            "generate_shot_frames",
            ctx,
            frames=ONE,
            reference_images=refs,
            global_reference="全局",
            target_aspect="9:16",
        )

    media.set("https://cdn.test/S1-1.jpg", (502, None))
    for bad_refs, match in (
        (["grid.png"], "参考图"),
        ([VIDEO], "@Image1：不是图片"),
        (["https://cdn.test/S1-1.jpg"], "@Image1"),
    ):
        with pytest.raises(ModelRetry, match=match):
            await check_gen(bad_refs)
    from_mcp = "https://mcp.example.com/blob/7f3a"
    media.set(from_mcp, (200, "image/png"))
    await check_gen([from_mcp])
    assert from_mcp in media.asked

    await files.write(NS, EXTRACTION_PATH, _ledger())
    broken = "https://cdn.test/made-up.jpg"
    media.set(broken, (404, None))
    refusals = await _agent_once(
        cap,
        {
            "frames": [{"no": "S1-1", "prompt": "猫"}],
            "reference_images": ["https://cdn.test/ok.jpg", broken],
            "global_reference": "全局",
            "target_aspect": "9:16",
        },
    )
    assert (
        len(refusals) == 1
        and "@Image2" in refusals[0].model_response_str()
        and "made-up" not in refusals[0].model_response_str()
        and gens.submitted == []
    )

    gens.outcomes = [Outcome("failed", None, "PROVIDER_REJECTED")]
    with capture_logs() as logs:
        assert (
            await _agent_once(
                cap,
                {
                    "frames": json.dumps([{"no": "S1-1", "prompt": "猫"}], ensure_ascii=False),
                    "reference_images": [],
                    "global_reference": "全局",
                    "target_aspect": "9:16",
                },
            )
            == []
        )
    assert [log["field"] for log in logs if log["event"] == "工具参数以字符串传入，已解析"] == [
        "frames"
    ]

    # plan_shot_frames guards, port errors, happy path, and idempotent reuse
    pf = FakeFileStore()
    _, ptools = _mount(pf, boards=boards)
    for doc, match in (
        (None, "video_parser"),
        ("## 4、逐镜拉片表\n无时间码\n", "edit_file"),
        ("**[00:05.000-00:02.000]** 中景", "终点不晚于起点"),
    ):
        if doc is not None:
            await pf.write(NS, video_doc_path(VIDEO), doc)
        with pytest.raises(ModelRetry, match=match):
            await ptools.plan_shot_frames(ctx, VIDEO)
    assert boards.calls == []

    await pf.write(NS, video_doc_path(VIDEO), DOC)
    for err in (ShotsOutOfRange("越界"), BoardsUnreadable("读不到"), BoardsNotStored("存不上")):
        boards.error = err
        with pytest.raises(ModelRetry) as caught:
            await ptools.plan_shot_frames(ctx, VIDEO)
        assert caught.value.message == str(err)
    assert await pf.read(NS, EXTRACTION_PATH) is None

    boards.error = None
    boards.calls.clear()
    res = await ptools.plan_shot_frames(ctx, VIDEO)
    assert (boards.calls[0].video_url, boards.calls[0].rows, boards.calls[0].previous) == (
        VIDEO,
        parse_shot_rows(DOC),
        None,
    )
    assert (
        isinstance(res, ToolReturn)
        and isinstance(res.return_value, dict)
        and res.return_value["boards"] == [{"board": 1, "shots": [1, 2], "url": board_url(1)}]
    )
    first_ledger = await pf.read(NS, EXTRACTION_PATH)
    assert first_ledger is not None
    await ptools.plan_shot_frames(ctx, VIDEO)
    assert (
        boards.calls[1].previous is not None and await pf.read(NS, EXTRACTION_PATH) == first_ledger
    )


async def test_generate_input_guards_preview_tagging_fallback_and_timeout() -> None:
    files, gens = FakeFileStore(), FakeGenerations()
    _, tools = _mount(files, gens=gens)
    ctx = _ctx()

    for bad_ledger in (
        None,
        json.dumps({"extractionVersion": 1, "extractionKey": "k", "boards": [{"board": 1}]}),
    ):
        if bad_ledger is not None:
            await files.write(NS, EXTRACTION_PATH, bad_ledger)
        with pytest.raises(ModelRetry, match="plan_shot_frames"):
            await tools.generate_shot_frames(ctx, ONE, [], "全局", "9:16")

    await files.write(NS, EXTRACTION_PATH, _ledger())
    for frames, match in (
        ([], "1-4"),
        ([FrameRequest(no=f"S1-{i}", prompt="猫") for i in range(1, 6)], "1-4"),
        ([FrameRequest(no="8-3", prompt="猫")], "形状"),
        ([FrameRequest(no="S1-1", prompt="猫"), FrameRequest(no="S1-1", prompt="狗")], "重复"),
        ([FrameRequest(no="S1-1", prompt=" ")], "为空"),
    ):
        with pytest.raises(ModelRetry, match=match):
            await tools.generate_shot_frames(ctx, frames, [], "全局", "9:16")
    with pytest.raises(ModelRetry, match="global_reference"):
        await tools.generate_shot_frames(ctx, ONE, [], "  ", "9:16")
    with pytest.raises(ModelRetry, match="aspect_ratio"):
        await tools.generate_shot_frames(ctx, ONE, [], "全局", "17:9")
    for cells, match in (([], "1-4"), (["人"] * 5, "1-4"), (["人", " "], "第 2 格")):
        with pytest.raises(ModelRetry, match=match):
            await tools.generate_anchor_sheet(ctx, cells)

    bad_ctx = _ctx(_deps(conversation_id="thread-1"))
    await files.write(f"{USER}/thread-1", EXTRACTION_PATH, _ledger())
    with pytest.raises(RuntimeError, match="UUID") as bad_err:
        await tools.generate_shot_frames(bad_ctx, ONE, [], "全局", "9:16")
    assert "thread-1" not in str(bad_err.value)
    with pytest.raises(RuntimeError, match="UUID"):
        await tools.generate_anchor_sheet(bad_ctx, ["猫"])
    assert gens.submitted == []

    for preview in (False, True):
        cid = str(uuid.uuid4())
        await files.write(f"{USER}/{cid}", EXTRACTION_PATH, _ledger())
        pctx = _ctx(_deps(conversation_id=cid, preview=preview))
        await tools.generate_shot_frames(
            pctx, [FrameRequest(no="S9-2", prompt="猫")], [], "全局", "9:16"
        )
        assert gens.submitted[-1].conversation_id == (None if preview else cid)
        await tools.generate_anchor_sheet(pctx, ["猫"])
        assert gens.submitted[-1].conversation_id == (None if preview else cid)

    for code in (
        "PROVIDER_UNREACHABLE",
        "PROVIDER_REJECTED",
        "OUTPUT_STORE_FAILED",
        "PROVIDER_TIMEOUT",
    ):
        gens.submitted.clear()
        gens.outcomes = [Outcome("failed", None, code)]
        with pytest.raises(ToolFailed, match=code):
            await tools.generate_shot_frames(ctx, ONE, [], "全局参考", "9:16")
        assert gens.channels() == ["dev", "dev", "pro"]
    assert (gens.submitted[0].resolution, gens.submitted[0].prompt.count("visual_prompt:")) == (
        GRID_RESOLUTION,
        4,
    )

    gens.submitted.clear()
    gens.outcomes = [Outcome("failed", None, "PROVIDER_REJECTED")]
    _, dev_only = _mount(files, gens=gens, policy=replace(FAST, dev_attempts=2, pro_attempts=0))
    with pytest.raises(ToolFailed, match="PROVIDER_REJECTED"):
        await dev_only.generate_shot_frames(ctx, ONE, [], "全局", "9:16")
    assert gens.channels() == ["dev", "dev"]

    gens.submitted.clear()
    gens.job_ids.clear()
    gens.outcomes = [Outcome("submitted", None)]
    _, short_wait = _mount(
        files,
        gens=gens,
        policy=replace(FAST, dev_attempts=1, pro_attempts=1, total_timeout_seconds=0.02),
    )
    with capture_logs() as logs, pytest.raises(ToolFailed, match="TOOL_WAIT_TIMEOUT"):
        await short_wait.generate_shot_frames(ctx, ONE, [], "全局", "9:16")
    assert gens.channels() == ["dev"] and (logs[-1]["error_code"], logs[-1]["job_id"]) == (
        "TOOL_WAIT_TIMEOUT",
        str(gens.job_ids[0]),
    )


@dataclass
class PollingBackend:
    polls: list[httpx.Response | httpx.HTTPError]
    submissions: int = 0
    queries: int = 0

    def __call__(self, req: httpx.Request) -> httpx.Response:
        job: dict[str, Any] = {"job_id": str(HTTP_JOB), "channel": "dev"}
        if req.method == "POST":
            self.submissions += 1
            return httpx.Response(200, json={**job, "status": "pending"})
        self.queries += 1
        if self.polls:
            ans = self.polls.pop(0)
            if isinstance(ans, httpx.HTTPError):
                raise ans
            return ans
        return httpx.Response(200, json={**job, "status": "completed", "output_url": GRID})

    def tools(self, files: FakeFileStore, cuts: FakeCuts) -> ShotVideoToolset[object]:
        api = InternalApi(
            httpx.AsyncClient(transport=httpx.MockTransport(self), base_url="http://server.test")
        )
        ts = mount_shot_video(
            space=FileSpace(store=files, namespace=workspace_namespace),
            generations=HttpImageGenerations(api),
            boards=FakeBoards(),
            cuts=cuts,
            policy=FAST,
        ).get_toolset()
        assert isinstance(ts, ShotVideoToolset)
        return ts


async def test_http_polling_and_grid_cutting_success_and_error_paths() -> None:
    files, gens, cuts = FakeFileStore(), FakeGenerations(), FakeCuts()
    await files.write(NS, EXTRACTION_PATH, _ledger())
    ctx = _ctx()

    transient = PollingBackend(
        polls=[
            httpx.Response(503, json={"detail": "down"}),
            httpx.ConnectError("refused"),
            httpx.Response(502, text="bad"),
        ]
    )
    with capture_logs() as logs:
        res = await transient.tools(files, cuts).generate_shot_frames(ctx, ONE, [], "全局", "9:16")
    assert res.return_value == {"frames": [{"no": "S1-1", "url": cut_url(HTTP_JOB, "S1-1")}]} and (
        transient.submissions,
        transient.queries,
    ) == (1, 4)
    assert [log["job_id"] for log in logs if log["event"] == "查出图任务暂时失败"] == [
        str(HTTP_JOB)
    ] * 3

    missing = PollingBackend(polls=[httpx.Response(404, json={"detail": "Not Found"})])
    with pytest.raises(InternalApiError, match="答 404"):
        await missing.tools(files, cuts).generate_shot_frames(ctx, ONE, [], "全局", "9:16")
    assert (missing.submissions, missing.queries) == (1, 1)

    cuts.calls.clear()
    _, tools = _mount(files, gens=gens, cuts=cuts)
    f_res = await tools.generate_shot_frames(
        ctx,
        [FrameRequest(no="S1-1", prompt="雨中"), FrameRequest(no="S2-1", prompt="鞋底")],
        [],
        "全局",
        "9:16",
    )
    assert (
        cuts.calls[0].cells == ShotCells(cell_ids=("S1-1", "S2-1"))
        and cuts.calls[0].aspect == "9:16"
    )
    assert f_res.return_value == {
        "frames": [
            {"no": "S1-1", "url": cut_url(gens.job_ids[0], "S1-1")},
            {"no": "S2-1", "url": cut_url(gens.job_ids[0], "S2-1")},
        ]
    }

    a_res = await tools.generate_anchor_sheet(ctx, ["女性", "门厅"])
    assert (
        gens.submitted[-1].reference_image_urls,
        gens.submitted[-1].aspect_ratio,
        gens.submitted[-1].resolution,
    ) == ((), ANCHOR_ASPECT, GRID_RESOLUTION)
    assert cuts.calls[1].cells == AnchorSheets(indexes=(1, 2)) and cuts.calls[1].aspect is None
    assert a_res.return_value == {
        "images": [
            {"index": 1, "url": cut_url(gens.job_ids[1], 1)},
            {"index": 2, "url": cut_url(gens.job_ids[1], 2)},
        ]
    }

    cuts.error = GridCutFailed("OSS 写入失败")
    for is_anchor, msg in ((False, "镜头帧处理失败。"), (True, "设定图处理失败。")):
        with capture_logs() as logs, pytest.raises(ToolFailed) as err:
            await (
                tools.generate_anchor_sheet(ctx, ["女性"])
                if is_anchor
                else tools.generate_shot_frames(ctx, ONE, [], "全局", "9:16")
            )
        assert (err.value.message, logs[-1]["reason"]) == (msg, "OSS 写入失败")

    cuts.error = ConnectionError("数据库断了")
    with pytest.raises(ConnectionError, match="数据库断了"):
        await tools.generate_shot_frames(ctx, ONE, [], "全局", "9:16")
