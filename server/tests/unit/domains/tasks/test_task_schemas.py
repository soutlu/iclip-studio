from __future__ import annotations

import uuid

import pytest
from pydantic import ValidationError

from iclip.domains.tasks.models import STATUS_PUBLISHED
from iclip.domains.tasks.schemas import TaskCreateIn, TaskIn
from tests.helpers.tasks import STYLE_NO, make_inputs

BODY: dict[str, object] = {
    "title": "秋冬新品短视频",
    "inputs": make_inputs().model_dump(),
}


@pytest.mark.parametrize("status", ["confirmed", "withdrawn", "", "PUBLISHED"])
def test_creation_only_accepts_draft_or_published(status: str) -> None:
    with pytest.raises(ValidationError):
        TaskCreateIn.model_validate({**BODY, "status": status})


def test_status_and_creator_cannot_be_supplied_by_client() -> None:
    with pytest.raises(ValidationError):
        TaskIn.model_validate({**BODY, "status": STATUS_PUBLISHED})
    with pytest.raises(ValidationError):
        TaskCreateIn.model_validate({**BODY, "creatorUserId": str(uuid.uuid4())})


@pytest.mark.parametrize(
    "payload",
    [
        {**BODY, "title": ""},
        {
            **BODY,
            "inputs": {"products": [{"style_no": STYLE_NO}], "video_spec": {"duration_seconds": 1}},
        },
        {
            **BODY,
            "inputs": {"products": [{"style_no": STYLE_NO}], "video_spec": {"aspect_ratio": "7:3"}},
        },
        {
            **BODY,
            "inputs": {
                "products": [{"style_no": STYLE_NO, "image_oss_urls": ["file:///etc/passwd"]}]
            },
        },
        {
            **BODY,
            "inputs": {
                "products": [{"style_no": STYLE_NO}],
                "reference_image_oss_urls": {"model": ["https://"]},
            },
        },
        {
            **BODY,
            "inputs": {
                "products": [{"style_no": STYLE_NO}],
                "reference_video_oss_url": "file:///video.mp4",
            },
        },
        {**BODY, "inputs": {"products": [{"style_no": STYLE_NO}], "unknown_field": "x"}},
        {"title": "x"},
        {**BODY, "inputs": {"products": [{"style_no": ""}]}},
        {**BODY, "inputs": {"products": [{"style_no": "   "}]}},
        {**BODY, "inputs": {"products": []}},
        {**BODY, "inputs": {"product": {"style_no": STYLE_NO}}},
        {**BODY, "inputs": {"products": [{"style_no": STYLE_NO}, {"style_no": f" {STYLE_NO}"}]}},
        {**BODY, "inputs": {"products": [{"style_no": f"SKU{i}"} for i in range(21)]}},
        {**BODY, "inputs": {"products": [{"style_no": STYLE_NO, "brand": "x" * 201}]}},
    ],
)
def test_bad_request_shapes_are_rejected(payload: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        TaskCreateIn.model_validate(payload)
