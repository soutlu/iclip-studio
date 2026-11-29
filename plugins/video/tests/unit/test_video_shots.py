from __future__ import annotations

import inspect
import json
import uuid
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from agent_runtime.file_store.store import FileSpace
from agent_runtime.plugins.workspace.scope import workspace_namespace
from agent_runtime.run_deps import AgentRunDeps
from agent_runtime.transcript.display import FileIoDisplay, ToolDisplayRegistry
from pydantic_ai import Agent, ModelRetry
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel
from pydantic_ai.tools import RunContext
from pydantic_ai.usage import RunUsage
from structlog.testing import capture_logs

from iclip_video.shot_document import (
    MAX_REFERENCE_IMAGES,
    SHOTS_PATH,
    ShotDocumentError,
    VideoShotRequest,
    validate_shots_document,
)
from iclip_video.shot_prompt import format_shot_prompt
from iclip_video.shot_rules import MAX_PROMPT_CHARS
from iclip_video.video_shots.capability import VideoShots, VideoShotsToolset
from tests.helpers.file_store import FakeFileStore
from tests.helpers.media_probe import Answer, ScriptedMedia
from tests.helpers.plugins import with_requirements
from tests.helpers.shot_document import FRAME_URL, OTHER_FRAME_URL, one_shot, shots_document

USER = uuid.UUID("11111111-1111-1111-1111-111111111111")
NS = f"{USER}/thread-1"
BROKEN = "https://cdn.test/编的.jpg"


def _setup(
    files: FakeFileStore | None = None,
) -> tuple[type[VideoShots[object]], VideoShots[object], VideoShotsToolset[object], FakeFileStore]:
    fs = files or FakeFileStore()
    plugin = VideoShots[object].bind(space=FileSpace(store=fs, namespace=workspace_namespace))
    cap = plugin.from_spec()
    return plugin, cap, cap.get_toolset(), fs


def _ctx() -> RunContext[object]:
    return RunContext[object](
        deps=AgentRunDeps(user_id=USER, conversation_id="thread-1", user_name="logan"),
        model=TestModel(),
        usage=RunUsage(),
        messages=[],
    )


def _payload(image_urls: list[str]) -> dict[str, Any]:
    refs = "、".join(f"@Image{i}" for i in range(1, len(image_urls) + 1))
    return {
        "aspect_ratio": "9:16",
        "shots": [
            {
                "index": 1,
                "prompt": {
                    "global_settings": f"产品参考 {refs}。",
                    "timeline": [
                        {"timestamps": [0, 15], "prompt": "拿起。"},
                        {"timestamps": [15, 30], "prompt": "特写。"},
                    ],
                },
                "seconds": 30,
                "image_urls": image_urls,
            }
        ],
    }


