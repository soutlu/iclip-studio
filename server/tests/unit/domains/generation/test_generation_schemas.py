from __future__ import annotations

import uuid
from typing import Any

import pytest
from pydantic import ValidationError

from iclip.domains.generation.schemas import (
    KIND_DUBBING,
    MAX_COMPOSE_SEGMENTS,
    MAX_DUBBING_LINE_CHARS,
    MAX_DUBBING_LINES,
    MAX_MUSIC_PROMPT_CHARS,
    OPERATION_GENERATE,
    DubbingIn,
    DubbingLine,
    DubbingOriginalReference,
    DubbingRequest,
    ImageGenerationIn,
    MusicIn,
    SpeechIn,
    VideoComposeIn,
    VideoGenerationIn,
    request_to_payload,
)
from iclip.domains.generation.stored_requests import request_from_payload
from tests.helpers.generation import SHOT_IMAGE_URLS, video_shot

CID = str(uuid.uuid4())
URLS30 = [f"https://cdn.test/{i}.png" for i in range(30)]
VIDEO: dict[str, Any] = {
    "model": "vendor-a-seedance-2-5",
    "prompt": "一只猫",
    "aspect_ratio": "16:9",
    "seconds": 5,
}
SHOT: dict[str, Any] = {
    "model": "vendor-a-seedance-2-5",
    "aspect_ratio": "16:9",
    "seconds": 6,
    "reference_image_urls": SHOT_IMAGE_URLS,
    "shot": video_shot(),
}
IMAGE: dict[str, Any] = {"prompt": "一只猫", "aspectRatio": "1:1"}
SPEECH: dict[str, Any] = {
    "text": "欢迎",
    "reference": {"kind": "reference_audio", "referenceId": CID},
}


def _line(s: int, e: int, t: str = "Hi") -> dict[str, Any]:
    return {"startMs": s, "endMs": e, "text": t}


DUBBING: dict[str, Any] = {
    "sourceJobId": CID,
    "locale": "en",
    "lines": [_line(500, 2000)],
    "reference": {"kind": "original"},
}


def test_video_generation_in_accepts_thirty_reference_urls() -> None:
    assert (
        len(
            VideoGenerationIn.model_validate(
                {**VIDEO, "reference_image_urls": URLS30}
            ).reference_image_urls
        )
        == 30
    )


