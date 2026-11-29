from __future__ import annotations

import base64
import json
from typing import Any

import httpx
import pytest

from iclip.common.final_cut import TargetLocale
from iclip.domains.generation.provider import ProviderError
from iclip.domains.generation.qwen import QwenEndpoint
from iclip.domains.generation.speech import SPEECH_MODEL, QwenSpeechSynthesizer

SPEECH_URL = "https://tts.test/api/v1/services/audio/tts/SpeechSynthesizer"
SIGNATURE = "sig-only-for-the-model-result"
GENERATED_URL = f"https://result.test/audio/speech.wav?Expires=1789616932&Signature={SIGNATURE}"
REFERENCE, SPOKEN = b"RIFF-reference-voice", b"RIFF-synthesized-line"


def _generated(url: str = GENERATED_URL) -> dict[str, Any]:
    return {
        "request_id": "req-9",
        "output": {
            "finish_reason": "stop",
            "audio": {"url": url, "id": "audio-9", "expires_at": 1789616932},
        },
        "usage": {"duration": 1},
    }


def _synth(
    response: httpx.Response | Exception, audio: bytes | None = SPOKEN
) -> tuple[QwenSpeechSynthesizer, list[httpx.Request], list[httpx.Request]]:
    syntheses: list[httpx.Request] = []
    downloads: list[httpx.Request] = []

    def handler(req: httpx.Request) -> httpx.Response:
        if str(req.url) == SPEECH_URL:
            syntheses.append(req)
            if isinstance(response, Exception):
                raise response
            return response
        if str(req.url) == GENERATED_URL:
            downloads.append(req)
            return httpx.Response(403) if audio is None else httpx.Response(200, content=audio)
        return httpx.Response(404)

    return (
        QwenSpeechSynthesizer(
            QwenEndpoint(url=SPEECH_URL, timeout_seconds=30), transport=httpx.MockTransport(handler)
        ),
        syntheses,
        downloads,
    )


@pytest.mark.parametrize(
    ("locale", "lang"),
    [
        pytest.param("zh", "中文", id="zh"),
        pytest.param("en", "英语", id="en"),
        pytest.param("de", "德语", id="de"),
        pytest.param("es", "西班牙语", id="es"),
        pytest.param("fr", "法语", id="fr"),
    ],
)
async def test_speaks_the_line_in_the_reference_voice_and_returns_the_downloaded_audio(
    locale: TargetLocale, lang: str
) -> None:
    voice = f"data:audio/wav;base64,{base64.b64encode(REFERENCE).decode('ascii')}"
    synth, syntheses, downloads = _synth(httpx.Response(200, json=_generated()))

    assert (
        await synth.synthesize("Bonjour", reference=REFERENCE, locale=locale, api_key="sk-test")
        == SPOKEN
    )
    assert syntheses[0].headers["Authorization"] == "Bearer sk-test"
    assert json.loads(syntheses[0].content) == {
        "model": SPEECH_MODEL,
        "input": {
            "text_prompt": f"@voice1 用{lang}说：“Bonjour”",
            "references": [{"audio_data": voice}],
            "format": "wav",
            "sample_rate": 48000,
            "channels": 1,
        },
    }
    assert [str(r.url) for r in downloads] == [GENERATED_URL]


async def test_without_a_locale_the_prompt_names_no_language() -> None:
    synth, syntheses, _ = _synth(httpx.Response(200, json=_generated()))

    await synth.synthesize("欢迎", reference=REFERENCE, locale=None, api_key="sk-test")

    prompt = json.loads(syntheses[0].content)["input"]["text_prompt"]
    assert prompt.startswith("@voice1") and "“欢迎”" in prompt and "用" not in prompt


@pytest.mark.parametrize(
    ("response", "audio", "code"),
    [
        pytest.param(
            httpx.Response(400, json={"code": "CLIENT_ERROR", "message": "too long"}),
            SPOKEN,
            "PROVIDER_REJECTED",
            id="client-error",
        ),
        pytest.param(
            httpx.Response(429, json={"code": "Throttling.RateQuota"}),
            SPOKEN,
            "PROVIDER_REJECTED",
            id="throttled",
        ),
        pytest.param(
            httpx.Response(500, json={"code": "InternalError"}),
            SPOKEN,
            "PROVIDER_SERVER_ERROR",
            id="server-error",
        ),
        pytest.param(
            httpx.Response(200, text="not json"), SPOKEN, "PROVIDER_MALFORMED", id="not-json"
        ),
        pytest.param(
            httpx.Response(200, json={"request_id": "r", "output": {}}),
            SPOKEN,
            "PROVIDER_MALFORMED",
            id="no-audio",
        ),
        pytest.param(
            httpx.Response(200, json=_generated(url="not-a-url")),
            SPOKEN,
            "PROVIDER_MALFORMED",
            id="bad-audio-url",
        ),
        pytest.param(
            httpx.ReadTimeout("等不到"), SPOKEN, "PROVIDER_RESULT_UNKNOWN", id="read-timeout"
        ),
        pytest.param(
            httpx.ConnectError("连不上"), SPOKEN, "PROVIDER_UNREACHABLE", id="connect-error"
        ),
        pytest.param(
            httpx.Response(200, json=_generated()),
            None,
            "OUTPUT_DOWNLOAD_FAILED",
            id="download-refused",
        ),
        pytest.param(
            httpx.Response(200, json=_generated()),
            b"",
            "OUTPUT_DOWNLOAD_FAILED",
            id="download-empty",
        ),
    ],
)
async def test_failures_carry_a_code_and_never_leak_the_result_address(
    response: httpx.Response | Exception, audio: bytes | None, code: str
) -> None:
    synth, syntheses, downloads = _synth(response, audio=audio)

    with pytest.raises(ProviderError) as raised:
        await synth.synthesize("Hello", reference=REFERENCE, locale="en", api_key="sk-test")

    assert (raised.value.code, len(syntheses)) == (code, 1) and SIGNATURE not in str(raised.value)
    if code == "OUTPUT_DOWNLOAD_FAILED":
        assert not raised.value.retryable and "result.test" not in str(raised.value)
    else:
        assert downloads == []
