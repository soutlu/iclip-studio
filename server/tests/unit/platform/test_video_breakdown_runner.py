from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from iclip.platform.media.errors import MediaError
from iclip.platform.runtime_api.client import RuntimeClient
from iclip.platform.video_breakdown.model import BREAKDOWN_MODEL, ArkBreakdownModel
from iclip.platform.video_breakdown.ports import (
    BreakdownError,
    BreakdownModelUnavailable,
    SampledVideo,
)
from iclip.platform.video_breakdown.prompt import SYSTEM_PROMPT, USER_MESSAGE
from iclip.platform.video_breakdown.service import BreakdownRunner

RUNTIME, APP_KEY = "http://runtime.test", "app-key-test-0123456789-0123456789"
VIDEO, DOCUMENT = "https://cdn.test/ref.mp4", "# 出场元素\n……\n# 时间线\n……\n# 整片分析\n……"


def _body(status: str = "completed", text: str = DOCUMENT) -> dict[str, Any]:
    return {
        "status": status,
        "output": [
            {"type": "reasoning", "content": []},
            {"type": "message", "content": [{"type": "output_text", "text": text}]},
        ],
    }


class FakeSampler:
    def __init__(
        self, *, seconds: float, audio: bytes | None = b"mp3", error: MediaError | None = None
    ) -> None:
        self.seconds, self.audio, self.error, self.sampled = seconds, audio, error, list[str]()

    async def sample_up_to(self, video_url: str, *, max_seconds: float) -> SampledVideo | None:
        if self.error is not None:
            raise self.error
        if self.seconds > max_seconds:
            return None
        self.sampled.append(video_url)
        return SampledVideo(frames=(b"frame-0", b"frame-1"), audio=self.audio)


class Upstream:
    def __init__(self, answer: httpx.Response | Exception | None = None) -> None:
        self.calls: list[httpx.Request] = []
        self.answer: httpx.Response | Exception = answer or httpx.Response(200, json=_body())

    @property
    def requests(self) -> list[dict[str, Any]]:
        return [json.loads(call.content)["payload"] for call in self.calls]

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def _runner(sampler: FakeSampler, upstream: Upstream) -> BreakdownRunner:
    rt = RuntimeClient(RUNTIME, APP_KEY, transport=httpx.MockTransport(upstream))
    return BreakdownRunner(model=ArkBreakdownModel(rt, model=BREAKDOWN_MODEL), sampler=sampler)


async def test_short_video_layout_audio_handling_long_video_fallback_and_errors() -> None:
    up = Upstream()
    assert await _runner(FakeSampler(seconds=12.9), up).run(VIDEO, model_group="mkt") == DOCUMENT
    (call,) = up.calls
    assert (str(call.url), call.headers["Authorization"]) == (
        f"{RUNTIME}/v1/model-calls/responses",
        f"Bearer {APP_KEY}",
    )
    assert call.extensions["timeout"]["read"] > 900
    body = json.loads(call.content)
    assert (body["declaration"], body["model"], body["model_group"]) == (
        "volcengine",
        "doubao-seed-2-1-lite-260915",
        "mkt",
    )
    payload = body["payload"]
    assert (payload["model"], payload["reasoning"], payload["max_output_tokens"]) == (
        "doubao-seed-2-1-lite-260915",
        {"effort": "high"},
        65_536,
    )
    assert payload["input"][0]["content"] == [{"type": "input_text", "text": SYSTEM_PROMPT}]
    content = payload["input"][1]["content"]
    assert [p["type"] for p in content] == [
        "input_text",
        "input_image",
        "input_text",
        "input_image",
        "input_audio",
        "input_text",
    ]
    assert [content[0]["text"], content[2]["text"], content[5]["text"]] == [
        "0.0 second",
        "0.1 second",
        USER_MESSAGE,
    ]
    assert content[1]["image_url"].startswith("data:image/jpeg;base64,") and content[1][
        "image_pixel_limit"
    ] == {"max_pixels": 677_376, "min_pixels": 1_764}
    assert content[4]["audio_url"].startswith("data:audio/mpeg;base64,")

    silent = Upstream()
    await _runner(FakeSampler(seconds=60.0, audio=None), silent).run(VIDEO, model_group=None)
    assert "input_audio" not in [p["type"] for p in silent.requests[0]["input"][1]["content"]]

    long_up, long_sampler = Upstream(), FakeSampler(seconds=60.1)
    await _runner(long_sampler, long_up).run(VIDEO, model_group=None)
    assert long_sampler.sampled == [] and long_up.requests[0]["input"][1]["content"] == [
        {"type": "input_video", "video_url": VIDEO, "fps": 5},
        {"type": "input_text", "text": USER_MESSAGE},
    ]

    cases: tuple[tuple[httpx.Response | Exception, bool, bool], ...] = (
        (httpx.Response(200, json=_body(status="incomplete")), True, False),
        (httpx.Response(200, json=_body(text="   ")), True, False),
        (httpx.Response(500, text="boom"), True, False),
        (httpx.Response(429, text="slow"), True, False),
        (httpx.Response(200, text="not json"), True, False),
        (
            httpx.Response(502, json={"detail": "连不上", "code": "upstream_unreachable"}),
            True,
            False,
        ),
        (httpx.ConnectError("refused"), True, False),
        (httpx.Response(400, text="too large"), False, False),
        (httpx.ReadTimeout("timed out"), False, False),
        (httpx.Response(504, json={"detail": "超时", "code": "upstream_timeout"}), False, False),
        (httpx.Response(409, json={"detail": "无模型", "code": "model_unavailable"}), False, True),
    )
    for answer, retryable, unavailable in cases:
        with pytest.raises(BreakdownError) as raised:
            await _runner(FakeSampler(seconds=5), Upstream(answer)).run(VIDEO, model_group=None)
        assert (raised.value.retryable, isinstance(raised.value, BreakdownModelUnavailable)) == (
            retryable,
            unavailable,
        )

    skipped = Upstream()
    with pytest.raises(MediaError):
        await _runner(FakeSampler(seconds=5, error=MediaError("ffprobe 失败")), skipped).run(
            VIDEO, model_group=None
        )
    assert not skipped.requests
