from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from iclip.domains.feedback.schemas import FeedbackIn


@pytest.mark.parametrize(
    ("body", "message"),
    [
        ({"tags": []}, "请选择标签或填写说明"),
        ({"tags": [], "comment": "   "}, "请选择标签或填写说明"),
        ({"tags": ["good", "storyboard"]}, "「效果很好」不能与其他标签同时选择"),
        ({"tags": ["error", "error"]}, "标签不能重复"),
    ],
)
def test_rejects_invalid_feedback(body: dict[str, Any], message: str) -> None:
    with pytest.raises(ValidationError, match=message):
        FeedbackIn.model_validate({"turn": 2, **body})
