from __future__ import annotations

import json
import re
import subprocess
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

import httpx
import pytest
from agent_runtime.file_store.store import FileSpace
from agent_runtime.harness.media import media_tag
from agent_runtime.harness.transcript.from_messages import turns_from_messages
from agent_runtime.harness.transcript.live import LiveConversations
from agent_runtime.harness.transcript.projector import TranscriptEventStream
from agent_runtime.plugins.workspace.scope import workspace_namespace
from agent_runtime.run_deps import AgentRunDeps
from agent_runtime.transcript.prompts import TextContent
from agent_runtime.transcript.turns import MAIN_AGENT_ID, ToolCall
from iclip_video.shot_video.capability import GenerationPolicy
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
from pydantic_ai import Agent
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ToolReturn,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, DeltaToolCalls, FunctionModel
from pydantic_ai.models.test import TestModel
from pydantic_ai.tools import RunContext
from pydantic_ai.usage import RunUsage
from pydantic_ai_harness.media import FileMediaStore
from structlog.testing import capture_logs

from iclip.app.shot_media import FrameBoardsAdapter, GridCutsAdapter
from iclip.platform.media.codec import SOFTWARE
from iclip.platform.media.errors import MediaError
from iclip.platform.media.process import ffmpeg_available
from iclip.platform.object_store.layout import MEDIA_PATHS
from iclip.platform.object_store.store import ObjectStoreUnavailable
from iclip.platform.shot_media.ffmpeg import extract_frames
from tests.helpers.fetch_url import all_own, as_is
from tests.helpers.file_store import FakeFileStore
from tests.helpers.media import BROKEN_DECODE, CODECS, local_codec
from tests.helpers.shot_video import (
    FakeCutRecords,
    FakeGenerations,
    FakeObjects,
    Outcome,
    mount_shot_video,
)

pytestmark = pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe")

GRID_URL = "https://cdn.test/grid.png"
OSS_IMAGE_URL = "https://bucket.oss-ap-southeast-1.aliyuncs.com/style.jpg"
BIG_GRID_URL = "https://cdn.test/grid-4k.png"
PLAIN_URL = "https://cdn.test/plain.png"
VIDEO_URL = "https://cdn.test/clip.mp4"
USER = uuid.UUID("22222222-2222-2222-2222-222222222222")
CONVERSATION = "44444444-4444-4444-4444-444444444444"
DOCUMENT = (
    "| 结构层级 | Storyline |\n"
    "| Rain-Step Hook | **[00:00.000-00:01.500]** 中景……<br><br>"
    "**[00:01.500-00:03.000]** 特写…… |\n"
)
FAST = GenerationPolicy(
    poll_interval_seconds=0.001,
    dev_attempts=2,
    pro_attempts=1,
    backoff_seconds=0.001,
    backoff_factor=1.0,
    total_timeout_seconds=1800.0,
)
STORE_DOWN = "OSS 写入失败（试了 3 次）: Read timed out"
_USER_SENT = f"{media_tag('video', VIDEO_URL)}{media_tag('image', OSS_IMAGE_URL)} 帮我拆一下"


@dataclass(frozen=True, slots=True)
class Grid:
    left: int
    gutter_w: int
    right: int
    top: int
    gutter_h: int
    bottom: int

    @property
    def width(self) -> int:
        return self.left + self.gutter_w + self.right

    @property
    def height(self) -> int:
        return self.top + self.gutter_h + self.bottom

    def cell_sizes(self) -> list[tuple[int, int]]:
        return sorted(
            [
                (self.left, self.top),
                (self.right, self.top),
                (self.left, self.bottom),
                (self.right, self.bottom),
            ]
        )


SMALL = Grid(left=180, gutter_w=6, right=218, top=150, gutter_h=6, bottom=248)
BIG = Grid(left=600, gutter_w=20, right=780, top=500, gutter_h=20, bottom=680)


def run_ffmpeg(args: list[str]) -> None:
    result = subprocess.run(["ffmpeg", "-v", "error", "-y", *args], capture_output=True)
    if result.returncode != 0:
        raise AssertionError(result.stderr.decode(errors="replace"))


