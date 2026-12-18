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


async def _ledgered() -> FakeFileStore:
    files = FakeFileStore()
    await files.write(NS, EXTRACTION_PATH, _ledger())
    return files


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


async def _check_refs(tools: ShotVideoToolset[object], refs: list[str]) -> None:
    await _check(
        tools,
        "generate_shot_frames",
        _ctx(),
        frames=ONE,
        reference_images=refs,
        global_reference="全局",
        target_aspect="9:16",
    )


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


async def test_missing_run_identity_is_a_bug_not_a_retry() -> None:
    _, tools = _mount(FakeFileStore())

    with pytest.raises(RuntimeError, match="AgentRunDeps"):
        await tools.plan_shot_frames(_ctx(object()), VIDEO)


@pytest.mark.parametrize(
    "bad_url",
    (
        pytest.param("ref.mp4", id="relative"),
        pytest.param("file:///etc/passwd", id="file"),
        pytest.param("ftp://host/a.mp4", id="ftp"),
    ),
)
async def test_tools_only_take_http_urls(media: ScriptedMedia, bad_url: str) -> None:
    _, tools = _mount(FakeFileStore())

    with pytest.raises(ModelRetry, match="http"):
        await _check(tools, "plan_shot_frames", _ctx(), video_url=bad_url)
    assert media.asked == []


async def test_plan_takes_any_http_video_without_probing_it(media: ScriptedMedia) -> None:
    _, tools = _mount(FakeFileStore())

    await _check(tools, "plan_shot_frames", _ctx(), video_url="https://cdn.test/unseen.mp4")

    assert media.asked == []


@pytest.mark.parametrize(
    ("bad_refs", "match"),
    (
        pytest.param(["grid.png"], "参考图", id="not-http"),
        pytest.param([VIDEO], "@Image1：不是图片", id="a-video"),
        pytest.param(["https://cdn.test/S1-1.jpg"], "@Image1", id="does-not-answer"),
    ),
)
async def test_reference_images_must_be_http_images_that_open(
    media: ScriptedMedia, bad_refs: list[str], match: str
) -> None:
    _, tools = _mount(FakeFileStore())
    media.set("https://cdn.test/S1-1.jpg", (502, None))

    with pytest.raises(ModelRetry, match=match):
        await _check_refs(tools, bad_refs)


async def test_a_reachable_reference_never_seen_in_the_conversation_is_taken(
    media: ScriptedMedia,
) -> None:
    _, tools = _mount(FakeFileStore())
    from_mcp = "https://mcp.example.com/blob/7f3a"
    media.set(from_mcp, (200, "image/png"))

    await _check_refs(tools, [from_mcp])

    assert from_mcp in media.asked


async def test_a_reference_that_does_not_open_is_refused_before_any_generation(
    media: ScriptedMedia,
) -> None:
    gens = FakeGenerations()
    cap, _ = _mount(await _ledgered(), gens=gens)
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


async def test_stringified_frames_are_parsed_on_the_agent_path() -> None:
    gens = FakeGenerations(outcomes=[Outcome("failed", None, "PROVIDER_REJECTED")])
    cap, _ = _mount(await _ledgered(), gens=gens)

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


@pytest.mark.parametrize(
    ("doc", "match"),
    (
        pytest.param(None, "video_parser", id="no-document"),
        pytest.param("## 4、逐镜拉片表\n无时间码\n", "edit_file", id="no-timecode"),
        pytest.param("**[00:05.000-00:02.000]** 中景", "终点不晚于起点", id="broken-timecode"),
    ),
)
async def test_plan_needs_a_readable_document_before_asking_for_boards(
    doc: str | None, match: str
) -> None:
    pf, boards = FakeFileStore(), FakeBoards()
    _, ptools = _mount(pf, boards=boards)
    if doc is not None:
        await pf.write(NS, video_doc_path(VIDEO), doc)

    with pytest.raises(ModelRetry, match=match):
        await ptools.plan_shot_frames(_ctx(), VIDEO)
    assert boards.calls == []


