from __future__ import annotations

import re
from typing import Annotated, Final

from pydantic import AfterValidator, WithJsonSchema

_PATTERN: Final = r"^[a-z][a-z0-9_-]*$"

_MAX_CHARS: Final = 64


def _check_slug(value: str) -> str:
    if len(value) > _MAX_CHARS or re.fullmatch(_PATTERN, value) is None:
        raise ValueError(
            "格式不对，须以小写字母开头，只含小写字母、数字、下划线与短横线，"
            f"不超过 {_MAX_CHARS} 个字符"
        )
    return value


Slug = Annotated[
    str,
    AfterValidator(_check_slug),
    WithJsonSchema({"type": "string", "pattern": _PATTERN, "maxLength": _MAX_CHARS}),
]

__all__ = ["Slug"]
