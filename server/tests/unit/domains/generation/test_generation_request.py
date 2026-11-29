from __future__ import annotations

import uuid
from typing import Any

import pytest

from iclip.common.errors import ValidationFailed
from iclip.domains.generation.schemas import (
    KIND_DUBBING,
    KIND_IMAGE,
    KIND_VIDEO,
    OPERATION_COMPOSE,
    OPERATION_GENERATE,
    DubbingOriginalReference,
    DubbingRequest,
    VideoComposeRequest,
    VideoGenerationIn,
    VideoTransitionRequest,
    request_to_payload,
)
from iclip.domains.generation.stored_requests import request_from_payload
from tests.helpers.generation import (
    LEGACY_SHOT_PROMPT,
    SHOT_IMAGE_URLS,
    compose_request,
    edit_request,
    image_request,
    transition_request,
    video_request,
    video_shot,
)

EDIT_PAYLOAD = request_to_payload(edit_request())


def shot_payload(prompt: str | None) -> dict[str, Any]:
    payload = request_to_payload(
        video_request(prompt=None, shot=video_shot(), reference_image_urls=SHOT_IMAGE_URLS)
    )
    payload["prompt"] = prompt
    return payload


@pytest.mark.parametrize(
    "mode",
    [
        pytest.param("first_last_frame", id="first-last-frame"),
        pytest.param("video_edit", id="video-edit"),
    ],
)
def test_a_transition_snapshot_reads_back_as_a_transition_though_it_has_a_source(
    mode: str,
) -> None:
    stored = transition_request(mode=mode)
    assert (
        request_from_payload(
            KIND_VIDEO, OPERATION_GENERATE, request_to_payload(stored), has_source=True
        )
        == stored
    )
    assert isinstance(stored, VideoTransitionRequest)


def test_a_take_snapshot_without_a_source_reads_back_as_a_generation() -> None:
    assert (
        type(
            request_from_payload(
                KIND_VIDEO,
                OPERATION_GENERATE,
                request_to_payload(video_request()),
                has_source=False,
            )
        )
        is VideoGenerationIn
    )


def test_a_composite_stored_before_user_names_reads_back_without_one() -> None:
    base, edit = uuid.uuid4(), uuid.uuid4()
    comp = request_from_payload(
        KIND_VIDEO,
        OPERATION_COMPOSE,
        {
            "segments": [
                {"sourceJobId": str(base), "url": "https://a.test/1.mp4", "start": 0, "end": 4},
                {"sourceJobId": str(edit), "url": "https://a.test/2.mp4", "start": 0, "end": 4.3},
            ]
        },
        has_source=True,
    )
    assert (
        isinstance(comp, VideoComposeRequest)
        and comp.user_name is None
        and [s.source_job_id for s in comp.segments] == [base, edit]
    )


def test_a_dubbing_stored_before_slot_ends_and_speech_spans_reads_back_without_them() -> None:
    dub = request_from_payload(
        KIND_DUBBING,
        OPERATION_GENERATE,
        {
            "videoUrl": "https://a.test/t.mp4",
            "videoDurationMs": 6000,
            "locale": "en",
            "lines": [{"startMs": 0, "endMs": 1000, "text": "Hi"}],
            "reference": {"kind": "original"},
        },
        has_source=True,
    )
    assert (
        isinstance(dub, DubbingRequest)
        and dub.lines[0].slot_end_ms is None
        and dub.reference == DubbingOriginalReference(kind="original", spans=None)
    )


def test_a_stored_prompt_assembled_by_an_older_rule_reads_back_as_stored() -> None:
    legacy_vid = request_from_payload(
        KIND_VIDEO, OPERATION_GENERATE, shot_payload(LEGACY_SHOT_PROMPT), has_source=False
    )
    assert isinstance(legacy_vid, VideoGenerationIn) and legacy_vid.prompt == LEGACY_SHOT_PROMPT


def test_a_stored_shot_without_its_prompt_fails_loudly() -> None:
    with pytest.raises(ValidationFailed, match="没有 prompt"):
        request_from_payload(KIND_VIDEO, OPERATION_GENERATE, shot_payload(None), has_source=False)


@pytest.mark.parametrize(
    ("kind", "op", "payload", "has_source", "match"),
    [
        pytest.param(
            KIND_VIDEO,
            OPERATION_GENERATE,
            {k: v for k, v in EDIT_PAYLOAD.items() if k != "range_end_ms"},
            True,
            "形状不合法",
            id="edit-without-range",
        ),
        pytest.param(
            KIND_VIDEO, OPERATION_GENERATE, EDIT_PAYLOAD, False, "形状不合法", id="take-with-range"
        ),
        pytest.param(
            KIND_VIDEO,
            OPERATION_COMPOSE,
            request_to_payload(video_request()),
            True,
            "形状不合法",
            id="take-stored-as-compose",
        ),
        pytest.param(
            KIND_IMAGE,
            OPERATION_COMPOSE,
            request_to_payload(image_request()),
            True,
            "未知的生成类型",
            id="image-compose",
        ),
        pytest.param(
            "clip",
            OPERATION_COMPOSE,
            request_to_payload(compose_request()),
            True,
            "未知的生成类型",
            id="unknown-kind",
        ),
        pytest.param(
            KIND_VIDEO, OPERATION_GENERATE, {"prompt": "猫"}, False, "形状不合法", id="no-model"
        ),
        pytest.param(
            KIND_VIDEO,
            OPERATION_GENERATE,
            {"model": "m", "prompt": "猫", "seconds": "五秒"},
            False,
            "形状不合法",
            id="non-numeric-seconds",
        ),
        pytest.param(
            KIND_VIDEO,
            OPERATION_GENERATE,
            {"model": "m", "prompt": "猫", "aspectRatio": "16:9"},
            False,
            "形状不合法",
            id="camel-case-aspect-ratio",
        ),
    ],
)
def test_mismatched_or_damaged_persisted_shape_fails_loudly(
    kind: str, op: str, payload: dict[str, Any], has_source: bool, match: str
) -> None:
    with pytest.raises(ValidationFailed, match=match):
        request_from_payload(kind, op, payload, has_source=has_source)
