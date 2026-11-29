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


def _line(s: int, e: int, t: str = "Hi") -> dict[str, Any]:
    return {"startMs": s, "endMs": e, "text": t}


def test_generation_input_custom_validators_and_dubbing_roundtrip() -> None:
    cid = str(uuid.uuid4())
    urls30 = [f"https://cdn.test/{i}.png" for i in range(30)]
    assert (
        len(
            VideoGenerationIn.model_validate(
                {**VIDEO, "reference_image_urls": urls30}
            ).reference_image_urls
        )
        == 30
    )
    for bad in (
        {**VIDEO, "draft_job_id": cid},
        {**VIDEO, "draft_task_id": "up-1"},
        {**VIDEO, "reference_image_urls": [*urls30, "https://cdn.test/30.png"]},
        {**VIDEO, "reference_image_urls": ["ftp://cdn/a.png"]},
        {k: v for k, v in VIDEO.items() if k != "prompt"},
        {**SHOT, "prompt": "重复"},
        {**SHOT, "shot": video_shot(global_settings="看 @Image3。")},
        {**SHOT, "reference_image_urls": []},
        {
            **SHOT,
            "shot": video_shot(
                timeline=[{"timestamps": [0, 2], "prompt": "长" * 3990, "image_indexes": []}]
            ),
        },
        {**VIDEO, "metadata": {"note": "x" * 2001}},
    ):
        with pytest.raises(ValidationError):
            VideoGenerationIn.model_validate(bad)

    for bad in (
        {**IMAGE, "metadata": {"note": "x" * 2001}},
        {**IMAGE, "sourceUrl": "ftp://cdn.test/a.png"},
        {**IMAGE, "sourceUrl": "https://:80/a.png"},
        {**IMAGE, "sourceUrl": "https://cdn.test/" + "a" * 2000},
    ):
        with pytest.raises(ValidationError):
            ImageGenerationIn.model_validate(bad)

    MusicIn.model_validate({"prompt": "乐" * MAX_MUSIC_PROMPT_CHARS, "conversationId": cid})
    for bad_m in (
        {"prompt": "乐" * (MAX_MUSIC_PROMPT_CHARS + 1), "conversationId": cid},
        {"prompt": " \n", "conversationId": cid},
    ):
        with pytest.raises(ValidationError):
            MusicIn.model_validate(bad_m)

    speech_base: dict[str, Any] = {
        "text": "欢迎",
        "reference": {"kind": "reference_audio", "referenceId": cid},
    }
    for bad_s in (
        {"text": "  "},
        {"reference": {"kind": "original"}},
        {"reference": {"kind": "upload", "uploadId": cid}},
    ):
        with pytest.raises(ValidationError):
            SpeechIn.model_validate(speech_base | bad_s)

    for segs in (
        [{"start": 2, "end": 2}],
        [{"start": 3, "end": 1}],
        [{"start": i} for i in range(MAX_COMPOSE_SEGMENTS + 1)],
    ):
        with pytest.raises(ValidationError):
            VideoComposeIn.model_validate(
                {"baseJobId": cid, "segments": [{"sourceJobId": cid, **s} for s in segs]}
            )

    dub_base: dict[str, Any] = {
        "sourceJobId": cid,
        "locale": "en",
        "lines": [_line(500, 2000)],
        "reference": {"kind": "original"},
    }
    for bad_d in (
        {"lines": [_line(1000, 1000)]},
        {"lines": [_line(2000, 1000)]},
        {"lines": [_line(0, 1000, "  ")]},
        {"lines": [_line(0, 2000), _line(1500, 3000)]},
        {"lines": [_line(3000, 4000), _line(0, 1000)]},
        {"lines": [_line(0, 1000, "a" * (MAX_DUBBING_LINE_CHARS + 1))]},
        {"lines": [_line(i * 10, i * 10 + 5) for i in range(MAX_DUBBING_LINES + 1)]},
        {"lines": [_line(i * 800, i * 800 + 400, "a" * 500) for i in range(9)]},
        {"lines": [_line(1000, 2000) | {"slotEndMs": 1000}]},
        {"reference": {"kind": "audio", "url": "https://cdn.test/v.wav"}},
        {"reference": {"kind": "original", "spans": [{"startMs": 1000, "endMs": 1000}]}},
        {
            "reference": {
                "kind": "original",
                "spans": [{"startMs": 0, "endMs": 2000}, {"startMs": 1500, "endMs": 3000}],
            }
        },
        {
            "reference": {
                "kind": "original",
                "spans": [{"startMs": 3000, "endMs": 4000}, {"startMs": 0, "endMs": 1000}],
            }
        },
    ):
        with pytest.raises(ValidationError):
            DubbingIn.model_validate(dub_base | bad_d)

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
