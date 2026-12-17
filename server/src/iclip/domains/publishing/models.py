from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Final, Literal, get_args
from zoneinfo import ZoneInfo

PublicationStatus = Literal["publishing", "published", "failed"]

PUBLICATION_STATUSES: Final[frozenset[str]] = frozenset(get_args(PublicationStatus))

LIVE_STATUSES: Final[frozenset[str]] = frozenset({"publishing", "published"})
"""正在发布或已发布：这样的交付版本不能撤回。"""

MetricKey = Literal[
    "views",
    "reactions",
    "comments",
    "shares",
    "reach",
    "engagementRate",
    "totalTimeWatched",
    "averageTimeWatched",
]

METRIC_KEYS: Final[tuple[str, ...]] = get_args(MetricKey)

COUNT_METRICS: Final[frozenset[str]] = frozenset(
    {"views", "reactions", "comments", "shares", "reach"}
)
"""取整数的指标；其余是小数（互动率为百分数，观看总时长为分钟，平均观看时长为秒）。"""

ADDITIVE_METRICS: Final[tuple[str, ...]] = (
    "views",
    "reactions",
    "comments",
    "shares",
    "reach",
    "totalTimeWatched",
)
"""相邻两份快照相减才有意义的指标；互动率与平均观看时长不算新增。"""

METRICS_TIMEZONE: Final = ZoneInfo("Asia/Shanghai")
"""快照归到哪一天按这个时区算。"""

METRICS_REFRESH_DAYS: Final = 30
"""发布后这么多天内的帖子才定时读取数据。"""

MetricValues = Mapping[str, int | float]


@dataclass(frozen=True, slots=True)
class Publication:
    id: uuid.UUID
    delivery_id: uuid.UUID
    task_id: uuid.UUID
    platform: str
    account: str
    caption: str
    ai_generated: bool
    status: PublicationStatus
    provider_post_id: str | None
    external_url: str | None
    published_at: datetime | None
    error: str | None
    created_by: uuid.UUID
    created_at: datetime
    updated_at: datetime


@dataclass(frozen=True, slots=True)
class MetricSnapshot:
    """某一天的累计值；取不到的指标不在 ``values`` 里。"""

    day: date
    values: MetricValues
    captured_at: datetime


@dataclass(frozen=True, slots=True)
class DailyMetrics:
    """一天的累计值与较上一份快照的新增。``day`` 与 ``since``（上一份快照的日期，第一份为 None）是按北京时间
    归日的日期；``captured_at`` 是这份快照的读取时刻。"""

    day: date
    values: MetricValues
    added: MetricValues
    since: date | None
    captured_at: datetime


def _minus(current: int | float, previous: int | float) -> int | float:
    if isinstance(current, int) and isinstance(previous, int):
        return current - previous
    # 按十进制相减，免得出现 18.200000000000003
    return float(Decimal(str(current)) - Decimal(str(previous)))


def daily_series(snapshots: Sequence[MetricSnapshot]) -> tuple[DailyMetrics, ...]:
    """按日期升序给出每天的累计值与新增。第一份快照的新增就是它的累计值；某项在两份快照中任一边缺失时不算。"""

    ordered = sorted(snapshots, key=lambda snapshot: snapshot.day)
    series: list[DailyMetrics] = []
    previous: MetricSnapshot | None = None
    for snapshot in ordered:
        current = snapshot.values
        if previous is None:
            added = {key: current[key] for key in ADDITIVE_METRICS if key in current}
        else:
            before = previous.values
            added = {
                key: _minus(current[key], before[key])
                for key in ADDITIVE_METRICS
                if key in current and key in before
            }
        series.append(
            DailyMetrics(
                day=snapshot.day,
                values=current,
                added=added,
                since=None if previous is None else previous.day,
                captured_at=snapshot.captured_at,
            )
        )
        previous = snapshot
    return tuple(series)


__all__ = [
    "ADDITIVE_METRICS",
    "COUNT_METRICS",
    "LIVE_STATUSES",
    "METRICS_REFRESH_DAYS",
    "METRICS_TIMEZONE",
    "METRIC_KEYS",
    "PUBLICATION_STATUSES",
    "DailyMetrics",
    "MetricKey",
    "MetricSnapshot",
    "MetricValues",
    "Publication",
    "PublicationStatus",
    "daily_series",
]
