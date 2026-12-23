from __future__ import annotations

from typing import Final

ANY_COLOR: Final = "不限颜色"
"""用户明确不限颜色时，作为颜色存下的写法。"""


def color_key(name: str) -> str:
    """颜色名用于比较的写法：去首尾空格、不分大小写。"""

    return name.strip().casefold()


def same_color(a: str, b: str) -> bool:
    """两个颜色名是不是同一个颜色（与前端 sameColor 一致）。"""

    return color_key(a) == color_key(b)


__all__ = ["ANY_COLOR", "color_key", "same_color"]
