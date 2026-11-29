from __future__ import annotations

import json
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import httpx
import pytest

from iclip.domains.generation.models import GenerationJob
from iclip.domains.generation.music import MUSIC_MODEL, PROVIDER_NAME, QwenMusicProvider
from iclip.domains.generation.provider import ProviderError
from iclip.domains.generation.qwen import QwenEndpoint
from iclip.platform.media.process import ffmpeg_available
from tests.helpers.generation import MUSIC_PROMPT, make_music
from tests.helpers.media import duration_ms_of, synthesize_padded_music
from tests.helpers.model_groups import default_only
from tests.helpers.uploads import FakeBucket

pytestmark = [
    pytest.mark.anyio,
    pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe"),
]

MUSIC_URL = "https://music.test/api/v1/services/audio/tts/SpeechSynthesizer"
SIGNATURE = "sig-only-for-the-model-result"
GENERATED_URL = f"https://result.test/audio/generated.wav?Expires=1789616932&Signature={SIGNATURE}"


def _generated(url: str = GENERATED_URL) -> dict[str, Any]:
    return {
        "request_id": "req-7",
        "output": {
            "finish_reason": "stop",
            "audio": {"url": url, "id": "audio-1", "expires_at": 1789616932, "duration": 5.5},
        },
        "usage": {"duration": 6},
    }


class FakeServices:
    def __init__(self, response: httpx.Response | Exception, audio: bytes | None) -> None:
        self.response = response
        self.audio = audio
        self.generations: list[httpx.Request] = []
        self.downloads: list[httpx.Request] = []

    def transport(self) -> httpx.MockTransport:
        def handler(request: httpx.Request) -> httpx.Response:
            if str(request.url) == MUSIC_URL:
                self.generations.append(request)
                if isinstance(self.response, Exception):
                    raise self.response
                return self.response
            if str(request.url) == GENERATED_URL:
                self.downloads.append(request)
                return (
                    httpx.Response(403)
                    if self.audio is None
                    else httpx.Response(200, content=self.audio)
                )
            return httpx.Response(404)

        return httpx.MockTransport(handler)


@pytest.fixture(scope="module")
def sample_audio() -> dict[str, bytes]:
    with TemporaryDirectory(prefix="music-fixture-") as tmp:
        root = Path(tmp)
        return {
            "padded": synthesize_padded_music(root / "padded.wav", lead=1.0, body=3.0, tail=1.5),
            "silent": synthesize_padded_music(
                root / "silent.wav", lead=1.0, body=1.0, tail=1.0, volume=0
            ),
        }


def _provider(services: FakeServices, bucket: FakeBucket) -> QwenMusicProvider:
    return QwenMusicProvider(
        QwenEndpoint(url=MUSIC_URL, timeout_seconds=30),
        object_store=bucket,
        model_groups=default_only(music_api_key="sk-test"),
        transport=services.transport(),
    )


async def _submit_and_fail(services: FakeServices, bucket: FakeBucket) -> ProviderError:
    with pytest.raises(ProviderError) as raised:
        await _provider(services, bucket).submit(make_music())
    assert bucket.written == {} and SIGNATURE not in str(raised.value)
    return raised.value


async def test_sends_the_prompt_as_is_then_stores_the_normalized_music(
    sample_audio: dict[str, bytes],
) -> None:
    services = FakeServices(httpx.Response(200, json=_generated()), sample_audio["padded"])
    bucket = FakeBucket()
    job: GenerationJob = make_music()
    provider = _provider(services, bucket)

    submission = await provider.submit(job)

    assert provider.name == PROVIDER_NAME
    (sent,) = services.generations
    assert sent.headers["Authorization"] == "Bearer sk-test"
    assert json.loads(sent.content) == {
        "model": MUSIC_MODEL,
        "input": {
            "text_prompt": MUSIC_PROMPT,
            "format": "wav",
            "sample_rate": 48000,
            "channels": 2,
        },
    }
    key = f"iclip/agent/generated-music/{job.id}.m4a"
    assert submission.output_url == bucket.public_url(key)
    assert bucket.objects[key].content_type == "audio/mp4"
    content, _ = bucket.written[key]
    assert submission.duration_ms is not None and abs(submission.duration_ms - 3000) <= 50
    assert abs(await duration_ms_of(content) - submission.duration_ms) <= 50
    assert submission.provider_task_id == "req-7"
    assert SIGNATURE not in (submission.output_url or "")


