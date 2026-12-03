from __future__ import annotations

import contextlib
import json
import uuid
from typing import Any

import httpx
import pytest
from structlog.testing import capture_logs

from iclip.platform.media.errors import MediaError
from iclip.platform.object_store.store import ObjectStoreUnavailable
from iclip.platform.runtime_api.client import RuntimeClient
from iclip.platform.video_breakdown.model import QwenBreakdownModel
from iclip.platform.video_breakdown.ports import (
    BreakdownError,
    BreakdownModelUnavailable,
    SplitVideo,
)
from iclip.platform.video_breakdown.prompt import SYSTEM_PROMPT, USER_MESSAGE
from iclip.platform.video_breakdown.service import BreakdownRunner

RUNTIME, APP_KEY = "http://runtime.test", "app-key-test-0123456789-0123456789"
VIDEO, CDN = "https://elsewhere.test/ref.mp4", "https://cdn.test"
DELTA = "response.output_text.delta"
DONE = {"type": "response.completed", "response": {"status": "completed"}}


def _sse(*events: tuple[str, dict[str, Any]], tail: str = "") -> httpx.Response:
    # 不转义非 ASCII：U+2028 这类字符会原样出现在上游的 JSON 里。
    body = "".join(
        f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n" for name, data in events
    )
    return httpx.Response(200, text=body + tail, headers={"Content-Type": "text/event-stream"})


def _typed(*events: dict[str, Any]) -> httpx.Response:
    return _sse(*((event["type"], event) for event in events))


def _stream() -> httpx.Response:
    return _sse(
        ("response.created", {"type": "response.created", "response": {"status": "in_progress"}}),
        (
            "response.reasoning_summary_text.delta",
            {"type": "response.reasoning_summary_text.delta", "delta": "先想一想 再写"},
        ),
        (DELTA, {"type": DELTA, "delta": "\n  # 出场元素\n……"}),
        # 没有 type 的事件按 event: 行认。
        (DELTA, {"delta": "\n# 时间线\n……"}),
        (DELTA, {"type": DELTA, "delta": "\n# 拍摄与剪辑\n……\n# 整片分析\n……\n\n"}),
        ("response.completed", DONE),
        tail="data: [DONE]\n\n",
    )


DOCUMENT = "# 出场元素\n……\n# 时间线\n……\n# 拍摄与剪辑\n……\n# 整片分析\n……"


class FakeSplitter:
    def __init__(self, *, audio: bytes | None = b"mp3", error: MediaError | None = None) -> None:
        self.audio, self.error = audio, error

    async def split(self, video_url: str) -> SplitVideo:
        if self.error is not None:
            raise self.error
        return SplitVideo(video=b"silent-mp4", audio=self.audio)


class FakeObjects:
    def __init__(self, *, put_fails: bool = False, delete_fails: bool = False) -> None:
        self.put_fails, self.delete_fails = put_fails, delete_fails
        self.put: list[tuple[str, str]] = []
        self.deleted: list[str] = []

    async def put_public_object(self, *, object_key: str, content: bytes, content_type: str) -> str:
        self.put.append((object_key, content_type))
        if self.put_fails:
            raise ObjectStoreUnavailable("OSS 上传失败")
        return f"{CDN}/{object_key}"

    async def delete_object(self, object_key: str) -> None:
        self.deleted.append(object_key)
        if self.delete_fails:
            raise ObjectStoreUnavailable("OSS 删除失败")


class Upstream:
    def __init__(self, answer: httpx.Response | Exception | None = None) -> None:
        self.calls: list[httpx.Request] = []
        self.answer = answer if answer is not None else _stream()

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def _runner(
    upstream: Upstream, *, splitter: FakeSplitter | None = None, objects: FakeObjects | None = None
) -> BreakdownRunner:
    rt = RuntimeClient(RUNTIME, APP_KEY, transport=httpx.MockTransport(upstream))
    return BreakdownRunner(
        model=QwenBreakdownModel(rt),
        splitter=splitter or FakeSplitter(),
        objects=objects or FakeObjects(),
    )


def _payload(call: httpx.Request) -> dict[str, Any]:
    return json.loads(call.content)["payload"]


class Run:
    def __init__(self, document: str, call: httpx.Request, objects: FakeObjects) -> None:
        self.document, self.call, self.objects = document, call, objects


@pytest.fixture
async def run() -> Run:
    up, objects = Upstream(), FakeObjects()
    document = await _runner(up, objects=objects).run(VIDEO, model_group="mkt")
    (call,) = up.calls
    return Run(document, call, objects)


def test_the_document_is_the_answer_text_in_order_without_the_thinking(run: Run) -> None:
    assert run.document == DOCUMENT


def test_the_call_goes_through_the_runtimes_model_call_with_a_longer_wait(run: Run) -> None:
    assert (str(run.call.url), run.call.headers["Authorization"]) == (
        f"{RUNTIME}/v1/model-calls/responses",
        f"Bearer {APP_KEY}",
    )
    assert run.call.extensions["timeout"]["read"] > 900
    body = json.loads(run.call.content)
    assert (body["declaration"], body["model"], body["model_group"]) == (
        "bailian",
        "qwen3.8-omni-flash",
        "mkt",
    )


def test_the_payload_is_the_fixed_omni_request(run: Run) -> None:
    (silent, _), (audio, _) = run.objects.put
    assert _payload(run.call) == {
        "model": "qwen3.8-omni-flash",
        "stream": True,
        "temperature": 0.6,
        "top_p": 0.95,
        "top_k": 20,
        "reasoning": {"effort": "xhigh"},
        "max_output_tokens": 32768,
        "input": [
            {"role": "system", "content": [{"type": "input_text", "text": SYSTEM_PROMPT}]},
            {
                "role": "user",
                "content": [
                    {
                        "type": "input_video",
                        "video_url": f"{CDN}/{silent}",
                        "fps": 10.0,
                        "max_pixels": 655360,
                    },
                    {"type": "input_audio", "audio_url": f"{CDN}/{audio}", "format": "mp3"},
                    {"type": "input_text", "text": USER_MESSAGE},
                ],
            },
        ],
    }


