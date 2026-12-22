from __future__ import annotations

import uuid
from typing import Any

import pytest
from pydantic import ValidationError

from iclip.domains.feedback.schemas import FeedbackIn

IMAGE_ID = "5d0c1f0e-7a55-4c0b-9b57-0f4f4a5b7c11"


@pytest.mark.parametrize(
    ("body", "message"),
    [
        ({"tags": []}, "请选择标签、填写说明或添加图片"),
        ({"tags": [], "comment": "   "}, "请选择标签、填写说明或添加图片"),
        ({"tags": ["good", "storyboard"]}, "「效果很好」不能与其他标签同时选择"),
        ({"tags": ["error", "error"]}, "标签不能重复"),
        ({"tags": ["error"], "imageUploadIds": [IMAGE_ID, IMAGE_ID]}, "图片不能重复"),
        ({"tags": ["error"], "imageUploadIds": [str(uuid.uuid4()) for _ in range(5)]}, "at most 4"),
    ],
)
def test_rejects_invalid_feedback(body: dict[str, Any], message: str) -> None:
    with pytest.raises(ValidationError, match=message):
        FeedbackIn.model_validate({"turn": 2, **body})
