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

VIDEO_BODY: dict[str, Any] = {
    "model": "vendor-a-seedance-2-5",
    "prompt": "一只猫跳上窗台",
    "aspect_ratio": "16:9",
    "seconds": 5,
}
SHOT_BODY: dict[str, Any] = {
    "model": "vendor-a-seedance-2-5",
    "aspect_ratio": "16:9",
    "seconds": 6,
    "reference_image_urls": SHOT_IMAGE_URLS,
    "shot": video_shot(),
}
IMAGE_BODY: dict[str, Any] = {"prompt": "一只猫的正面特写", "aspectRatio": "1:1"}


@pytest.mark.parametrize(
    "payload",
    [
        {k: v for k, v in VIDEO_BODY.items() if k != "model"},
        {**VIDEO_BODY, "image_urls": ["https://cdn.test/a.png"]},
        {**VIDEO_BODY, "session_id": "s-1"},
        {**VIDEO_BODY, "kind": "video"},
        {**VIDEO_BODY, "owner_user_id": str(uuid.uuid4())},
        {**VIDEO_BODY, "root_job_id": str(uuid.uuid4())},
        {**VIDEO_BODY, "draft_job_id": str(uuid.uuid4())},
        {**VIDEO_BODY, "draft_task_id": "up-draft-1"},
        {**VIDEO_BODY, "draft_job_id": str(uuid.uuid4()), "draft_task_id": "up-draft-1"},
        {**VIDEO_BODY, "reference_image_urls": [f"https://cdn.test/{i}.png" for i in range(31)]},
        {**VIDEO_BODY, "reference_image_urls": ["ftp://cdn/a.png"]},
        {k: v for k, v in VIDEO_BODY.items() if k != "prompt"},
        {**SHOT_BODY, "prompt": "自己写的一段正文"},
        {**SHOT_BODY, "shot": video_shot(global_settings="开场看 @Image3。")},
        {**SHOT_BODY, "reference_image_urls": []},
        {
            **SHOT_BODY,
            "shot": video_shot(
                timeline=[{"timestamps": [0, 2], "prompt": "长" * 3990, "image_indexes": []}]
            ),
        },
        {**VIDEO_BODY, "metadata": {"note": "x" * 2001}},
    ],
    ids=[
        "missing_model",
        "extra_image_urls",
        "extra_session_id",
        "extra_kind",
        "extra_owner_user_id",
        "extra_root_job_id",
        "draft_job_id",
        "draft_task_id",
        "draft_both",
        "too_many_reference_urls",
        "ftp_reference_url",
        "missing_prompt_and_shot",
        "both_prompt_and_shot",
        "shot_image_index_out_of_range",
        "shot_without_reference_images",
        "shot_prompt_too_long",
        "oversized_metadata",
    ],
)
def test_video_generation_in_rejects_invalid_shapes(payload: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        VideoGenerationIn.model_validate(payload)


def test_video_generation_in_accepts_thirty_reference_urls() -> None:
    urls = [f"https://cdn.test/{index}.png" for index in range(30)]
    parsed = VideoGenerationIn.model_validate({**VIDEO_BODY, "reference_image_urls": urls})
    assert len(parsed.reference_image_urls) == 30


@pytest.mark.parametrize(
    "payload",
    [
        {"prompt": "猫", "aspectRatio": "1:1", "resolution": "8k"},
        {"prompt": "猫", "aspectRatio": "1:1", "kind": "image"},
        {"prompt": "猫", "aspectRatio": "1:1", "ownerUserId": str(uuid.uuid4())},
        {"prompt": "猫"},
        {**IMAGE_BODY, "metadata": {"note": "x" * 2001}},
        {**IMAGE_BODY, "sourceUrl": "ftp://cdn.test/a.png"},
        {**IMAGE_BODY, "sourceUrl": ""},
        {**IMAGE_BODY, "sourceUrl": "https://:80/a.png"},
        {**IMAGE_BODY, "sourceUrl": "https://cdn.test/" + "a" * 2000},
    ],
    ids=[
        "bad_resolution",
        "extra_kind",
        "extra_owner",
        "missing_aspect_ratio",
        "oversized_metadata",
        "source_url_ftp",
        "source_url_empty",
        "source_url_no_host",
        "source_url_too_long",
    ],
)
def test_image_generation_in_rejects_invalid_shapes(payload: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        ImageGenerationIn.model_validate(payload)


@pytest.mark.parametrize(
    ("body", "accepted"),
    [
        ({"prompt": "乐" * MAX_MUSIC_PROMPT_CHARS, "conversationId": str(uuid.uuid4())}, True),
        (
            {"prompt": "乐" * (MAX_MUSIC_PROMPT_CHARS + 1), "conversationId": str(uuid.uuid4())},
            False,
        ),
        ({"prompt": "", "conversationId": str(uuid.uuid4())}, False),
        ({"prompt": "   \n", "conversationId": str(uuid.uuid4())}, False),
        ({"conversationId": str(uuid.uuid4())}, False),
        ({"prompt": "轻快的节拍"}, False),
    ],
    ids=["max_chars", "over_max_chars", "empty", "whitespace", "missing_prompt", "missing_conv"],
)
def test_music_in_validation(body: dict[str, Any], accepted: bool) -> None:
    if accepted:
        MusicIn.model_validate(body)
    else:
        with pytest.raises(ValidationError):
            MusicIn.model_validate(body)


def _line(start: int, end: int, text: str = "Hi") -> dict[str, Any]:
    return {"startMs": start, "endMs": end, "text": text}


def _span(start: int, end: int) -> dict[str, Any]:
    return {"startMs": start, "endMs": end}


@pytest.mark.parametrize(
    "overrides",
    [
        {"lines": []},
        {"lines": [_line(1_000, 1_000)]},
        {"lines": [_line(2_000, 1_000)]},
        {"lines": [_line(0, 1_000, "   ")]},
        {"lines": [_line(0, 2_000), _line(1_500, 3_000)]},
        {"lines": [_line(3_000, 4_000), _line(0, 1_000)]},
        {"lines": [_line(0, 1_000, "a" * (MAX_DUBBING_LINE_CHARS + 1))]},
        {"lines": [_line(i * 10, i * 10 + 5) for i in range(MAX_DUBBING_LINES + 1)]},
        {"lines": [_line(i * 800, i * 800 + 400, "a" * 500) for i in range(9)]},
        {"lines": [{**_line(1_000, 2_000), "slotEndMs": 1_000}]},
        {"reference": {"kind": "audio", "url": "https://cdn.example.test/v.wav"}},
        {"reference": {"kind": "original", "spans": [_span(1_000, 1_000)]}},
        {"reference": {"kind": "original", "spans": [_span(0, 2_000), _span(1_500, 3_000)]}},
        {"reference": {"kind": "original", "spans": [_span(3_000, 4_000), _span(0, 1_000)]}},
        {
            "reference": {
                "kind": "original",
                "spans": [_span(i * 10, i * 10 + 5) for i in range(MAX_DUBBING_LINES + 1)],
            }
        },
    ],
    ids=[
        "empty_lines",
        "zero_length_line",
        "reversed_line",
        "blank_line",
        "overlapping_lines",
        "unsorted_lines",
        "line_over_chars",
        "over_line_count",
        "over_total_chars",
        "slot_end_not_after_start",
        "legacy_audio_reference",
        "zero_length_span",
        "overlapping_spans",
        "unsorted_spans",
        "over_span_count",
    ],
)
def test_dubbing_in_rejects_invalid_lines_and_spans(overrides: dict[str, Any]) -> None:
    base: dict[str, Any] = {
        "sourceJobId": str(uuid.uuid4()),
        "locale": "en",
        "lines": [_line(500, 2_000, "Hello.")],
        "reference": {"kind": "original"},
    }
    with pytest.raises(ValidationError):
        DubbingIn.model_validate({**base, **overrides})


def test_dubbing_request_without_locale_roundtrips_payload() -> None:
    req = DubbingRequest(
        video_url="https://cdn.example.test/take.mp4",
        video_duration_ms=8_000,
        locale=None,
        lines=[DubbingLine(start_ms=500, end_ms=2_000, text="Hello.")],
        reference=DubbingOriginalReference(kind="original"),
    )
    stored = request_to_payload(req)
    restored = request_from_payload(KIND_DUBBING, OPERATION_GENERATE, stored, has_source=True)
    assert isinstance(restored, DubbingRequest)
    assert restored.locale is None


@pytest.mark.parametrize(
    "overrides",
    [
        {"text": "a" * (MAX_DUBBING_LINE_CHARS + 1)},
        {"text": "   "},
        {"reference": {"kind": "upload", "uploadId": str(uuid.uuid4())}},
        {"reference": {"kind": "original"}},
        {"maxDurationMs": 0},
    ],
    ids=["over_chars", "blank_text", "upload_ref", "original_ref", "non_positive_limit"],
)
def test_speech_in_rejects_invalid_shapes(overrides: dict[str, Any]) -> None:
    base: dict[str, Any] = {
        "text": "欢迎来到新品发布会",
        "reference": {"kind": "reference_audio", "referenceId": str(uuid.uuid4())},
    }
    with pytest.raises(ValidationError):
        SpeechIn.model_validate({**base, **overrides})


@pytest.mark.parametrize(
    "segments",
    [
        [],
        [{"start": 2, "end": 2}],
        [{"start": 3, "end": 1}],
        [{"start": -1}],
        [{"start": index} for index in range(MAX_COMPOSE_SEGMENTS + 1)],
    ],
    ids=["empty", "end_eq_start", "end_lt_start", "negative_start", "over_max_segments"],
)
def test_video_compose_in_rejects_malformed_segments(segments: list[dict[str, Any]]) -> None:
    base_id = str(uuid.uuid4())
    with pytest.raises(ValidationError):
        VideoComposeIn.model_validate(
            {
                "baseJobId": base_id,
                "segments": [{"sourceJobId": base_id, **segment} for segment in segments],
            }
        )