def make_grid_png(path: Path, grid: Grid) -> bytes:
    boxes = [
        (0, 0, grid.left, grid.top, "red"),
        (grid.left + grid.gutter_w, 0, grid.right, grid.top, "green"),
        (0, grid.top + grid.gutter_h, grid.left, grid.bottom, "blue"),
        (grid.left + grid.gutter_w, grid.top + grid.gutter_h, grid.right, grid.bottom, "orange"),
    ]
    filters = ",".join(
        f"drawbox=x={x}:y={y}:w={w}:h={h}:color={color}@1:t=fill" for x, y, w, h, color in boxes
    )
    run_ffmpeg(
        [
            "-f", "lavfi", "-i", f"color=c=white:s={grid.width}x{grid.height}",
            "-vf", filters, "-frames:v", "1", str(path),
        ]
    )  # fmt: skip
    return path.read_bytes()


def make_clip_mp4(path: Path) -> bytes:
    run_ffmpeg(
        [
            "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=3",
            "-pix_fmt", "yuv420p", str(path),
        ]
    )  # fmt: skip
    return path.read_bytes()


def make_client(payloads: dict[str, bytes]) -> httpx.AsyncClient:
    def handler(request: httpx.Request) -> httpx.Response:
        body = payloads.get(str(request.url))
        return httpx.Response(404) if body is None else httpx.Response(200, content=body)

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def make_context(*, said: str = _USER_SENT) -> RunContext[object]:
    deps = AgentRunDeps(
        app_id="video", user_id=str(USER), conversation_id=CONVERSATION, user_name="logan"
    )
    return RunContext[object](
        deps=deps,
        model=TestModel(),
        usage=RunUsage(),
        messages=[ModelRequest(parts=[UserPromptPart(content=said)])],
    )


def make_tools(
    client: httpx.AsyncClient,
    objects: FakeObjects,
    files: FakeFileStore,
    *,
    generations: FakeGenerations | None = None,
    records: FakeCutRecords | None = None,
) -> ShotVideoToolset[object]:
    toolset = mount_shot_video(
        space=FileSpace(store=files, namespace=workspace_namespace),
        generations=generations or FakeGenerations(),
        objects=objects,
        records=records or FakeCutRecords(),
        client=client,
        fetch_url=as_is,
        policy=FAST,
        codec=SOFTWARE,
    ).get_toolset()
    assert isinstance(toolset, ShotVideoToolset)
    return toolset


def probe_size(data: bytes) -> tuple[int, int]:
    with TemporaryDirectory(prefix="shot-video-probe-") as tmp:
        path = Path(tmp) / "image.jpg"
        path.write_bytes(data)
        result = subprocess.run(
            [
                "ffprobe", "-v", "error", "-select_streams", "v:0",
                "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", str(path),
            ],
            capture_output=True,
        )  # fmt: skip
        if result.returncode != 0:
            raise AssertionError(result.stderr.decode(errors="replace"))
        width, height = result.stdout.decode().strip().split("x")
        return int(width), int(height)


@pytest.fixture(scope="module")
def media() -> dict[str, bytes]:
    with TemporaryDirectory(prefix="shot-video-fixtures-") as tmp:
        root = Path(tmp)
        plain = root / "plain.png"
        run_ffmpeg(["-f", "lavfi", "-i", "color=c=gray:s=400x400", "-frames:v", "1", str(plain)])
        return {
            GRID_URL: make_grid_png(root / "grid.png", SMALL),
            BIG_GRID_URL: make_grid_png(root / "grid-4k.png", BIG),
            PLAIN_URL: plain.read_bytes(),
            VIDEO_URL: make_clip_mp4(root / "clip.mp4"),
        }