@pytest.mark.parametrize(
    "err",
    (
        pytest.param(ShotsOutOfRange("越界"), id="out-of-range"),
        pytest.param(BoardsUnreadable("读不到"), id="unreadable"),
        pytest.param(BoardsNotStored("存不上"), id="not-stored"),
    ),
)
async def test_plan_hands_the_port_failure_to_the_model_word_for_word(err: Exception) -> None:
    pf = FakeFileStore()
    _, ptools = _mount(pf, boards=FakeBoards(error=err))
    await pf.write(NS, video_doc_path(VIDEO), DOC)

    with pytest.raises(ModelRetry) as caught:
        await ptools.plan_shot_frames(_ctx(), VIDEO)
    assert caught.value.message == str(err)
    assert await pf.read(NS, EXTRACTION_PATH) is None


async def test_plan_writes_the_ledger_the_boards_port_built() -> None:
    pf, boards = FakeFileStore(), FakeBoards()
    _, ptools = _mount(pf, boards=boards)
    await pf.write(NS, video_doc_path(VIDEO), DOC)

    res = await ptools.plan_shot_frames(_ctx(), VIDEO)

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


async def test_plan_hands_the_workspace_ledger_to_the_port_and_keeps_it_when_reused() -> None:
    pf, boards = FakeFileStore(), FakeBoards()
    _, ptools = _mount(pf, boards=boards)
    await pf.write(NS, video_doc_path(VIDEO), DOC)
    await ptools.plan_shot_frames(_ctx(), VIDEO)
    first_ledger = await pf.read(NS, EXTRACTION_PATH)
    assert first_ledger is not None

    await ptools.plan_shot_frames(_ctx(), VIDEO)

    assert (
        boards.calls[1].previous is not None and await pf.read(NS, EXTRACTION_PATH) == first_ledger
    )


@pytest.mark.parametrize(
    "bad_ledger",
    (
        pytest.param(None, id="missing"),
        pytest.param(
            json.dumps({"extractionVersion": 1, "extractionKey": "k", "boards": [{"board": 1}]}),
            id="broken",
        ),
    ),
)
async def test_generate_needs_the_extraction_ledger(bad_ledger: str | None) -> None:
    files, gens = FakeFileStore(), FakeGenerations()
    _, tools = _mount(files, gens=gens)
    if bad_ledger is not None:
        await files.write(NS, EXTRACTION_PATH, bad_ledger)

    with pytest.raises(ModelRetry, match="plan_shot_frames"):
        await tools.generate_shot_frames(_ctx(), ONE, [], "全局", "9:16")
    assert gens.submitted == []


@pytest.mark.parametrize(
    ("frames", "global_reference", "aspect", "match"),
    (
        pytest.param([], "全局", "9:16", "1-4", id="no-frames"),
        pytest.param(
            [FrameRequest(no=f"S1-{i}", prompt="猫") for i in range(1, 6)],
            "全局",
            "9:16",
            "1-4",
            id="too-many-frames",
        ),
        pytest.param([FrameRequest(no="8-3", prompt="猫")], "全局", "9:16", "形状", id="bad-shape"),
        pytest.param(
            [FrameRequest(no="S1-1", prompt="猫"), FrameRequest(no="S1-1", prompt="狗")],
            "全局",
            "9:16",
            "重复",
            id="duplicate",
        ),
        pytest.param(
            [FrameRequest(no="S1-1", prompt=" ")], "全局", "9:16", "为空", id="blank-prompt"
        ),
        pytest.param(ONE, "  ", "9:16", "global_reference", id="blank-global-reference"),
        pytest.param(ONE, "全局", "17:9", "aspect_ratio", id="bad-aspect"),
    ),
)
async def test_generate_rejects_bad_input_before_paying(
    frames: list[FrameRequest], global_reference: str, aspect: str, match: str
) -> None:
    gens = FakeGenerations()
    _, tools = _mount(await _ledgered(), gens=gens)

    with pytest.raises(ModelRetry, match=match):
        await tools.generate_shot_frames(_ctx(), frames, [], global_reference, aspect)
    assert gens.submitted == []


@pytest.mark.parametrize(
    ("cells", "match"),
    (
        pytest.param([], "1-4", id="empty"),
        pytest.param(["人"] * 5, "1-4", id="too-many"),
        pytest.param(["人", " "], "第 2 格", id="blank-cell"),
    ),
)
async def test_anchor_sheet_rejects_bad_cells_before_paying(cells: list[str], match: str) -> None:
    gens = FakeGenerations()
    _, tools = _mount(await _ledgered(), gens=gens)

    with pytest.raises(ModelRetry, match=match):
        await tools.generate_anchor_sheet(_ctx(), cells)
    assert gens.submitted == []


