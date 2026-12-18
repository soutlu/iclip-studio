from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from iclip.domains.feedback.models import FeedbackContent
from iclip.domains.feedback.schemas import FeedbackIn


def parse(**body: Any) -> FeedbackIn:
    return FeedbackIn.model_validate({"turn": 2, "tags": [], **body})


@pytest.mark.parametrize(
    ("body", "message"),
    [
        ({"tags": []}, "请选择标签或填写说明"),
        ({"tags": [], "comment": "   "}, "请选择标签或填写说明"),
        ({"tags": ["good", "storyboard"]}, "「效果很好」不能与其他标签同时选择"),
        ({"tags": ["error", "error"]}, "标签不能重复"),
        ({"tags": ["slow"]}, "tags"),
        ({"tags": ["good"], "turn": 0}, "turn"),
        ({"tags": ["good"], "comment": "长" * 501}, "comment"),
        ({"tags": ["error"], "error": "x" * 2001}, "error"),
        ({"tags": ["good"], "note": "多余的字段"}, "note"),
    ],
)
def test_rejects_invalid_feedback(body: dict[str, Any], message: str) -> None:
    with pytest.raises(ValidationError, match=message):
        parse(**body)


def test_trims_the_comment_and_orders_tags() -> None:
    parsed = parse(
        tags=["suggestion", "misunderstood"], comment="  节奏太慢 \n", error="超时" * 1000
    )
    assert parsed.content == FeedbackContent(
        tags=("misunderstood", "suggestion"), comment="节奏太慢"
    )
    assert parsed.error == "超时" * 1000


def test_a_comment_alone_or_good_alone_is_enough() -> None:
    assert parse(comment="想要更快的节奏").content == FeedbackContent(
        tags=(), comment="想要更快的节奏"
    )
    assert parse(tags=["good"], comment=" ").content == FeedbackContent(
        tags=("good",), comment=None
    )
