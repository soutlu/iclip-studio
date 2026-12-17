from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Final, Literal, get_args
from zoneinfo import ZoneInfo

PublicationStatus = Literal["publishing", "scheduled", "published", "failed"]

PUBLICATION_STATUSES: Final[frozenset[str]] = frozenset(get_args(PublicationStatus))

STATUS_PUBLISHING: Final = "publishing"
STATUS_SCHEDULED: Final = "scheduled"
STATUS_PUBLISHED: Final = "published"
STATUS_FAILED: Final = "failed"

LIVE_STATUSES: Final[frozenset[str]] = frozenset(
    {STATUS_PUBLISHING, STATUS_SCHEDULED, STATUS_PUBLISHED}
)
"""正在发布、已排期或已发布：这样的交付版本不能撤回，也不能再发起发布。"""

PLATFORM_TIKTOK: Final = "tiktok"

MAX_CAPTION_CHARS: Final = 2200

MIN_SCHEDULE_LEAD: Final = timedelta(minutes=15)
"""定时发布的时间至少要晚于当前这么久。"""

STRANDED_AFTER: Final = timedelta(minutes=20)
"""发布中、还没有帖子 id 的记录这么久没有更新，就是发布任务中断了。"""

SENDING_TIMEOUT: Final = timedelta(minutes=30)
"""立即发布的帖子从发出建帖请求起这么久还没有结果，就按结果不明收尾。"""

# 失败原因由界面原样显示。
FAILED_UNKNOWN: Final = (
    "发布请求已发出，但没有得到结果，不确定帖子是否已发出；请先到 TikTok 确认，再决定是否重新发布"
)
FAILED_POST_MISSING: Final = (
    "Buffer 中找不到这条帖子，不确定帖子是否已发出；请先到 TikTok 确认，再决定是否重新发布"
)
FAILED_SCHEDULE_DELETED: Final = "这条排期已在 Buffer 中被删除"
FAILED_DOWNLOAD: Final = "读取交付视频失败，帖子没有发出，可以重新发布"
FAILED_UPLOAD: Final = "视频上传到 Buffer 失败，帖子没有发出，可以重新发布"
FAILED_UNREACHABLE: Final = "没有连上 Buffer，帖子没有发出，可以重新发布"
FAILED_INTERRUPTED: Final = "上传中断，帖子没有发出，可以重新发布"
FAILED_QUEUE: Final = "没能排进发布队列，帖子没有发出，可以重新发布"
FAILED_NO_VIDEO: Final = "交付视频已不存在，帖子没有发出"


def failed_rejected(reason: str) -> str:
    """Buffer 明确拒绝建帖时的原因。"""

    return f"Buffer 未接受这条帖子：{reason}"


def failed_post_error(message: str | None) -> str:
    """帖子在 Buffer 的状态变成 error 时的原因。"""

    return "Buffer 发布这条帖子失败" if not message else f"Buffer 发布这条帖子失败：{message}"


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
    """一版交付的发布记录，一版最多一条。

    ``channel_id`` 是发布用的 Buffer 频道，人工录入的旧记录没有；``scheduled_at`` 是定时发布的时间；
    ``post_requested_at`` 是发出建帖请求之前记下的时刻，有它而没有 ``provider_post_id`` 说明建帖请求可能已经
    发出。``updated_at`` 每次写入都变，条件写回以它认定记录没被别人改过。
    """

    id: uuid.UUID
    delivery_id: uuid.UUID
    task_id: uuid.UUID
    platform: str
    account: str
    caption: str
    ai_generated: bool
    status: PublicationStatus
    channel_id: str | None
    provider_post_id: str | None
    external_url: str | None
    published_at: datetime | None
    scheduled_at: datetime | None
    post_requested_at: datetime | None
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
    "FAILED_DOWNLOAD",
    "FAILED_INTERRUPTED",
    "FAILED_NO_VIDEO",
    "FAILED_POST_MISSING",
    "FAILED_QUEUE",
    "FAILED_SCHEDULE_DELETED",
    "FAILED_UNKNOWN",
    "FAILED_UNREACHABLE",
    "FAILED_UPLOAD",
    "LIVE_STATUSES",
    "MAX_CAPTION_CHARS",
    "METRICS_REFRESH_DAYS",
    "METRICS_TIMEZONE",
    "METRIC_KEYS",
    "MIN_SCHEDULE_LEAD",
    "PLATFORM_TIKTOK",
    "PUBLICATION_STATUSES",
    "SENDING_TIMEOUT",
    "STATUS_FAILED",
    "STATUS_PUBLISHED",
    "STATUS_PUBLISHING",
    "STATUS_SCHEDULED",
    "STRANDED_AFTER",
    "DailyMetrics",
    "MetricKey",
    "MetricSnapshot",
    "MetricValues",
    "Publication",
    "PublicationStatus",
    "daily_series",
    "failed_post_error",
    "failed_rejected",
]
