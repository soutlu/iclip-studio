from __future__ import annotations

import math
import re
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Final

from iclip_video.shot_prompt import ShotCut, ShotScript, format_shot_prompt

from iclip.common.errors import ValidationFailed
from iclip.domains.references.breakdown_document import (
    PICTURE,
    DocumentShot,
    sections_of,
    shots_of,
)

_ELEMENTS: Final = "出场元素"
_LENS: Final = "镜头语言"
_SOUND: Final = "音效"
_NONE: Final = "无"

_SEPARATOR_CELL: Final = re.compile(r"^:?-+:?$")
_HEADER: Final = ("类型", "名字", "辨识特征", "首次出现")

_INCOMPLETE: Final = "拆解格式不完整，无法试生成"


@dataclass(frozen=True, slots=True)
class TestPrompt:
    __test__ = False

    text: str
    seconds: int


def build_test_prompt(document: str) -> TestPrompt:
    elements = _element_lines(sections_of(document).get(_ELEMENTS, ()))
    shots = shots_of(document)
    if not elements or not shots:
        raise ValidationFailed(_INCOMPLETE)
    script = ShotScript(
        global_settings="\n".join(elements),
        timeline=tuple(
            ShotCut(timestamps=(shot.start, shot.end), prompt=_shot_body(shot), image_indexes=())
            for shot in shots
        ),
    )
    return TestPrompt(text=format_shot_prompt(script), seconds=math.ceil(shots[-1].end))


def _element_lines(lines: Sequence[str]) -> list[str]:
    found: list[str] = []
    for line in lines:
        stripped = line.strip()
        if not stripped.startswith("|"):
            continue
        cells = [cell.strip() for cell in stripped.strip("|").split("|")]
        if len(cells) < len(_HEADER) or tuple(cells) == _HEADER:
            continue
        if all(_SEPARATOR_CELL.match(cell) for cell in cells):
            continue
        kind, name, features = cells[0], cells[1], "|".join(cells[2:-1])
        found.append(f"{kind} {name}：{features}")
    return found


def _shot_body(shot: DocumentShot) -> str:
    lens = shot.text(_LENS)
    picture = shot.text(PICTURE)
    if not lens or not picture:
        raise ValidationFailed(_INCOMPLETE)
    body = f"{lens.rstrip('。')}。{picture}"
    sound = shot.text(_SOUND)
    if sound and sound != _NONE:
        body += f" 音效：{sound}"
    return body


__all__ = ["TestPrompt", "build_test_prompt"]
