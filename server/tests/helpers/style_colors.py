from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field

from iclip.domains.tasks.public import StyleColorsUnavailable

DEFAULT_COLORS: tuple[str, ...] = ("BLACK", "RED")


@dataclass
class FakeStyleColors:
    """需求单提交时的颜色来源（假的）：``known`` 里的款号按给的颜色，其余款号都是 ``DEFAULT_COLORS``；
    ``down`` 为真时读不到。查过的款号按顺序记在 ``asked``。"""

    known: Mapping[str, tuple[str, ...]] = field(default_factory=dict[str, tuple[str, ...]])
    down: bool = False
    asked: list[str] = field(default_factory=list[str])

    async def __call__(self, style_no: str) -> tuple[str, ...]:
        self.asked.append(style_no)
        if self.down:
            raise StyleColorsUnavailable("商品图读取失败")
        return self.known.get(style_no, DEFAULT_COLORS)


__all__ = ["DEFAULT_COLORS", "FakeStyleColors"]
