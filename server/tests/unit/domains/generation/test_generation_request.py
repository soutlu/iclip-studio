from __future__ import annotations

import uuid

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


def test_persisted_request_roundtrips_and_rejects_mismatched_or_damaged_payloads() -> None:
    for mode in ("first_last_frame", "video_edit"):
        stored = transition_request(mode=mode)
        assert (
            request_from_payload(
                KIND_VIDEO, OPERATION_GENERATE, request_to_payload(stored), has_source=True
            )
            == stored
        )
        assert isinstance(stored, VideoTransitionRequest)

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

    shot_p = request_to_payload(
        video_request(prompt=None, shot=video_shot(), reference_image_urls=SHOT_IMAGE_URLS)
    )
    shot_p["prompt"] = LEGACY_SHOT_PROMPT
    legacy_vid = request_from_payload(KIND_VIDEO, OPERATION_GENERATE, shot_p, has_source=False)
    assert isinstance(legacy_vid, VideoGenerationIn) and legacy_vid.prompt == LEGACY_SHOT_PROMPT
    shot_p["prompt"] = None
    with pytest.raises(ValidationFailed, match="没有 prompt"):
        request_from_payload(KIND_VIDEO, OPERATION_GENERATE, shot_p, has_source=False)

    edit_p = request_to_payload(edit_request())
    for kind, op, payload, has_source, match in (
        (
            KIND_VIDEO,
            OPERATION_GENERATE,
            {k: v for k, v in edit_p.items() if k != "range_end_ms"},
            True,
            "形状不合法",
        ),
        (KIND_VIDEO, OPERATION_GENERATE, edit_p, False, "形状不合法"),
        (KIND_VIDEO, OPERATION_COMPOSE, request_to_payload(video_request()), True, "形状不合法"),
        (
            KIND_IMAGE,
            OPERATION_COMPOSE,
            request_to_payload(image_request()),
            True,
            "未知的生成类型",
        ),
        ("clip", OPERATION_COMPOSE, request_to_payload(compose_request()), True, "未知的生成类型"),
        (KIND_VIDEO, OPERATION_GENERATE, {"prompt": "猫"}, False, "形状不合法"),
        (
            KIND_VIDEO,
            OPERATION_GENERATE,
            {"model": "m", "prompt": "猫", "seconds": "五秒"},
            False,
            "形状不合法",
        ),
        (
            KIND_VIDEO,
            OPERATION_GENERATE,
            {"model": "m", "prompt": "猫", "aspectRatio": "16:9"},
            False,
            "形状不合法",
        ),
    ):
        with pytest.raises(ValidationFailed, match=match):
            request_from_payload(kind, op, payload, has_source=has_source)
