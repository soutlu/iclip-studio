from __future__ import annotations

from typing import Final

LIKE_ESCAPE: Final = "\\"


def contains_pattern(q: str) -> str:
    """搜索词的「包含」匹配式，词里的 ``%``、``_`` 与反斜杠按字面匹配；语句的 ``ESCAPE`` 须是 ``LIKE_ESCAPE``。"""

    escaped = (
        q.replace(LIKE_ESCAPE, LIKE_ESCAPE * 2)
        .replace("%", f"{LIKE_ESCAPE}%")
        .replace("_", f"{LIKE_ESCAPE}_")
    )
    return f"%{escaped}%"


__all__ = ["LIKE_ESCAPE", "contains_pattern"]