def test_the_two_temporary_objects_share_one_run_folder(run: Run) -> None:
    (silent, silent_type), (audio, audio_type) = run.objects.put
    folder = silent.removesuffix("/silent.mp4")
    run_id = folder.removeprefix("iclip/agent/breakdown-tmp/")
    assert uuid.UUID(run_id) and audio == f"{folder}/audio.mp3"
    assert (silent_type, audio_type) == ("video/mp4", "audio/mpeg")


async def test_a_video_without_audio_sends_only_the_silent_video() -> None:
    up, objects = Upstream(), FakeObjects()
    await _runner(up, splitter=FakeSplitter(audio=None), objects=objects).run(
        VIDEO, model_group=None
    )
    content = _payload(up.calls[0])["input"][1]["content"]
    assert [part["type"] for part in content] == ["input_video", "input_text"]
    assert [key.rsplit("/", 1)[-1] for key, _ in objects.put] == ["silent.mp4"]


@pytest.mark.parametrize(
    "answer",
    [
        pytest.param(_stream(), id="after-success"),
        pytest.param(httpx.Response(500), id="after-failure"),
    ],
)
async def test_the_temporary_objects_are_deleted_once_the_model_answers(
    answer: httpx.Response,
) -> None:
    objects = FakeObjects()
    with contextlib.suppress(BreakdownError):
        await _runner(Upstream(answer), objects=objects).run(VIDEO, model_group=None)
    assert len(objects.put) == 2
    assert sorted(objects.deleted) == sorted(key for key, _ in objects.put)


async def test_a_failed_delete_is_logged_and_the_document_still_comes_back() -> None:
    objects = FakeObjects(delete_fails=True)
    with capture_logs() as logs:
        document = await _runner(Upstream(), objects=objects).run(VIDEO, model_group=None)
    assert document == DOCUMENT
    warned = [log["object_key"] for log in logs if log["log_level"] == "warning"]
    assert sorted(warned) == sorted(key for key, _ in objects.put)


async def test_a_failed_upload_is_retryable_skips_the_model_and_is_still_cleaned_up() -> None:
    up, objects = Upstream(), FakeObjects(put_fails=True)
    with pytest.raises(BreakdownError) as raised:
        await _runner(up, objects=objects).run(VIDEO, model_group=None)
    assert raised.value.retryable and not up.calls
    assert objects.deleted == [key for key, _ in objects.put]


@pytest.mark.parametrize(
    ("answer", "retryable", "unavailable"),
    [
        pytest.param(httpx.Response(500, text="boom"), True, False, id="server-error"),
        pytest.param(httpx.Response(429, text="slow"), True, False, id="rate-limited"),
        pytest.param(httpx.Response(400, text="too large"), False, False, id="rejected-request"),
        pytest.param(_typed({"type": DELTA, "delta": "半截"}), True, False, id="no-completed"),
        pytest.param(
            _typed(
                {"type": DELTA, "delta": "半截"},
                {
                    "type": "response.incomplete",
                    "response": {"incomplete_details": {"reason": "max_output_tokens"}},
                },
            ),
            True,
            False,
            id="incomplete",
        ),
        pytest.param(
            _typed({"type": "response.failed", "response": {"error": {"code": "server_error"}}}),
            True,
            False,
            id="failed",
        ),
        pytest.param(
            _typed({"type": "error", "code": "throttled", "message": "busy"}),
            True,
            False,
            id="error-event",
        ),
        pytest.param(_typed({"type": DELTA, "delta": " \n "}, DONE), True, False, id="blank-text"),
        pytest.param(
            httpx.Response(200, text=f"data: {{oops\n\ndata: {json.dumps(DONE)}\n\n"),
            True,
            False,
            id="data-not-json",
        ),
        pytest.param(
            httpx.Response(502, json={"detail": "连不上", "code": "upstream_unreachable"}),
            True,
            False,
            id="runtime-cannot-reach-bailian",
        ),
        pytest.param(httpx.ConnectError("refused"), True, False, id="runtime-unreachable"),
        pytest.param(httpx.ReadTimeout("timed out"), False, False, id="timeout"),
        pytest.param(
            httpx.Response(504, json={"detail": "超时", "code": "upstream_timeout"}),
            False,
            False,
            id="runtime-timed-out-on-bailian",
        ),
        pytest.param(
            httpx.Response(409, json={"detail": "无模型", "code": "model_unavailable"}),
            False,
            True,
            id="model-not-enabled",
        ),
    ],
)
async def test_a_failed_breakdown_says_whether_another_try_is_worth_it(
    answer: httpx.Response | Exception, retryable: bool, unavailable: bool
) -> None:
    with pytest.raises(BreakdownError) as raised:
        await _runner(Upstream(answer)).run(VIDEO, model_group=None)
    assert (raised.value.retryable, isinstance(raised.value, BreakdownModelUnavailable)) == (
        retryable,
        unavailable,
    )


async def test_a_video_that_cannot_be_read_fails_before_anything_is_uploaded() -> None:
    up, objects = Upstream(), FakeObjects()
    with pytest.raises(MediaError):
        await _runner(
            up, splitter=FakeSplitter(error=MediaError("ffmpeg 失败")), objects=objects
        ).run(VIDEO, model_group=None)
    assert (up.calls, objects.put) == ([], [])
