from __future__ import annotations

import base64
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import httpx
import pytest

from iclip.domains.generation.models import GenerationOutput
from iclip.domains.generation.provider import ProviderError
from iclip.domains.generation.qwen import QwenEndpoint
from iclip.domains.generation.schemas import SubtitleSentence
from iclip.domains.generation.subtitles import (
    PROVIDER_NAME,
    SUBTITLE_MODEL,
    QwenSubtitleProvider,
)
from iclip.platform.media.process import ffmpeg_available
from tests.helpers.fetch_url import as_is
from tests.helpers.generation import make_job, make_subtitle
from tests.helpers.media import synthesize_video
from tests.helpers.model_groups import default_only

pytestmark = [
    pytest.mark.anyio,
    pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe"),
]

VIDEO_URL = "https://cdn.test/iclip/video/take.mp4"
ASR_URL = "https://asr.test/api/v1/services/aigc/multimodal-generation/generation"

RECOGNIZED: dict[str, Any] = {
    "output": {
        "sentence": {"begin_time": 2000, "end_time": 3000, "text": "第二句。", "speaker_id": 1},
        "sentences": [
            {"begin_time": 100, "end_time": 1800, "text": "第一句。", "speaker_id": 0},
            {"begin_time": 2000, "end_time": 3000, "text": "第二句。", "speaker_id": 1},
        ],
        "text": "第一句。第二句。",
    },
    "usage": {"duration": 3},
    "request_id": "req-42",
}
NO_WORDS = {
    "request_id": "req-no-words",
    "code": "CLIENT_ERROR",
    "message": "ASR_RESPONSE_HAVE_NO_WORDS",
}


class FakeServices:
    def __init__(self, video: bytes | None, response: httpx.Response | Exception) -> None:
        self.video = video
        self.response = response
        self.recognitions: list[httpx.Request] = []

    def transport(self) -> httpx.MockTransport:
        def handler(request: httpx.Request) -> httpx.Response:
            if str(request.url) == VIDEO_URL:
                return (
                    httpx.Response(404)
                    if self.video is None
                    else httpx.Response(200, content=self.video)
                )
            if str(request.url) == ASR_URL:
                self.recognitions.append(request)
                if isinstance(self.response, Exception):
                    raise self.response
                return self.response
            return httpx.Response(404)

        return httpx.MockTransport(handler)


@pytest.fixture(scope="module")
def sample_clips() -> dict[str, bytes]:
    with TemporaryDirectory(prefix="subtitle-fixture-") as tmp:
        root = Path(tmp)
        return {
            "audio": synthesize_video(root / "audio.mp4", size="160x120", seconds=2, audio=True),
            "silent": synthesize_video(root / "silent.mp4", size="160x120", seconds=2, audio=False),
        }


def _provider(services: FakeServices) -> QwenSubtitleProvider:
    return QwenSubtitleProvider(
        QwenEndpoint(url=ASR_URL, timeout_seconds=30),
        fetch_url=as_is,
        model_groups=default_only(subtitle_api_key="sk-test"),
        transport=services.transport(),
    )


def _subtitle_job() -> Any:
    return make_subtitle(make_job(output=GenerationOutput(url=VIDEO_URL), status="completed"))


async def test_subtitles_extract_mp3_map_sentences_and_handle_empty_or_silent_outcomes(
    sample_clips: dict[str, bytes],
) -> None:
    services = FakeServices(sample_clips["audio"], httpx.Response(200, json=RECOGNIZED))
    provider = _provider(services)
    submission = await provider.submit(_subtitle_job())
    assert provider.name == PROVIDER_NAME
    assert submission.sentences == (
        SubtitleSentence(start_ms=100, end_ms=1800, text="第一句。", speaker=0),
        SubtitleSentence(start_ms=2000, end_ms=3000, text="第二句。", speaker=1),
    )
    assert (submission.provider_task_id, submission.output_url) == ("req-42", None)
    (sent,) = services.recognitions
    assert sent.headers["Authorization"] == "Bearer sk-test"
    assert sent.headers["X-DashScope-SSE"] == "disable"
    body = json.loads(sent.content)
    assert body["model"] == SUBTITLE_MODEL
    assert body["parameters"] == {
        "format": "mp3",
        "sample_rate": "16000",
        "speaker_diarization_enabled": True,
    }
    (message,) = body["input"]["messages"]
    (part,) = message["content"]
    assert (message["role"], part["type"]) == ("user", "input_audio")
    prefix, _, encoded = part["input_audio"]["data"].partition(",")
    assert prefix == "data:audio/mp3;base64"
    assert base64.b64decode(encoded)[:3] in (b"ID3", b"\xff\xfb", b"\xff\xf3")

    # Silent video skips paid ASR; empty sentences and NO_WORDS both settle to ()
    silent_services = FakeServices(sample_clips["silent"], httpx.Response(200, json=RECOGNIZED))
    silent_job = _subtitle_job()
    silent_sub = await _provider(silent_services).submit(silent_job)
    assert (silent_sub.sentences, silent_sub.provider_task_id, silent_sub.provider_status) == (
        (),
        str(silent_job.id),
        "no_audio",
    )
    assert silent_services.recognitions == []

    empty_services = FakeServices(
        sample_clips["audio"],
        httpx.Response(200, json={"output": {"text": "", "sentences": []}, "request_id": "req-0"}),
    )
    assert (await _provider(empty_services).submit(_subtitle_job())).sentences == ()
    assert len(empty_services.recognitions) == 1

    no_words_services = FakeServices(sample_clips["audio"], httpx.Response(400, json=NO_WORDS))
    no_words_sub = await _provider(no_words_services).submit(_subtitle_job())
    assert (
        no_words_sub.sentences,
        no_words_sub.provider_task_id,
        no_words_sub.provider_status,
        no_words_sub.output_url,
    ) == ((), "req-no-words", "ASR_RESPONSE_HAVE_NO_WORDS", None)
    assert len(no_words_services.recognitions) == 1