async def test_grid_cutting_follows_gutters_scales_4k_and_falls_back_evenly(
    media: dict[str, bytes],
) -> None:
    async with make_client(media) as client:
        for url, expected, tol in (
            (GRID_URL, SMALL.cell_sizes(), 0),
            (BIG_GRID_URL, BIG.cell_sizes(), 8),
        ):
            objects = FakeObjects()
            tools = make_tools(
                client,
                objects,
                FakeFileStore(),
                generations=FakeGenerations(outcomes=[Outcome(output_url=url)]),
            )
            await tools.generate_anchor_sheet(make_context(), ["人物", "门厅", "道具", "街景"])
            sizes = sorted(probe_size(cell) for cell in objects.written.values())
            for (w, h), (want_w, want_h) in zip(sizes, expected, strict=True):
                assert abs(w - want_w) <= tol and abs(h - want_h) <= tol

        plain_objects = FakeObjects()
        plain_gens = FakeGenerations(outcomes=[Outcome(output_url=PLAIN_URL)])
        tools = make_tools(client, plain_objects, FakeFileStore(), generations=plain_gens)
        with capture_logs() as logs:
            result = await tools.generate_anchor_sheet(make_context(), ["全身正面平视的女性"])
    assert isinstance(result, ToolReturn)
    assert [probe_size(cell) for cell in plain_objects.written.values()] == [(200, 200)]
    fallbacks = [log for log in logs if log["event"] == "网格分隔带检测不全，按等分裁切"]
    assert [(log["job_id"], log["cells"]) for log in fallbacks] == [(str(plain_gens.job_ids[0]), 4)]


@pytest.mark.parametrize("codec_name", list(CODECS))
async def test_extracting_frames_gives_one_per_interval(
    codec_name: str, media: dict[str, bytes], tmp_path: Path
) -> None:
    clip = tmp_path / "clip.mp4"
    clip.write_bytes(media[VIDEO_URL])
    out_dir = tmp_path / "frames"
    out_dir.mkdir()
    frames = await extract_frames(clip, fps=2, out_dir=out_dir, codec=local_codec(codec_name))
    assert len(frames) == 6
    assert {probe_size(frame.read_bytes()) for frame in frames} == {(320, 240)}


async def test_extracting_frames_puts_the_decode_options_on_the_input(
    media: dict[str, bytes], tmp_path: Path
) -> None:
    clip = tmp_path / "clip.mp4"
    clip.write_bytes(media[VIDEO_URL])
    with pytest.raises(MediaError, match="no-such-accel"):
        await extract_frames(clip, fps=2, out_dir=tmp_path, codec=BROKEN_DECODE)


async def test_processing_failure_is_an_error_in_real_agent_live_and_history(
    media: dict[str, bytes], tmp_path: Path
) -> None:
    secret_detail = "private-storage-response-with-signature"
    objects = FakeObjects(error=ObjectStoreUnavailable(secret_detail))
    files = FakeFileStore()
    generations = FakeGenerations(outcomes=[Outcome(output_url=GRID_URL)])
    received: list[ToolReturnPart] = []

    async def model_stream(
        messages: list[ModelMessage], _info: AgentInfo
    ) -> AsyncIterator[str | DeltaToolCalls]:
        returns = [
            part
            for message in messages
            for part in message.parts
            if isinstance(part, ToolReturnPart)
        ]
        if not returns:
            yield {
                0: DeltaToolCall(
                    name="generate_anchor_sheet",
                    json_args=json.dumps({"cells": ["全身正面平视的女性"]}),
                    tool_call_id="call_anchor",
                )
            }
        else:
            received.extend(returns)
            yield "本次设定图没有完成。"

    run_id = "anchor-failed-run"
    prompt = "请生成设定图。"
    conversations = LiveConversations()
    projector = TranscriptEventStream(
        media=FileMediaStore(tmp_path), run_id=run_id, content=(TextContent(text=prompt),)
    )
    async with make_client(media) as client:
        tools = make_tools(client, objects, files, generations=generations)
        agent = Agent(
            FunctionModel(stream_function=model_stream),
            deps_type=object,
            toolsets=[tools],
            retries=0,
        )
        async with agent.run_stream_events(
            prompt, deps=make_context().deps, run_id=run_id
        ) as events:
            async for batch in projector.transform_stream(events):
                conversations.append("thread-1", MAIN_AGENT_ID, batch)
            result = events.result

    assert result is not None and result.output == "本次设定图没有完成。"
    assert len(received) == 1 and received[0].outcome == "failed"
    told = received[0].content
    assert isinstance(told, str) and told and secret_detail not in told
    live = conversations.agent("thread-1", MAIN_AGENT_ID).turns
    history = turns_from_messages(result.all_messages(), turn_states={run_id: "completed"})
    for turns in (live, history):
        assert len(turns) == 1 and turns[0].outcome == "completed"
        calls = [item for item in turns[0].items if isinstance(item, ToolCall)]
        assert len(calls) == 1 and calls[0].outcome == "failed" and calls[0].output == told
        assert secret_detail not in turns[0].model_dump_json()
        assert str(generations.job_ids[0]) not in turns[0].model_dump_json()


