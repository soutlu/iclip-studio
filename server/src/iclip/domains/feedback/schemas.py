from __future__ import annotations

import uuid
from collections.abc import Sequence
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
    MAX_IMAGES,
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
    ``comment`` 去掉首尾空白后为空视为没写；``imageUploadIds`` 是附带的图片，须是调用者本人上传的，不能重复；
    ``tags`` 为空时必须写 ``comment`` 或附图片。``error`` 是失败轮次的错误信息。"""

    turn: Annotated[int, Field(ge=1)]
    tags: list[FeedbackTag]
    comment: Annotated[
        str | None, StringConstraints(strip_whitespace=True, max_length=MAX_COMMENT_CHARS)
    ] = None
    image_upload_ids: Annotated[list[uuid.UUID], Field(max_length=MAX_IMAGES)] = []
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

    @field_validator("image_upload_ids")
    @classmethod
    def _distinct_images(cls, image_upload_ids: list[uuid.UUID]) -> list[uuid.UUID]:
        if len(set(image_upload_ids)) != len(image_upload_ids):
            raise ValueError("图片不能重复")
        return image_upload_ids

    @model_validator(mode="after")
    def _says_something(self) -> FeedbackIn:
        if not self.tags and self.comment is None and not self.image_upload_ids:
            raise ValueError("请选择标签、填写说明或添加图片")
        if TAG_GOOD in self.tags and len(self.tags) > 1:
            raise ValueError("「效果很好」不能与其他标签同时选择")
        return self

    def content(self, images: Sequence[str]) -> FeedbackContent:
        """存下来的内容；``images`` 是 ``imageUploadIds`` 对应的图片地址。"""

        return FeedbackContent(
            tags=tuple(sorted(self.tags, key=FEEDBACK_TAGS.index)),
            comment=self.comment,
            images=tuple(images),
        )


__all__ = ["FeedbackIn"]
