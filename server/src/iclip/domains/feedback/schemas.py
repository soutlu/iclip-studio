from __future__ import annotations

from typing import Annotated

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)
from pydantic.alias_generators import to_camel

from iclip.domains.feedback.models import (
    FEEDBACK_TAGS,
    MAX_COMMENT_CHARS,
    MAX_ERROR_CHARS,
    TAG_GOOD,
    FeedbackContent,
    FeedbackTag,
)


class CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel, populate_by_name=True, extra="forbid", frozen=True
    )


class FeedbackIn(CamelModel):
    """对一轮回复的反馈。``turn`` 是第几轮，只用于展示；``tags`` 不能重复，「效果很好」不能与其他标签同时选；
    ``comment`` 去掉首尾空白后为空视为没写；``tags`` 为空时必须写 ``comment``。``error`` 是失败轮次的错误信息。"""

    turn: Annotated[int, Field(ge=1)]
    tags: list[FeedbackTag]
    comment: Annotated[
        str | None, StringConstraints(strip_whitespace=True, max_length=MAX_COMMENT_CHARS)
    ] = None
    error: Annotated[str | None, Field(max_length=MAX_ERROR_CHARS)] = None

    @field_validator("tags")
    @classmethod
    def _distinct(cls, tags: list[FeedbackTag]) -> list[FeedbackTag]:
        if len(set(tags)) != len(tags):
            raise ValueError("标签不能重复")
        return tags

    @field_validator("comment")
    @classmethod
    def _blank_is_none(cls, comment: str | None) -> str | None:
        return comment or None

    @model_validator(mode="after")
    def _says_something(self) -> FeedbackIn:
        if not self.tags and self.comment is None:
            raise ValueError("请选择标签或填写说明")
        if TAG_GOOD in self.tags and len(self.tags) > 1:
            raise ValueError("「效果很好」不能与其他标签同时选择")
        return self

    @property
    def content(self) -> FeedbackContent:
        return FeedbackContent(
            tags=tuple(sorted(self.tags, key=FEEDBACK_TAGS.index)), comment=self.comment
        )


__all__ = ["FeedbackIn"]