def boards_adapter(client: httpx.AsyncClient, objects: FakeObjects) -> FrameBoardsAdapter:
    return FrameBoardsAdapter(all_own(client), objects=objects, codec=SOFTWARE)


def cuts_adapter(
    client: httpx.AsyncClient, objects: FakeObjects, records: FakeCutRecords
) -> GridCutsAdapter:
    return GridCutsAdapter(client, fetch_url=as_is, objects=objects, records=records)


async def test_boards_and_cuts_adapters_cover_reuse_and_error_translation(
    media: dict[str, bytes],
) -> None:
    rows = parse_shot_rows(DOCUMENT)
    async with make_client(media) as client:
        objects = FakeObjects()
        built = await boards_adapter(client, objects).boards(
            video_url=VIDEO_URL, rows=rows, previous=None
        )
        written = dict(objects.written)
        again = await boards_adapter(client, objects).boards(
            video_url=VIDEO_URL, rows=rows, previous=built.ledger
        )
        board_key = MEDIA_PATHS.shot_board(extraction_key=built.ledger.extraction_key, index=1)
        assert not built.reused and again.reused and again.ledger is built.ledger
        assert [(b.board, b.url) for b in built.ledger.boards] == [
            (1, objects.public_url(board_key))
        ]
        assert list(written) == [board_key] and objects.written == written

        out_objs = FakeObjects()
        with pytest.raises(ShotsOutOfRange) as oob:
            await boards_adapter(client, out_objs).boards(
                video_url=VIDEO_URL,
                rows=parse_shot_rows("**[00:00.000-00:09.000]** 中景"),
                previous=None,
            )
        assert re.fullmatch(
            r"镜头时间戳越界（视频时长 \d+ms）：镜头 1。对着拆解文档核一遍，用 edit_file 就地改正后重新调用。",
            str(oob.value),
        )
        assert out_objs.written == {}

        with pytest.raises(BoardsNotStored) as not_stored:
            await boards_adapter(
                client, FakeObjects(error=ObjectStoreUnavailable(STORE_DOWN))
            ).boards(video_url=VIDEO_URL, rows=rows, previous=None)
        assert str(not_stored.value) == (
            f"图片没存进对象存储：{STORE_DOWN}。重新调用一次；已经存下的会直接复用，不重传。"
        )

        with pytest.raises(BoardsUnreadable) as unreadable:
            await FrameBoardsAdapter(
                all_own(client), objects=FakeObjects(), codec=BROKEN_DECODE
            ).boards(video_url=VIDEO_URL, rows=rows, previous=None)
        assert isinstance(unreadable.value.__cause__, MediaError)
        assert "no-such-accel" in str(unreadable.value)

        # Cuts adapter success + error translation
        cut_objs, records = FakeObjects(), FakeCutRecords()
        job_id = uuid.uuid4()
        urls = await cuts_adapter(client, cut_objs, records).cut(
            USER, job_id, grid_url=GRID_URL, cells=AnchorSheets(indexes=(1, 2)), aspect=None
        )
        keys = [
            f"iclip/agent/anchor-sheets/{job_id}/1.jpg",
            f"iclip/agent/anchor-sheets/{job_id}/2.jpg",
        ]
        assert (
            urls == tuple(cut_objs.public_url(k) for k in keys) and list(cut_objs.written) == keys
        )
        assert [probe_size(c) for c in cut_objs.written.values()] == [
            (SMALL.left, SMALL.top),
            (SMALL.right, SMALL.top),
        ]
        assert records.cuts == [(job_id, urls)]

        for aspect, store_error, reason in (
            ("9-16", None, "画幅要写成 宽:高，比如 9:16；收到的是 '9-16'"),
            (None, ObjectStoreUnavailable(STORE_DOWN), STORE_DOWN),
        ):
            err_records = FakeCutRecords()
            with pytest.raises(GridCutFailed) as cut_err:
                await cuts_adapter(client, FakeObjects(error=store_error), err_records).cut(
                    USER,
                    uuid.uuid4(),
                    grid_url=GRID_URL,
                    cells=ShotCells(cell_ids=("S1-1",)),
                    aspect=aspect,
                )
            assert str(cut_err.value) == reason and err_records.cuts == []