async def test_a_conversation_id_that_is_not_a_uuid_is_corrupt_state() -> None:
    files, gens = FakeFileStore(), FakeGenerations()
    _, tools = _mount(files, gens=gens)
    bad_ctx = _ctx(_deps(conversation_id="thread-1"))
    await files.write(f"{USER}/thread-1", EXTRACTION_PATH, _ledger())

    with pytest.raises(RuntimeError, match="UUID") as bad_err:
        await tools.generate_shot_frames(bad_ctx, ONE, [], "全局", "9:16")
    assert "thread-1" not in str(bad_err.value)
    with pytest.raises(RuntimeError, match="UUID"):
        await tools.generate_anchor_sheet(bad_ctx, ["猫"])
    assert gens.submitted == []


@pytest.mark.parametrize(
    "preview", (pytest.param(False, id="conversation"), pytest.param(True, id="preview"))
)
async def test_generation_tags_only_conversations(preview: bool) -> None:
    files, gens = FakeFileStore(), FakeGenerations()
    _, tools = _mount(files, gens=gens)
    cid = str(uuid.uuid4())
    await files.write(f"{USER}/{cid}", EXTRACTION_PATH, _ledger())
    pctx = _ctx(_deps(conversation_id=cid, preview=preview))

    await tools.generate_shot_frames(
        pctx, [FrameRequest(no="S9-2", prompt="猫")], [], "全局", "9:16"
    )
    assert gens.submitted[-1].conversation_id == (None if preview else cid)
    await tools.generate_anchor_sheet(pctx, ["猫"])
    assert gens.submitted[-1].conversation_id == (None if preview else cid)


@pytest.mark.parametrize(
    "code",
    (
        pytest.param("PROVIDER_UNREACHABLE", id="unreachable"),
        pytest.param("PROVIDER_REJECTED", id="rejected"),
        pytest.param("OUTPUT_STORE_FAILED", id="store-failed"),
        pytest.param("PROVIDER_TIMEOUT", id="timeout"),
    ),
)
async def test_generate_walks_every_channel_on_any_failure(code: str) -> None:
    gens = FakeGenerations(outcomes=[Outcome("failed", None, code)])
    _, tools = _mount(await _ledgered(), gens=gens)

    with pytest.raises(ToolFailed, match=code):
        await tools.generate_shot_frames(_ctx(), ONE, [], "全局参考", "9:16")
    assert gens.channels() == ["dev", "dev", "pro"]


async def test_generate_submits_a_full_grid_at_the_top_tier() -> None:
    gens = FakeGenerations()
    _, tools = _mount(await _ledgered(), gens=gens)

    await tools.generate_shot_frames(_ctx(), ONE, [], "全局参考", "9:16")

    assert (gens.submitted[0].resolution, gens.submitted[0].prompt.count("visual_prompt:")) == (
        GRID_RESOLUTION,
        4,
    )


async def test_generate_stays_on_dev_when_pro_is_off() -> None:
    gens = FakeGenerations(outcomes=[Outcome("failed", None, "PROVIDER_REJECTED")])
    _, dev_only = _mount(
        await _ledgered(), gens=gens, policy=replace(FAST, dev_attempts=2, pro_attempts=0)
    )

    with pytest.raises(ToolFailed, match="PROVIDER_REJECTED"):
        await dev_only.generate_shot_frames(_ctx(), ONE, [], "全局", "9:16")
    assert gens.channels() == ["dev", "dev"]


