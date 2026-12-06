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


S0 = _mid(date(2026, 9, 1), SG)
YEAR_START = _mid(date(2025, 1, 1), UTC_Z)


@pytest.mark.parametrize(
    ("until", "bucket", "days"),
    [
        pytest.param(_mid(date(2026, 9, 3), SG), "hour", 2, id="two-days-hourly"),
        pytest.param(
            _mid(date(2026, 9, 3), SG) + timedelta(microseconds=1), "day", 3, id="three-days-daily"
        ),
        pytest.param(_mid(date(2026, 12, 30), SG), "day", 120, id="120-days-daily"),
        pytest.param(_mid(date(2026, 12, 31), SG), "week", 121, id="121-days-weekly"),
    ],
)
def test_bucket_follows_calendar_days_spanned_in_the_timezone(
    until: datetime, bucket: str, days: int
) -> None:
    w = plan_window(since=S0, until=until, zone=SG, now=FAR)

    assert (w.bucket, w.days) == (bucket, days)


def test_a_short_window_straddling_local_midnight_spans_two_days() -> None:
    late = datetime(2026, 9, 1, 23, tzinfo=SG).astimezone(UTC)

    assert plan_window(since=late, until=late + timedelta(hours=2), zone=SG, now=FAR).days == 2


def test_previous_period_keeps_local_wall_clock_across_dst() -> None:
    dst_s = _mid(date(2026, 11, 2), NY)

    dst = plan_window(since=dst_s, until=_mid(date(2026, 11, 9), NY), zone=NY, now=FAR)

    assert (dst.days, dst.previous_since, dst_s - dst.previous_since) == (
        7,
        _mid(date(2026, 10, 26), NY),
        timedelta(days=7, hours=1),
    )


def test_until_is_capped_at_now() -> None:
    now, s = datetime(2026, 9, 15, 10, 30, tzinfo=UTC), datetime(2026, 9, 15, tzinfo=UTC)

    assert (
        plan_window(since=s, until=None, zone=UTC_Z, now=now).until
        == plan_window(since=s, until=now + timedelta(days=1), zone=UTC_Z, now=now).until
        == now
    )


@pytest.mark.parametrize(
    ("until", "lookback"),
    [
        pytest.param(date(2026, 9, 8), date(2026, 7, 3), id="sixty-days-back"),
        pytest.param(date(2026, 12, 10), date(2026, 5, 24), id="previous-start"),
    ],
)
def test_lookback_is_the_earlier_of_previous_start_and_sixty_days_back(
    until: date, lookback: date
) -> None:
    w = plan_window(since=S0, until=_mid(until, SG), zone=SG, now=FAR)

    assert w.lookback == _mid(lookback, SG)


def test_a_span_of_366_days_is_accepted() -> None:
    w = plan_window(since=YEAR_START, until=YEAR_START + timedelta(days=366), zone=UTC_Z, now=FAR)

    assert w.days == 366


@pytest.mark.parametrize(
    ("since", "until", "now", "match"),
    [
        pytest.param(YEAR_START, YEAR_START + timedelta(days=367), FAR, "366", id="over-366-days"),
        pytest.param(YEAR_START, YEAR_START, FAR, "since", id="empty-window"),
        pytest.param(FAR, None, YEAR_START, "since", id="since-in-the-future"),
    ],
)
def test_span_over_366_days_and_inverted_windows_are_rejected(
    since: datetime, until: datetime | None, now: datetime, match: str
) -> None:
    with pytest.raises(ValidationFailed, match=match):
        plan_window(since=since, until=until, zone=UTC_Z, now=now)


def test_daily_axis_keeps_local_midnight_across_dst() -> None:
    dst_starts = period_starts(
        plan_window(
            since=_mid(date(2026, 10, 30), NY), until=_mid(date(2026, 11, 3), NY), zone=NY, now=FAR
        )
    )

    assert dst_starts[3] - dst_starts[2] == timedelta(hours=25)


def test_weekly_axis_starts_on_the_local_monday() -> None:
    ws = datetime(2026, 3, 4, 9, tzinfo=SG).astimezone(UTC)

    wk_starts = period_starts(
        plan_window(since=ws, until=ws + timedelta(days=130), zone=SG, now=FAR)
    )

    assert wk_starts[0] == _mid(date(2026, 3, 2), SG) and all(
        b - a == timedelta(days=7) for a, b in pairwise(wk_starts)
    )


def test_fill_periods_refuses_counts_before_the_first_period() -> None:
    sg_starts = period_starts(_week(SG))

    with pytest.raises(ValueError, match="早于"):
        fill_periods(sg_starts, {sg_starts[0] - timedelta(days=1): 1})


def test_fewer_than_three_active_days_widen_the_window_day_by_day() -> None:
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


def test_sample_groups_widen_on_their_own_until_they_have_enough() -> None:
    w = _week()

    mixed = trend(
        _cells(
            w,
            {
                b: _m(
                    users=1,
                    shots=2,
                    attempts=4,
                    one_take_shots=1,
                    completed_videos=5,
                    rated_videos=3,
                    downloaded_videos=1,
                )
                for b in range(7)
            }
            | {
                10: _m(
                    shots=20,
                    attempts=20,
                    one_take_shots=20,
                    completed_videos=5,
                    rated_videos=5,
                    downloaded_videos=5,
                ),
                12: _m(completed_videos=10, rated_videos=10),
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
    assert mixed.one_take_rate.value == pytest.approx((5 + 20) / 30)
    # 有效率按参与有效率的条数补窗：7 天 21 条、往前补到 10 天前 26 条仍不足 30，再补到 12 天前。
    assert mixed.effective_rate.since == w.since - timedelta(days=6)
    assert mixed.effective_rate.value == pytest.approx((7 + 5 + 0) / (21 + 5 + 10))
    assert (
        mixed.active_cycle_seconds.since,
        mixed.upstream_seconds.since,
        mixed.upstream_seconds.value,
    ) == (w.since, w.since, 50)
    assert mixed.active_cycle_seconds.value == pytest.approx((100 * 6 + 200 * 4) / 10)


def test_widening_stops_at_lookback_and_reports_it() -> None:
    w = _week()

    capped = trend(_cells(w, {0: _m(shots=1, attempts=2)}), w)[-1].ma30

    assert capped is not None and capped.deliveries is not None
    assert (
        capped.deliveries.since,
        capped.deliveries.value,
        capped.attempts_per_shot.value,
        capped.upstream_seconds.value,
    ) == (w.lookback, None, 2, None)


def test_head_metrics_replace_only_the_first_period() -> None:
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
