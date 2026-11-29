from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from itertools import pairwise
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from iclip.common.errors import ValidationFailed
from iclip.domains.audit.overview import (
    Cell,
    OverviewWindow,
    build_cells,
    fill_periods,
    period_starts,
    plan_window,
    trend,
)
from iclip.domains.audit.schemas import EMPTY_METRICS, MetricsOut, PeriodMetricsOut, SpreadOut

UTC_Z, SG, NY = ZoneInfo("UTC"), ZoneInfo("Asia/Singapore"), ZoneInfo("America/New_York")
FAR = datetime(2030, 1, 1, tzinfo=UTC)


def _mid(day: date, zone: ZoneInfo) -> datetime:
    return datetime.combine(day, time(), tzinfo=zone).astimezone(UTC)


def _m(**kw: Any) -> MetricsOut:
    if "users" in kw:
        kw["runs"] = kw["active_users"] = kw.pop("users")
    return EMPTY_METRICS.model_copy(update=kw)


def _spread(avg: float, count: int) -> SpreadOut:
    return SpreadOut(avg=avg, median=avg, p90=avg, count=count)


def _cells(w: OverviewWindow, days_back: dict[int, MetricsOut]) -> list[Cell]:
    first = w.lookback.astimezone(w.zone).date()
    n = ((w.until - timedelta(microseconds=1)).astimezone(w.zone).date() - first).days + 1
    rows = [
        PeriodMetricsOut(
            period_start=_mid(first + timedelta(days=i), w.zone),
            metrics=days_back.get(n - 1 - i, EMPTY_METRICS),
        )
        for i in range(n)
    ]
    return build_cells(rows, {}, until=w.until)


def _week(zone: ZoneInfo = UTC_Z) -> OverviewWindow:
    return plan_window(
        since=_mid(date(2026, 9, 1), zone), until=_mid(date(2026, 9, 8), zone), zone=zone, now=FAR
    )


