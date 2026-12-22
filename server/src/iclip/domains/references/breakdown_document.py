from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Final

PICTURE: Final = "画面"

_TIMELINE: Final = "时间线"
_KEYFRAME: Final = "关键帧"

_SECTION: Final = re.compile(r"^#\s+(.+?)\s*$")
_HEADING: Final = re.compile(r"^#{1,6}\s")
_SHOT: Final = re.compile(r"^###\s*镜\s*\d+\s*·\s*(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*$")
_BLOCK: Final = re.compile(r"^\*\*(.+?)\*\*\s*[：:]\s*(.*)$")
_SECONDS: Final = re.compile(r"\d+(?:\.\d+)?")


@dataclass(frozen=True, slots=True)
class DocumentShot:
    """拆解「时间线」里的一镜：起止秒，与各栏（镜头语言、画面、音效……）的正文，一条一行。"""

    start: float
    end: float
    blocks: Mapping[str, Sequence[str]]

    def text(self, block: str) -> str:
        return "；".join(self.blocks.get(block, ()))

    @property
    def frame_at(self) -> float:
        """最能代表这一镜的时刻：拆解写的关键帧落在这一镜里就用它，否则取中点。"""

        found = _SECONDS.search(self.text(_KEYFRAME))
        if found is not None and self.start <= (at := float(found.group())) < self.end:
            return at
        return (self.start + self.end) / 2


def sections_of(document: str) -> Mapping[str, Sequence[str]]:
    """拆解各个一级标题下的正文行；同名标题只认第一个。"""

    sections: dict[str, list[str]] = {}
    current: list[str] | None = None
    for line in document.splitlines():
        heading = _SECTION.match(line)
        if heading is not None:
            name = heading.group(1)
            current = None if name in sections else sections.setdefault(name, [])
            continue
        if current is not None:
            current.append(line)
    return sections


def shots_of(document: str) -> tuple[DocumentShot, ...]:
    """拆解「时间线」里的各镜；正文改过、认不出镜头标题时为空。"""

    shots: list[tuple[float, float, dict[str, list[str]]]] = []
    block: list[str] | None = None
    for line in sections_of(document).get(_TIMELINE, ()):
        stripped = line.strip()
        shot = _SHOT.match(stripped)
        if shot is not None:
            shots.append((float(shot.group(1)), float(shot.group(2)), {}))
            block = None
            continue
        if _HEADING.match(stripped):
            block = None
            continue
        if not shots:
            continue
        labelled = _BLOCK.match(stripped)
        if labelled is not None:
            block = shots[-1][2].setdefault(labelled.group(1).strip(), [])
            stripped = labelled.group(2).strip()
        if block is None or not stripped:
            continue
        block.append(stripped.removeprefix("- ").strip())
    return tuple(DocumentShot(start=start, end=end, blocks=blocks) for start, end, blocks in shots)


__all__ = ["PICTURE", "DocumentShot", "sections_of", "shots_of"]
