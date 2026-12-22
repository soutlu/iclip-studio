from __future__ import annotations

import statistics
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Final, Literal

Orientation = Literal["portrait", "landscape"]

BASELINE_SAMPLE_LIMIT: Final = 20
"""算账号平时的播放时最多取同频道此前最近的多少条。"""

BASELINE_MIN_SAMPLES: Final = 10
"""同频道此前满多少条才算得出账号平时的播放。"""

HIT_MIN_MULTIPLE: Final = 5
HIT_MIN_VIEWS: Final = 10_000
HIT_MIN_VIEWS_WITHOUT_MULTIPLE: Final = 100_000


@dataclass(frozen=True, slots=True)
class Scope:
    user_name: str | None = None
    since: datetime | None = None
    until: datetime | None = None
    orientation: Orientation | None = None
    q: str | None = None


@dataclass(frozen=True, slots=True)
class WholeFilmScope:
    user_name: str | None = None
    since: datetime | None = None
    until: datetime | None = None
    q: str | None = None


@dataclass(frozen=True, slots=True)
class VideoCursor:
    at: datetime
    video_id: uuid.UUID


def views_multiple(views: int, earlier_views: Sequence[int]) -> float | None:
    """播放是账号平时的多少倍；``earlier_views`` 是同频道此前最近各条的播放，取中位数作账号平时。

    不满 ``BASELINE_MIN_SAMPLES`` 条或中位数为 0 时算不出，返回 None。"""

    if len(earlier_views) < BASELINE_MIN_SAMPLES:
        return None
    baseline = statistics.median(earlier_views)
    return None if baseline == 0 else views / baseline


def is_hit(views: int, multiple: float | None) -> bool:
    """播放数据是否达到爆款素材的标准；没有倍数的只看播放，门槛更高。"""

    if multiple is None:
        return views >= HIT_MIN_VIEWS_WITHOUT_MULTIPLE
    return multiple >= HIT_MIN_MULTIPLE and views >= HIT_MIN_VIEWS


__all__ = [
    "BASELINE_MIN_SAMPLES",
    "BASELINE_SAMPLE_LIMIT",
    "HIT_MIN_MULTIPLE",
    "HIT_MIN_VIEWS",
    "HIT_MIN_VIEWS_WITHOUT_MULTIPLE",
    "Orientation",
    "Scope",
    "VideoCursor",
    "WholeFilmScope",
    "is_hit",
    "views_multiple",
]
