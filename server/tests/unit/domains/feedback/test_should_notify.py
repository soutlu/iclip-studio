from __future__ import annotations

import pytest

from iclip.domains.feedback.models import FeedbackContent, FeedbackTag, should_notify


def content(*tags: FeedbackTag, comment: str | None = None) -> FeedbackContent:
    return FeedbackContent(tags=tags, comment=comment)


GOOD = content("good")
ISSUE = content("misunderstood", comment="主角换了衣服")


@pytest.mark.parametrize(
    ("before", "after", "expected"),
    [
        pytest.param(None, GOOD, False, id="首次只点效果很好"),
        pytest.param(None, content("storyboard"), True, id="首次只选问题标签"),
        pytest.param(None, content(comment="节奏太慢"), True, id="首次只写文字"),
        pytest.param(
            None,
            content("misunderstood", "storyboard", "error", comment="都不对"),
            True,
            id="首次多个问题标签加文字",
        ),
        pytest.param(GOOD, content("good", comment="但片尾太长"), True, id="已有好评再补文字"),
        pytest.param(
            ISSUE, content("misunderstood", comment="还有字幕错了"), True, id="已有问题反馈带新文字"
        ),
        pytest.param(ISSUE, ISSUE, False, id="重复提交完全相同的内容"),
        pytest.param(
            ISSUE,
            content("misunderstood", "suggestion", comment="主角换了衣服"),
            False,
            id="已有问题反馈只调整问题标签",
        ),
        pytest.param(
            content("storyboard"), content("error"), False, id="已有问题标签只换标签不写文字"
        ),
    ],
)
def test_pushes_only_new_issue_content(
    before: FeedbackContent | None, after: FeedbackContent, expected: bool
) -> None:
    assert should_notify(before, after) is expected


def test_a_regenerated_turn_is_judged_as_a_first_submission() -> None:
    # 重新生成后是新的 promptId，没有旧记录，按首次的规则判定
    assert should_notify(None, ISSUE) is True
    assert should_notify(None, GOOD) is False