async def _invoke(
    cap: VideoShots[object], args: str | dict[str, Any]
) -> tuple[list[ToolReturnPart], list[ToolReturnPart]]:
    def script(messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        return ModelResponse(
            parts=[ToolCallPart("write_video_shots", args, tool_call_id="c1")]
            if len(messages) == 1
            else [TextPart("好")]
        )

    res = await Agent(FunctionModel(script), capabilities=with_requirements(cap, cap.space)).run(
        "提交", deps=AgentRunDeps(user_id=USER, conversation_id="thread-1", user_name="logan")
    )
    parts = [p for m in res.all_messages() for p in m.parts if isinstance(p, ToolReturnPart)]
    return [p for p in parts if p.outcome == "retried"], [
        p for p in parts if p.outcome != "retried"
    ]


async def _deliver(
    tools: VideoShotsToolset[object], shots: list[VideoShotRequest], *, aspect: str = "9:16"
) -> str:
    out = await tools.write_video_shots(_ctx(), aspect, shots)
    assert isinstance(out.return_value, str)
    return out.return_value


def _second_group_with_a_broken_frame() -> list[VideoShotRequest]:
    second = one_shot(image_urls=[FRAME_URL, BROKEN])
    second.index = 2
    return [one_shot(), second]


@pytest.mark.parametrize(
    "mode",
    (
        pytest.param(None, id="native"),
        pytest.param("shots", id="shots-as-string"),
        pytest.param("prompt", id="prompt-as-string"),
    ),
)
async def test_shots_card_shows_exactly_what_the_delivery_writes(mode: str | None) -> None:
    plugin, cap, _, files = _setup()
    shot = one_shot().model_dump()
    shots: object = [shot]
    if mode == "prompt":
        shot["prompt"] = json.dumps(shot["prompt"], ensure_ascii=False)
    elif mode == "shots":
        shots = json.dumps([shot], ensure_ascii=False)
    args = {"aspect_ratio": "9:16", "shots": shots}

    with capture_logs() as card_logs:
        drawn = plugin.display_table()["write_video_shots"](args)
    assert card_logs == []
    with capture_logs() as run_logs:
        refused, _ = await _invoke(cap, args)

    stored = await files.read(NS, SHOTS_PATH)
    assert (
        refused == []
        and stored is not None
        and drawn == FileIoDisplay(operation="write", path=SHOTS_PATH, content=stored.content)
    )
    if mode is not None:
        assert [
            log["field"] for log in run_logs if log["event"] == "工具参数以字符串传入，已解析"
        ] == [mode]


async def test_shots_card_from_json_text_args_matches_the_written_file() -> None:
    plugin, cap, _, files = _setup()
    raw_args = json.dumps(_payload([FRAME_URL]), ensure_ascii=False)

    assert (await _invoke(cap, raw_args))[0] == []
    stored = await files.read(NS, SHOTS_PATH)
    assert stored is not None and ToolDisplayRegistry.merged(plugin.display_table()).tool_display(
        "write_video_shots", raw_args
    ) == FileIoDisplay(operation="write", path=SHOTS_PATH, content=stored.content)


@pytest.mark.parametrize(
    "bad",
    (
        pytest.param(
            {"aspect_ratio": "9:16", "shots": [one_shot(index=2).model_dump()]},
            id="not-consecutive",
        ),
        pytest.param({"aspect_ratio": "竖版", "shots": [one_shot().model_dump()]}, id="bad-aspect"),
        pytest.param({"aspect_ratio": "9:16", "shots": "index: 1"}, id="shots-not-json"),
        pytest.param({"shots": [one_shot().model_dump()]}, id="missing-aspect"),
        pytest.param("不是对象", id="not-an-object"),
    ),
)
def test_shots_card_without_content_when_the_delivery_would_be_refused(bad: object) -> None:
    plugin, _, _, _ = _setup()

    assert plugin.display_table()["write_video_shots"](bad) == FileIoDisplay(
        operation="write", path=SHOTS_PATH
    )


async def test_delivered_table_lands_in_the_workspace() -> None:
    _, _, tools, files = _setup()
    valid_shots = [
        one_shot(),
        one_shot(index=2, seconds=12, image_urls=[FRAME_URL, OTHER_FRAME_URL]),
    ]

    res = await _deliver(tools, valid_shots)

    stored = await files.read(NS, SHOTS_PATH)
    assert SHOTS_PATH in res and "20 秒" in res and stored is not None
    validate_shots_document(stored.content)
    expected = [s.model_dump(mode="json") for s in valid_shots]
    for row in expected:
        row["prompt"]["timeline"][0]["image_indexes"] = [1]
    assert json.loads(stored.content) == {"aspect_ratio": "9:16", "shots": expected}


async def test_delivery_accepts_an_assembled_prompt_of_exactly_the_limit() -> None:
    _, _, tools, _ = _setup()
    base = one_shot()
    pad = "门" * (MAX_PROMPT_CHARS - len(format_shot_prompt(base.prompt)))

    await _deliver(
        tools,
        [
            one_shot(
                prompt={
                    "global_settings": base.prompt.global_settings + pad,
                    "timeline": [t.model_dump() for t in base.prompt.timeline],
                }
            )
        ],
    )


@pytest.mark.parametrize(
    "count",
    (
        pytest.param(0, id="none"),
        pytest.param(1, id="one"),
        pytest.param(MAX_REFERENCE_IMAGES, id="the-cap"),
    ),
)
async def test_delivery_accepts_reference_count_boundaries(count: int) -> None:
    _, cap, _, files = _setup()
    urls = [f"https://cdn.test/u-{i}.jpg" for i in range(count)]

    assert (await _invoke(cap, _payload(urls)))[0] == []
    doc = await files.read(NS, SHOTS_PATH)
    assert doc is not None and json.loads(doc.content)["shots"][0]["image_urls"] == urls


async def test_a_reachable_frame_never_seen_in_the_conversation_is_delivered(
    media: ScriptedMedia,
) -> None:
    _, cap, _, _ = _setup()
    from_mcp = "https://mcp.example.com/files/abc123?signature=x"
    media.set(from_mcp, (200, "image/webp"))

    assert (await _invoke(cap, _payload([from_mcp])))[0] == [] and from_mcp in media.asked


@pytest.mark.parametrize(
    ("shots", "aspect", "match"),
    (
        pytest.param([], "9:16", "一条都没有", id="empty"),
        pytest.param([one_shot(index=2)], "9:16", "连续编号", id="not-consecutive"),
        pytest.param(
            [
                one_shot(
                    prompt={
                        "global_settings": "设定。",
                        "timeline": [{"timestamps": [0, 8], "prompt": "   "}],
                    }
                )
            ],
            "9:16",
            "prompt 为空",
            id="blank-prompt",
        ),
        pytest.param([one_shot(seconds=3)], "9:16", "4-30", id="too-short"),
        pytest.param([one_shot(seconds=31)], "9:16", "4-30", id="too-long"),
        pytest.param([one_shot(image_urls=[])], "9:16", "@Image1", id="no-images"),
        pytest.param(
            [
                one_shot(
                    prompt={
                        "global_settings": "设定。",
                        "timeline": [{"timestamps": [0, 8], "prompt": "门厅 @Image2。"}],
                    }
                )
            ],
            "9:16",
            "@Image2",
            id="image-number-out-of-range",
        ),
        pytest.param([one_shot()], "竖版", "画幅", id="bad-aspect"),
        pytest.param(
            [
                one_shot(),
                one_shot(
                    index=2,
                    prompt={
                        "global_settings": "人物与门厅保持一致。" * 300,
                        "timeline": [
                            {"timestamps": [0, 4], "prompt": "她走进门厅 @Image1。" * 100},
                            {"timestamps": [4, 8], "prompt": "她停下脚步。" * 100},
                        ],
                    },
                ),
            ],
            "9:16",
            f"超过 {MAX_PROMPT_CHARS} 字",
            id="assembled-prompt-over-the-limit",
        ),
    ),
)
async def test_delivery_rejects_the_whole_table(
    shots: list[VideoShotRequest], aspect: str, match: str
) -> None:
    _, _, tools, files = _setup()

    with pytest.raises(ModelRetry, match=match):
        await _deliver(tools, shots, aspect=aspect)
    assert await files.read(NS, SHOTS_PATH) is None


async def test_delivery_rejects_the_same_frame_listed_twice_in_a_group() -> None:
    _, _, tools, files = _setup()

    with pytest.raises(ModelRetry, match="第 2 组的第 3 张图和第 1 张重复") as dup_err:
        await _deliver(
            tools,
            [one_shot(), one_shot(index=2, image_urls=[FRAME_URL, OTHER_FRAME_URL, FRAME_URL])],
        )
    assert FRAME_URL not in str(dup_err.value)
    assert await files.read(NS, SHOTS_PATH) is None


def test_saving_a_document_that_lists_a_frame_twice_is_refused() -> None:
    doc = json.loads(shots_document())
    doc["shots"][0]["image_urls"] = [FRAME_URL, FRAME_URL]

    with pytest.raises(ShotDocumentError, match="第 1 组的第 2 张图和第 1 张重复"):
        validate_shots_document(json.dumps(doc, ensure_ascii=False))


@pytest.mark.parametrize(
    ("shots_arg", "match"),
    (
        pytest.param(
            lambda: [one_shot(image_urls=["frames/s1-1.jpg"])], "第 1 组第 1 张", id="not-http"
        ),
        pytest.param(_second_group_with_a_broken_frame, "第 2 组第 2 张", id="does-not-open"),
    ),
)
async def test_delivery_names_the_frame_that_cannot_be_used_without_echoing_it(
    media: ScriptedMedia, shots_arg: Callable[[], list[VideoShotRequest]], match: str
) -> None:
    _, _, tools, files = _setup()
    validator = tools.tools["write_video_shots"].args_validator
    assert validator is not None
    media.set(BROKEN, (404, None))

    out = validator(_ctx(), aspect_ratio="9:16", shots=shots_arg())

    assert inspect.isawaitable(out)
    with pytest.raises(ModelRetry, match=match) as err:
        await out
    assert "编的" not in str(err.value)
    assert await files.read(NS, SHOTS_PATH) is None


@pytest.mark.parametrize(
    "ans",
    (
        pytest.param((404, None), id="404"),
        pytest.param((503, None), id="5xx"),
        pytest.param(httpx.ConnectTimeout("慢"), id="超时"),
        pytest.param((200, "video/mp4"), id="不是图片"),
    ),
)
async def test_delivery_rejects_a_wrong_frame_address_without_writing(
    media: ScriptedMedia, ans: Answer
) -> None:
    _, cap, _, files = _setup()
    url = "https://cdn.test/not-there.jpg"
    media.set(url, ans)

    refused, _ = await _invoke(cap, _payload([url]))

    assert (
        len(refused) == 1
        and "第 1 组第 1 张" in refused[0].model_response_str()
        and url not in refused[0].model_response_str()
    )
    assert await files.read(NS, SHOTS_PATH) is None


async def test_delivery_rejects_more_references_than_the_cap() -> None:
    _, cap, _, files = _setup()

    assert (
        len(
            (
                await _invoke(
                    cap,
                    _payload(
                        [f"https://cdn.test/u-{i}.jpg" for i in range(MAX_REFERENCE_IMAGES + 1)]
                    ),
                )
            )[0]
        )
        == 1
    )
    assert await files.read(NS, SHOTS_PATH) is None


async def test_invalid_later_group_preserves_the_complete_existing_file() -> None:
    _, _, tools, files = _setup()
    original = shots_document()
    written = await files.write(NS, SHOTS_PATH, original)

    with pytest.raises(ModelRetry, match=r"镜头组 2.*@Image1"):
        await _deliver(tools, [one_shot(seconds=12), one_shot(index=2, image_urls=[])])

    stored = await files.read(NS, SHOTS_PATH)
    assert stored is not None and stored.content == original and stored.version == written.version


@pytest.mark.parametrize(
    "bad_shots",
    (
        pytest.param(
            [{**one_shot().model_dump(), "prompt": "0-8s 她走进门厅 @Image1。"}],
            id="string-prompt",
        ),
        pytest.param(
            [
                {
                    **one_shot().model_dump(),
                    "prompt": {
                        "global_settings": "设定。",
                        "timeline": [
                            {"timestamps": [0, 5], "prompt": "一 @Image1。"},
                            {"timestamps": [4, 8], "prompt": "二 @Image1。"},
                        ],
                    },
                }
            ],
            id="overlapping-timeline",
        ),
        pytest.param("index: 1, seconds: 8", id="not-json"),
    ),
)
async def test_invalid_shot_input_keeps_the_existing_file_on_the_agent_path(
    bad_shots: object,
) -> None:
    _, cap, _, files = _setup()
    original = shots_document()
    written = await files.write(NS, SHOTS_PATH, original)

    assert len((await _invoke(cap, {"aspect_ratio": "9:16", "shots": bad_shots}))[0]) == 1

    stored = await files.read(NS, SHOTS_PATH)
    assert stored is not None and stored.content == original and stored.version == written.version


async def test_quota_failure_preserves_existing_file() -> None:
    _, capped_cap, _, capped_files = _setup(FakeFileStore(max_file_bytes=4096))
    args = _payload([FRAME_URL])
    assert (await _invoke(capped_cap, args))[0] == []
    before = await capped_files.read(NS, SHOTS_PATH)
    args["shots"][0]["prompt"]["global_settings"] += "产品特征。" * 500

    refused, returned = await _invoke(capped_cap, args)

    assert (
        len(refused) == 1
        and "把内容拆成几个文件" in refused[0].model_response_str()
        and returned == []
        and await capped_files.read(NS, SHOTS_PATH) == before
    )
