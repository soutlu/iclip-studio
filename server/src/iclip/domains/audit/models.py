from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Literal

OverviewBucket = Literal["hour", "day", "week"]

ExecutionSort = Literal["start", "retries", "cycle", "tokens"]

SortOrder = Literal["asc", "desc"]

ExecutionAnomalyKind = Literal["retry", "stuck", "spend", "task_stuck"]


@dataclass(frozen=True, slots=True)
class Scope:
    """报表的筛选范围。

    ``same_style`` 为 ``None`` 时不按做同款筛；``True`` 只留做同款对话里的行；``False`` 只留
    其他行，没有对话的出片也算在内，两者相加等于不筛。
    """

    since: datetime
    until: datetime | None = None
    user_name: str | None = None
    same_style: bool | None = None


@dataclass(frozen=True, slots=True)
class PreviousPeriod:
    """环比用的上一期 ``[since, until)``，只看 ``as_of`` 以前发生的出片与下载。

    本期看到的是它结束到此刻为止的重试、出片和下载；上一期也只看它结束后同样久，两期才可比。
    """

    since: datetime
    until: datetime
    as_of: datetime


__all__ = [
    "ExecutionAnomalyKind",
    "ExecutionSort",
    "OverviewBucket",
    "PreviousPeriod",
    "Scope",
    "SortOrder",
]