@pytest.mark.parametrize(
    "payload",
    [
        pytest.param({**VIDEO, "draft_job_id": CID}, id="draft-job-id"),
        pytest.param({**VIDEO, "draft_task_id": "up-1"}, id="draft-task-id"),
        pytest.param(
            {**VIDEO, "reference_image_urls": [*URLS30, "https://cdn.test/30.png"]},
            id="thirty-one-reference-urls",
        ),
        pytest.param(
            {**VIDEO, "reference_image_urls": ["ftp://cdn/a.png"]}, id="ftp-reference-url"
        ),
        pytest.param({k: v for k, v in VIDEO.items() if k != "prompt"}, id="no-prompt-or-shot"),
        pytest.param({**SHOT, "prompt": "重复"}, id="shot-with-prompt"),
        pytest.param(
            {**SHOT, "shot": video_shot(global_settings="看 @Image3。")},
            id="shot-cites-missing-image",
        ),
        pytest.param({**SHOT, "reference_image_urls": []}, id="shot-without-references"),
        pytest.param(
            {
                **SHOT,
                "shot": video_shot(
                    timeline=[{"timestamps": [0, 2], "prompt": "长" * 3990, "image_indexes": []}]
                ),
            },
            id="assembled-prompt-too-long",
        ),
        pytest.param({**VIDEO, "metadata": {"note": "x" * 2001}}, id="metadata-too-long"),
    ],
)
def test_video_generation_in_rejects_invalid_shapes(payload: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        VideoGenerationIn.model_validate(payload)


@pytest.mark.parametrize(
    "payload",
    [
        pytest.param({**IMAGE, "metadata": {"note": "x" * 2001}}, id="metadata-too-long"),
        pytest.param({**IMAGE, "sourceUrl": "ftp://cdn.test/a.png"}, id="ftp-source-url"),
        pytest.param({**IMAGE, "sourceUrl": "https://:80/a.png"}, id="hostless-source-url"),
        pytest.param(
            {**IMAGE, "sourceUrl": "https://cdn.test/" + "a" * 2000}, id="source-url-too-long"
        ),
    ],
)
def test_image_generation_in_rejects_invalid_shapes(payload: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        ImageGenerationIn.model_validate(payload)


def test_music_in_accepts_a_prompt_at_the_length_limit() -> None:
    MusicIn.model_validate({"prompt": "乐" * MAX_MUSIC_PROMPT_CHARS, "conversationId": CID})


@pytest.mark.parametrize(
    "prompt",
    [
        pytest.param("乐" * (MAX_MUSIC_PROMPT_CHARS + 1), id="over-limit"),
        pytest.param(" \n", id="blank"),
    ],
)
def test_music_in_rejects_invalid_prompts(prompt: str) -> None:
    with pytest.raises(ValidationError):
        MusicIn.model_validate({"prompt": prompt, "conversationId": CID})


@pytest.mark.parametrize(
    "overrides",
    [
        pytest.param({"text": "  "}, id="blank-text"),
        pytest.param({"reference": {"kind": "original"}}, id="original-reference"),
        pytest.param({"reference": {"kind": "upload", "uploadId": CID}}, id="upload-reference"),
    ],
)
def test_speech_in_rejects_invalid_shapes(overrides: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        SpeechIn.model_validate(SPEECH | overrides)


@pytest.mark.parametrize(
    "segments",
    [
        pytest.param([{"start": 2, "end": 2}], id="empty-segment"),
        pytest.param([{"start": 3, "end": 1}], id="reversed-segment"),
        pytest.param(
            [{"start": i} for i in range(MAX_COMPOSE_SEGMENTS + 1)], id="too-many-segments"
        ),
    ],
)
def test_video_compose_in_rejects_malformed_segments(segments: list[dict[str, Any]]) -> None:
    with pytest.raises(ValidationError):
        VideoComposeIn.model_validate(
            {"baseJobId": CID, "segments": [{"sourceJobId": CID, **s} for s in segments]}
        )


@pytest.mark.parametrize(
    "overrides",
    [
        pytest.param({"lines": [_line(1000, 1000)]}, id="empty-line"),
        pytest.param({"lines": [_line(2000, 1000)]}, id="reversed-line"),
        pytest.param({"lines": [_line(0, 1000, "  ")]}, id="blank-line-text"),
        pytest.param({"lines": [_line(0, 2000), _line(1500, 3000)]}, id="overlapping-lines"),
        pytest.param({"lines": [_line(3000, 4000), _line(0, 1000)]}, id="unordered-lines"),
        pytest.param(
            {"lines": [_line(0, 1000, "a" * (MAX_DUBBING_LINE_CHARS + 1))]},
            id="line-text-too-long",
        ),
        pytest.param(
            {"lines": [_line(i * 10, i * 10 + 5) for i in range(MAX_DUBBING_LINES + 1)]},
            id="too-many-lines",
        ),
        pytest.param(
            {"lines": [_line(i * 800, i * 800 + 400, "a" * 500) for i in range(9)]},
            id="total-text-too-long",
        ),
        pytest.param(
            {"lines": [_line(1000, 2000) | {"slotEndMs": 1000}]}, id="slot-ends-before-line"
        ),
        pytest.param(
            {"reference": {"kind": "audio", "url": "https://cdn.test/v.wav"}},
            id="audio-url-reference",
        ),
        pytest.param(
            {"reference": {"kind": "original", "spans": [{"startMs": 1000, "endMs": 1000}]}},
            id="empty-span",
        ),
        pytest.param(
            {
                "reference": {
                    "kind": "original",
                    "spans": [{"startMs": 0, "endMs": 2000}, {"startMs": 1500, "endMs": 3000}],
                }
            },
            id="overlapping-spans",
        ),
        pytest.param(
            {
                "reference": {
                    "kind": "original",
                    "spans": [{"startMs": 3000, "endMs": 4000}, {"startMs": 0, "endMs": 1000}],
                }
            },
            id="unordered-spans",
        ),
    ],
)
def test_dubbing_in_rejects_invalid_lines_and_spans(overrides: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        DubbingIn.model_validate(DUBBING | overrides)


def test_dubbing_request_without_locale_roundtrips_payload() -> None:
    req = DubbingRequest(
        video_url="https://cdn.test/t.mp4",
        video_duration_ms=8000,
        locale=None,
        lines=[DubbingLine(start_ms=500, end_ms=2000, text="Hi")],
        reference=DubbingOriginalReference(kind="original"),
    )
    restored = request_from_payload(
        KIND_DUBBING, OPERATION_GENERATE, request_to_payload(req), has_source=True
    )
    assert isinstance(restored, DubbingRequest) and restored.locale is None