async def test_subtitles_classify_media_request_id_upstream_and_poll_errors(
    sample_clips: dict[str, bytes],
) -> None:
    # Unreachable & corrupt video fail before calling ASR; poll unsupported
    for bad_video, code in (
        (None, "MEDIA_SOURCE_UNREACHABLE"),
        (b"not a video", "MEDIA_PROCESS_FAILED"),
    ):
        services = FakeServices(bad_video, httpx.Response(200, json=RECOGNIZED))
        with pytest.raises(ProviderError) as raised:
            await _provider(services).submit(_subtitle_job())
        assert raised.value.code == code and services.recognitions == []

    with pytest.raises(ProviderError) as poll_err:
        await _provider(FakeServices(None, httpx.Response(200, json=RECOGNIZED))).poll(
            _subtitle_job()
        )
    assert poll_err.value.code == "PROVIDER_POLL_UNSUPPORTED"

    # Invalid request_id across recognized & no-words shapes
    for status, template in ((200, RECOGNIZED), (400, NO_WORDS)):
        base = {k: v for k, v in template.items() if k != "request_id"}
        for bad_id in (
            {},
            {"request_id": ""},
            {"request_id": " \t\n"},
            {"request_id": None},
            {"request_id": 42},
        ):
            services = FakeServices(
                sample_clips["audio"], httpx.Response(status, json=base | bad_id)
            )
            with pytest.raises(ProviderError, match="request_id") as raised:
                await _provider(services).submit(_subtitle_job())
            assert (raised.value.code, raised.value.retryable, len(services.recognitions)) == (
                "PROVIDER_MALFORMED",
                False,
                1,
            )

    # Upstream HTTP, malformed JSON, and transport error classification
    cases: tuple[tuple[httpx.Response | Exception, str], ...] = (
        (
            httpx.Response(400, json={"code": "InvalidParameter", "message": "坏了"}),
            "PROVIDER_REJECTED",
        ),
        (httpx.Response(400, json=NO_WORDS | {"message": "INVALID_AUDIO"}), "PROVIDER_REJECTED"),
        (
            httpx.Response(400, json=NO_WORDS | {"message": "ASR_RESPONSE_HAVE_NO_WORDS: detail"}),
            "PROVIDER_REJECTED",
        ),
        (
            httpx.Response(400, json=NO_WORDS | {"code": "ASR_RESPONSE_HAVE_NO_WORDS"}),
            "PROVIDER_REJECTED",
        ),
        (
            httpx.Response(
                400, json=NO_WORDS | {"message": {"code": "ASR_RESPONSE_HAVE_NO_WORDS"}}
            ),
            "PROVIDER_REJECTED",
        ),
        (httpx.Response(400, json=[NO_WORDS]), "PROVIDER_REJECTED"),
        (httpx.Response(400, text="ASR_RESPONSE_HAVE_NO_WORDS"), "PROVIDER_REJECTED"),
        (httpx.Response(401, json=NO_WORDS), "PROVIDER_REJECTED"),
        (httpx.Response(403, json=NO_WORDS), "PROVIDER_REJECTED"),
        (httpx.Response(500, json=NO_WORDS), "PROVIDER_SERVER_ERROR"),
        (httpx.Response(503, text="busy"), "PROVIDER_SERVER_ERROR"),
        (httpx.Response(200, json=NO_WORDS), "PROVIDER_MALFORMED"),
        (
            httpx.Response(200, json={"output": {"text": ""}, "request_id": "req-0"}),
            "PROVIDER_MALFORMED",
        ),
        (httpx.Response(200, json=[RECOGNIZED]), "PROVIDER_MALFORMED"),
        (httpx.Response(200, text="not json"), "PROVIDER_MALFORMED"),
        (httpx.ReadTimeout("等不到"), "PROVIDER_RESULT_UNKNOWN"),
        (httpx.ConnectError("连不上"), "PROVIDER_UNREACHABLE"),
    )
    for response, code in cases:
        services = FakeServices(sample_clips["audio"], response)
        with pytest.raises(ProviderError) as raised:
            await _provider(services).submit(_subtitle_job())
        assert raised.value.code == code
        assert raised.value.retryable is (code in {"PROVIDER_UNREACHABLE", "PROVIDER_SERVER_ERROR"})
        assert len(services.recognitions) == 1