async def test_music_provider_classifies_upstream_request_id_media_store_and_poll_failures(
    sample_audio: dict[str, bytes],
) -> None:
    # Upstream HTTP/JSON/transport failures (no audio download needed)
    cases: tuple[tuple[httpx.Response | Exception, str], ...] = (
        (
            httpx.Response(
                400, json={"code": "CLIENT_ERROR", "message": "text_prompt exceeds 3000"}
            ),
            "PROVIDER_REJECTED",
        ),
        (httpx.Response(429, json={"code": "Throttling.RateQuota"}), "PROVIDER_REJECTED"),
        (httpx.Response(500, json={"code": "InternalError"}), "PROVIDER_SERVER_ERROR"),
        (httpx.Response(200, text="not json"), "PROVIDER_MALFORMED"),
        (httpx.Response(200, json=["not", "an", "object"]), "PROVIDER_MALFORMED"),
        (httpx.Response(200, json={"request_id": "r", "output": {}}), "PROVIDER_MALFORMED"),
        (httpx.Response(200, json=_generated(url="not-a-url")), "PROVIDER_MALFORMED"),
        (httpx.ReadTimeout("等不到"), "PROVIDER_RESULT_UNKNOWN"),
        (httpx.ConnectError("连不上"), "PROVIDER_UNREACHABLE"),
    )
    for response, code in cases:
        services = FakeServices(response, audio=None)
        failure = await _submit_and_fail(services, FakeBucket())
        assert failure.code == code and len(services.generations) == 1

    # Invalid request_id fails before fetching audio
    base = {k: v for k, v in _generated().items() if k != "request_id"}
    for bad_id in (
        {},
        {"request_id": ""},
        {"request_id": " \t\n"},
        {"request_id": None},
        {"request_id": 42},
    ):
        services = FakeServices(httpx.Response(200, json=base | bad_id), audio=None)
        failure = await _submit_and_fail(services, FakeBucket())
        assert (failure.code, services.downloads, len(services.generations)) == (
            "PROVIDER_MALFORMED",
            [],
            1,
        )
        assert "request_id" in str(failure)

    # Download failure, corrupt audio, all-silence audio, bucket put failure, and poll unsupported
    dl_services = FakeServices(httpx.Response(200, json=_generated()), audio=None)
    dl_err = await _submit_and_fail(dl_services, FakeBucket())
    assert dl_err.code == "OUTPUT_DOWNLOAD_FAILED" and "result.test" not in str(dl_err)
    assert len(dl_services.generations) == 1

    for bad_audio in (b"not audio", sample_audio["silent"]):
        failure = await _submit_and_fail(
            FakeServices(httpx.Response(200, json=_generated()), bad_audio), FakeBucket()
        )
        assert failure.code == "MEDIA_PROCESS_FAILED"

    broken_bucket = FakeBucket()
    broken_bucket.put_fails = True
    store_err = await _submit_and_fail(
        FakeServices(httpx.Response(200, json=_generated()), sample_audio["padded"]), broken_bucket
    )
    assert store_err.code == "OUTPUT_STORE_FAILED"

    with pytest.raises(ProviderError) as poll_err:
        await _provider(
            FakeServices(httpx.Response(200, json=_generated()), None), FakeBucket()
        ).poll(make_music())
    assert poll_err.value.code == "PROVIDER_POLL_UNSUPPORTED"