async def test_generate_timeout_tells_the_agent_not_to_resubmit_and_logs_the_record() -> None:
    gens = FakeGenerations(outcomes=[Outcome("submitted", None)])
    _, short_wait = _mount(
        await _ledgered(),
        gens=gens,
        policy=replace(FAST, dev_attempts=1, pro_attempts=1, total_timeout_seconds=0.02),
    )

    with capture_logs() as logs, pytest.raises(ToolFailed) as raised:
        await short_wait.generate_shot_frames(_ctx(), ONE, [], "全局", "9:16")
    assert str(raised.value) == (
        "等待生成结果超时，任务可能仍在进行；不要自动重新生成，先告诉用户，由用户决定是否重试。"
    )
    assert gens.channels() == ["dev"]
    assert (logs[-1]["event"], logs[-1]["job_id"], logs[-1]["status"]) == (
        "图像工具等待超时",
        str(gens.job_ids[0]),
        "submitted",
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


async def test_generate_keeps_polling_while_the_backend_restarts() -> None:
    transient = PollingBackend(
        polls=[
            httpx.Response(503, json={"detail": "down"}),
            httpx.ConnectError("refused"),
            httpx.Response(502, text="bad"),
        ]
    )
    tools = transient.tools(await _ledgered(), FakeCuts())

    with capture_logs() as logs:
        res = await tools.generate_shot_frames(_ctx(), ONE, [], "全局", "9:16")

    assert res.return_value == {"frames": [{"no": "S1-1", "url": cut_url(HTTP_JOB, "S1-1")}]} and (
        transient.submissions,
        transient.queries,
    ) == (1, 4)
    assert [log["job_id"] for log in logs if log["event"] == "查出图任务暂时失败"] == [
        str(HTTP_JOB)
    ] * 3


async def test_generate_reports_a_deterministic_poll_failure() -> None:
    missing = PollingBackend(polls=[httpx.Response(404, json={"detail": "Not Found"})])
    tools = missing.tools(await _ledgered(), FakeCuts())

    with pytest.raises(InternalApiError, match="答 404"):
        await tools.generate_shot_frames(_ctx(), ONE, [], "全局", "9:16")
    assert (missing.submissions, missing.queries) == (1, 1)


async def test_generate_cuts_the_requested_cells_under_their_frame_numbers() -> None:
    gens, cuts = FakeGenerations(), FakeCuts()
    _, tools = _mount(await _ledgered(), gens=gens, cuts=cuts)

    f_res = await tools.generate_shot_frames(
        _ctx(),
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


async def test_anchor_sheet_submits_a_full_square_grid_without_references() -> None:
    gens = FakeGenerations()
    _, tools = _mount(await _ledgered(), gens=gens)

    await tools.generate_anchor_sheet(_ctx(), ["女性", "门厅"])

    assert (
        gens.submitted[-1].reference_image_urls,
        gens.submitted[-1].aspect_ratio,
        gens.submitted[-1].resolution,
    ) == ((), ANCHOR_ASPECT, GRID_RESOLUTION)


async def test_anchor_sheet_cuts_one_cell_per_entity_without_shrinking() -> None:
    gens, cuts = FakeGenerations(), FakeCuts()
    _, tools = _mount(await _ledgered(), gens=gens, cuts=cuts)

    a_res = await tools.generate_anchor_sheet(_ctx(), ["女性", "门厅"])

    assert cuts.calls[0].cells == AnchorSheets(indexes=(1, 2)) and cuts.calls[0].aspect is None
    assert a_res.return_value == {
        "images": [
            {"index": 1, "url": cut_url(gens.job_ids[0], 1)},
            {"index": 2, "url": cut_url(gens.job_ids[0], 2)},
        ]
    }


@pytest.mark.parametrize(
    ("is_anchor", "msg"),
    (
        pytest.param(False, "镜头帧处理失败。", id="frames"),
        pytest.param(True, "设定图处理失败。", id="anchor-sheet"),
    ),
)
async def test_a_failed_cut_is_a_brief_failure_with_the_reason_in_the_log(
    is_anchor: bool, msg: str
) -> None:
    _, tools = _mount(await _ledgered(), cuts=FakeCuts(error=GridCutFailed("OSS 写入失败")))

    with capture_logs() as logs, pytest.raises(ToolFailed) as err:
        await (
            tools.generate_anchor_sheet(_ctx(), ["女性"])
            if is_anchor
            else tools.generate_shot_frames(_ctx(), ONE, [], "全局", "9:16")
        )
    assert (err.value.message, logs[-1]["reason"]) == (msg, "OSS 写入失败")


async def test_a_cut_that_cannot_be_recorded_goes_up_unchanged() -> None:
    _, tools = _mount(await _ledgered(), cuts=FakeCuts(error=ConnectionError("数据库断了")))

    with pytest.raises(ConnectionError, match="数据库断了"):
        await tools.generate_shot_frames(_ctx(), ONE, [], "全局", "9:16")