def test_window_planning_axes_and_trend_widening() -> None:
    s0 = _mid(date(2026, 9, 1), SG)
    for until, bucket, days in (
        (_mid(date(2026, 9, 3), SG), "hour", 2),
        (_mid(date(2026, 9, 3), SG) + timedelta(microseconds=1), "day", 3),
        (_mid(date(2026, 12, 30), SG), "day", 120),
        (_mid(date(2026, 12, 31), SG), "week", 121),
    ):
        w = plan_window(since=s0, until=until, zone=SG, now=FAR)
        assert (w.bucket, w.days) == (bucket, days)

    late = datetime(2026, 9, 1, 23, tzinfo=SG).astimezone(UTC)
    assert plan_window(since=late, until=late + timedelta(hours=2), zone=SG, now=FAR).days == 2
    dst_s = _mid(date(2026, 11, 2), NY)
    dst = plan_window(since=dst_s, until=_mid(date(2026, 11, 9), NY), zone=NY, now=FAR)
    assert (dst.days, dst.previous_since, dst_s - dst.previous_since) == (
        7,
        _mid(date(2026, 10, 26), NY),
        timedelta(days=7, hours=1),
    )

    now, s = datetime(2026, 9, 15, 10, 30, tzinfo=UTC), datetime(2026, 9, 15, tzinfo=UTC)
    assert (
        plan_window(since=s, until=None, zone=UTC_Z, now=now).until
        == plan_window(since=s, until=now + timedelta(days=1), zone=UTC_Z, now=now).until
        == now
    )
    assert _week(SG).lookback == _mid(date(2026, 7, 3), SG)
    assert plan_window(
        since=s0, until=_mid(date(2026, 12, 10), SG), zone=SG, now=FAR
    ).lookback == _mid(date(2026, 5, 24), SG)

    y = _mid(date(2025, 1, 1), UTC_Z)
    assert plan_window(since=y, until=y + timedelta(days=366), zone=UTC_Z, now=FAR).days == 366
    with pytest.raises(ValidationFailed, match="366"):
        plan_window(since=y, until=y + timedelta(days=367), zone=UTC_Z, now=FAR)
    for bad_s, bad_u, bad_now in ((y, y, FAR), (FAR, None, y)):
        with pytest.raises(ValidationFailed, match="since"):
            plan_window(since=bad_s, until=bad_u, zone=UTC_Z, now=bad_now)

    dst_starts = period_starts(
        plan_window(
            since=_mid(date(2026, 10, 30), NY), until=_mid(date(2026, 11, 3), NY), zone=NY, now=FAR
        )
    )
    assert dst_starts[3] - dst_starts[2] == timedelta(hours=25)
    ws = datetime(2026, 3, 4, 9, tzinfo=SG).astimezone(UTC)
    wk_starts = period_starts(
        plan_window(since=ws, until=ws + timedelta(days=130), zone=SG, now=FAR)
    )
    assert wk_starts[0] == _mid(date(2026, 3, 2), SG) and all(
        b - a == timedelta(days=7) for a, b in pairwise(wk_starts)
    )
    sg_starts = period_starts(_week(SG))
    with pytest.raises(ValueError, match="早于"):
        fill_periods(sg_starts, {sg_starts[0] - timedelta(days=1): 1})

    w = _week()
    sparse = trend(
        _cells(
            w,
            {
                0: _m(users=1, delivered_tasks=3),
                8: _m(users=1, delivered_tasks=1),
                9: _m(users=1, delivered_tasks=2),
            },
        ),
        w,
    )[-1].ma7
    assert (
        sparse is not None
        and sparse.deliveries is not None
        and (sparse.deliveries.since, sparse.deliveries.value) == (w.since - timedelta(days=3), 2)
    )

    mixed = trend(
        _cells(
            w,
            {
                b: _m(users=1, shots=2, attempts=4, one_take_shots=1, effective_shots=1)
                for b in range(7)
            }
            | {
                10: _m(shots=20, attempts=20, one_take_shots=20, effective_shots=10),
                5: _m(
                    users=1, active_cycle_seconds=_spread(100, 6), upstream_seconds=_spread(50, 30)
                ),
                2: _m(users=1, active_cycle_seconds=_spread(200, 4)),
            },
        ),
        w,
    )[-1].ma7
    assert mixed is not None and mixed.attempts_per_shot.since == w.since - timedelta(days=4)
    assert mixed.attempts_per_shot.value == pytest.approx((5 * 4 + 20) / 30)
    assert mixed.one_take_rate.value == pytest.approx(
        (5 + 20) / 30
    ) and mixed.effective_rate.value == pytest.approx((5 + 10) / 30)
    assert (
        mixed.active_cycle_seconds.since,
        mixed.upstream_seconds.since,
        mixed.upstream_seconds.value,
    ) == (w.since, w.since, 50)
    assert mixed.active_cycle_seconds.value == pytest.approx((100 * 6 + 200 * 4) / 10)

    capped = trend(_cells(w, {0: _m(shots=1, attempts=2)}), w)[-1].ma30
    assert capped is not None and capped.deliveries is not None
    assert (
        capped.deliveries.since,
        capped.deliveries.value,
        capped.attempts_per_shot.value,
        capped.upstream_seconds.value,
    ) == (w.lookback, None, 2, None)

    since = _mid(date(2026, 9, 1), UTC_Z) + timedelta(hours=9)
    hw = plan_window(since=since, until=since + timedelta(days=4), zone=UTC_Z, now=FAR)
    whole, clipped = _m(users=1, delivered_tasks=5), _m(delivered_tasks=1)
    series = trend(_cells(hw, {b: whole for b in range(5)}), hw, head_metrics=clipped)
    assert (
        series[0].metrics == clipped
        and series[0].inactive
        and all(p.metrics == whole for p in series[1:])
    )
    assert (
        series[0].ma7 is not None
        and series[0].ma7.deliveries is not None
        and series[0].ma7.deliveries.value == 5
    )
