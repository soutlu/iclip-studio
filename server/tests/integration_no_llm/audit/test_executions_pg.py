from __future__ import annotations

import uuid
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.audit.executions import SortValue, decode_execution_cursor
from iclip.domains.audit.models import ExecutionSort, Scope, SortOrder
from iclip.domains.audit.schemas import AuditExecutionsOut, ExecutionOut
from iclip.domains.audit.service import AuditService
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_PENDING,
    STATUS_SUBMITTED,
    STATUS_SUBMITTING,
)
from tests.helpers.audit import FreshReports, Plant
from tests.helpers.pg import reset_database

BASE = datetime.now(UTC).replace(microsecond=0)
SARA = "Sara.Hong"
DEREK = "Derek.Lam"
EVA = "Eva.Lin"


def ago(**delta: float) -> datetime:
    return BASE - timedelta(**delta)


SINCE = ago(days=2)


def by_id(page: AuditExecutionsOut) -> dict[uuid.UUID, ExecutionOut]:
    return {item.conversation_id: item for item in page.items}


async def delivered(
    plant: Plant, owner: uuid.UUID, *, at: datetime, tokens: int, run_by: str | None = None
) -> uuid.UUID:
    conversation_id = await plant.conversation(owner, at=at)
    if run_by is not None:
        await plant.turn(conversation_id, user_name=run_by, started_at=at, ended_at=at)
    await plant.video(
        conversation_id,
        owner=owner,
        shot=1,
        created_at=at,
        finished_at=at + timedelta(minutes=5),
    )
    await plant.usage(conversation_id, tokens=tokens, at=at + timedelta(minutes=6))
    return conversation_id


async def plant_sortable(
    engine: AsyncEngine,
) -> dict[ExecutionSort, dict[uuid.UUID, SortValue | None]]:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user(SARA)
        created = [ago(hours=10 - index) for index in range(6)]
        e1, e2, e3, e4, e5, e6 = [await plant.conversation(sara, at=at) for at in created]

        async def take(
            conversation_id: uuid.UUID,
            shot: int,
            start: datetime,
            minutes: float,
            status: str = STATUS_COMPLETED,
        ) -> None:
            await plant.video(
                conversation_id,
                owner=sara,
                shot=shot,
                status=status,
                created_at=start,
                finished_at=start + timedelta(minutes=minutes),
            )

        await take(e1, 1, created[0], 10)
        await take(e2, 1, created[1], 1, STATUS_FAILED)
        await take(e2, 1, created[1] + timedelta(minutes=2), 20)
        await take(e2, 1, created[1] + timedelta(minutes=3), 10)
        await take(e4, 1, created[3], 5)
        await take(e4, 2, created[3], 1, STATUS_FAILED)
        await take(e4, 2, created[3] + timedelta(minutes=1), 2)
        await take(e6, 1, created[5], 1, STATUS_FAILED)
        # e1 runs 3 of its 10 video minutes and e2 runs 10 before a delivery at +22; e4 never runs.
        for conversation_id, at, length in (
            (e1, created[0], 3),
            (e2, created[1], 10),
            (e3, created[2], 1),
            (e5, created[4], 1),
        ):
            start = at + timedelta(minutes=1)
            await plant.turn(
                conversation_id,
                user_name=SARA,
                started_at=start,
                ended_at=start + timedelta(minutes=length),
            )
        for conversation_id, tokens in ((e1, 500), (e2, 100), (e3, 300), (e6, 200)):
            await plant.usage(conversation_id, tokens=tokens, at=BASE - timedelta(hours=1))

    return {
        "start": dict(zip((e1, e2, e3, e4, e5, e6), created, strict=True)),
        "retries": {e1: 1.0, e2: 2.0, e3: None, e4: 1.0, e5: None, e6: None},
        "cycle": {e1: 180.0, e2: 600.0, e3: None, e4: None, e5: None, e6: None},
        "tokens": {e1: 500, e2: 100, e3: 300, e4: 0, e5: 0, e6: 200},
    }


def expected_order(keys: Mapping[uuid.UUID, SortValue | None], order: SortOrder) -> list[uuid.UUID]:
    descending = order == "desc"
    present = sorted(
        (key for key, value in keys.items() if value is not None),
        key=lambda key: (keys[key], key),
        reverse=descending,
    )
    blank = sorted((key for key, value in keys.items() if value is None), reverse=descending)
    return present + blank


async def read_all(
    service: AuditService, *, sort: ExecutionSort, order: SortOrder, limit: int
) -> list[AuditExecutionsOut]:
    pages = [await service.executions(since=SINCE, sort=sort, order=order, limit=limit)]
    while pages[-1].next_cursor is not None:
        pages.append(
            await service.executions(
                since=SINCE, sort=sort, order=order, limit=limit, cursor=pages[-1].next_cursor
            )
        )
        assert len(pages) <= 10, "翻页停不下来"
    return pages


async def test_every_sort_and_order_pages_without_gaps_and_matches_row_details(
    engine: AsyncEngine, service: AuditService
) -> None:
    all_keys = await plant_sortable(engine)
    rows = by_id(await service.executions(since=SINCE, limit=10))
    for conversation_id, row in rows.items():
        cycle = row.metrics.active_cycle_seconds
        retries = all_keys["retries"][conversation_id]
        assert row.metrics.attempts_per_shot == retries
        if retries is None:
            assert row.shots == []
        else:
            assert sum(shot.attempts for shot in row.shots) / len(row.shots) == retries
        assert (None if cycle is None else cycle.avg) == all_keys["cycle"][conversation_id]
        assert row.metrics.usage.total_tokens == all_keys["tokens"][conversation_id]
        assert row.created_at == all_keys["start"][conversation_id]

    page_sizes = {2: [2, 2, 2, 0], 3: [3, 3, 0], 4: [4, 2]}
    sorts: tuple[ExecutionSort, ...] = ("start", "retries", "cycle", "tokens")
    orders: tuple[SortOrder, ...] = ("asc", "desc")
    for sort in sorts:
        keys = all_keys[sort]
        for order in orders:
            expected = expected_order(keys, order)
            for limit, sizes in page_sizes.items():
                pages = await read_all(service, sort=sort, order=order, limit=limit)
                seen = [item.conversation_id for page in pages for item in page.items]
                assert seen == expected, (sort, order, limit)
                assert all(page.total == 6 for page in pages)
                assert [len(page.items) for page in pages] == sizes


async def test_attribution_successful_takes_only_and_draft_to_1080p_rules(
    engine: AsyncEngine, reports: FreshReports, service: AuditService
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara, derek = await plant.user(SARA), await plant.user(DEREK)

        # Latest run else latest video owner
        a = await plant.conversation(sara, at=ago(hours=6))
        for owner, shot, hours in ((derek, 1, 5), (sara, 2, 4)):
            await plant.video(
                a,
                owner=owner,
                shot=shot,
                created_at=ago(hours=hours),
                finished_at=ago(hours=hours) + timedelta(minutes=5),
            )
        b = await plant.conversation(sara, at=ago(hours=6))
        for name, hours in ((DEREK, 3), (EVA, 2)):
            await plant.turn(b, user_name=name, started_at=ago(hours=hours), ended_at=None)
        await plant.video(
            b,
            owner=sara,
            shot=1,
            created_at=ago(hours=1),
            finished_at=ago(hours=1) + timedelta(minutes=5),
        )
        await plant.usage(b, tokens=700, at=ago(minutes=30))

        # Only completed takes count as shots/attempts
        mixed = await plant.conversation(sara, at=ago(hours=5))
        for shot, statuses in (
            (
                1,
                (
                    STATUS_FAILED,
                    STATUS_PENDING,
                    STATUS_COMPLETED,
                    STATUS_SUBMITTING,
                    STATUS_SUBMITTED,
                ),
            ),
            (2, (STATUS_FAILED, STATUS_FAILED, STATUS_SUBMITTED)),
        ):
            for minute, status in enumerate(statuses):
                at = ago(hours=4) + timedelta(minutes=10 * shot + minute)
                await plant.video(
                    mixed,
                    owner=sara,
                    shot=shot,
                    status=status,
                    created_at=at,
                    finished_at=at if status in (STATUS_COMPLETED, STATUS_FAILED) else None,
                )

    rows = by_id(await service.executions(since=SINCE))
    people = await reports.by_user(Scope(since=SINCE))
    assert (rows[a].user_name, rows[b].user_name) == (SARA, EVA)
    assert (people[DEREK].completed_videos, people[DEREK].delivered_conversations) == (1, 0)
    assert (people[SARA].completed_videos, people[SARA].delivered_conversations) == (3, 2)
    assert people[EVA].delivered_conversations == 1
    assert [people[name].usage.total_tokens for name in (EVA, DEREK, SARA)] == [700, 0, 0]
    assert [(s.shot, s.attempts, s.one_take) for s in rows[mixed].shots] == [(1, 1, True)]
    assert (
        rows[mixed].metrics.shots,
        rows[mixed].metrics.attempts,
        rows[mixed].metrics.one_take_shots,
    ) == (1, 1, 1)


async def test_drafts_are_takes_but_count_neither_as_attempts_nor_in_the_effective_rate(
    engine: AsyncEngine, service: AuditService, reports: FreshReports
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user(SARA)
        conversation_id = await plant.conversation(sara, at=ago(hours=5))
        at = ago(hours=4)
        redone, draft = [
            await plant.video(
                conversation_id,
                owner=sara,
                shot=shot,
                created_at=at,
                finished_at=at,
                duration_ms=5000,
                draft=True,
            )
            for shot in (3, 1)
        ]
        later = at + timedelta(minutes=5)
        full = await plant.video(
            conversation_id,
            owner=sara,
            shot=1,
            created_at=later,
            finished_at=later,
            duration_ms=5000,
            draft_of=draft,
        )
        for job in (redone, full):
            await plant.download(job, user_id=sara)
        retried = await plant.conversation(sara, at=ago(hours=5))
        retakes = [
            await plant.video(retried, owner=sara, shot=2, created_at=take_at, finished_at=take_at)
            for take_at in (at + timedelta(minutes=10), at + timedelta(minutes=20))
        ]
        await plant.download(retakes[-1], user_id=sara)

    rows = by_id(await service.executions(since=SINCE))
    overall = await reports.overall(Scope(since=SINCE))
    # 出片条数含样片；次数与有效率只看 1080p，只出过样片的镜 3 不计入，样片被下载也不算。
    drafted = rows[conversation_id]
    assert [(s.shot, s.attempts, s.one_take) for s in drafted.shots] == [(1, 1, True)]
    assert (
        drafted.metrics.completed_videos,
        drafted.metrics.downloaded_videos,
        drafted.metrics.effective_rate,
        drafted.metrics.rated_videos,
    ) == (3, 1, 1.0, 1)
    # 同一镜成功两条、只下载其中一条，按条算是 1 / 2。
    assert [(s.shot, s.attempts, s.one_take) for s in rows[retried].shots] == [(2, 2, False)]
    assert (rows[retried].metrics.downloaded_videos, rows[retried].metrics.effective_rate) == (
        1,
        0.5,
    )
    assert (overall.shots, overall.attempts, overall.one_take_shots) == (2, 3, 1)
    assert (overall.completed_videos, overall.downloaded_videos, overall.length_seconds) == (
        5,
        2,
        15.0,
    )


async def test_a_1080p_made_in_a_fork_from_an_inherited_draft_is_one_attempt_of_the_fork(
    engine: AsyncEngine, service: AuditService
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user(SARA)
        original = await plant.conversation(sara, at=ago(hours=5))
        at = ago(hours=4)
        draft = await plant.video(
            original, owner=sara, shot=1, created_at=at, finished_at=at, draft=True
        )
        fork = await plant.conversation(sara, at=ago(hours=3), forked_from=original)
        later = ago(hours=2)
        await plant.video(
            fork, owner=sara, shot=1, created_at=later, finished_at=later, draft_of=draft
        )

    rows = by_id(await service.executions(since=SINCE))
    assert [(s.shot, s.attempts, s.one_take) for s in rows[fork].shots] == [(1, 1, True)]
    assert rows[original].shots == []


async def test_spend_baseline_is_off_without_delivery_and_window_wide_with_delivery(
    engine: AsyncEngine, service: AuditService
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara, derek = await plant.user(SARA), await plant.user(DEREK)
        chat = await plant.conversation(sara, at=ago(hours=3))
        await plant.turn(chat, user_name=SARA, started_at=ago(hours=3), ended_at=ago(hours=2))
        await plant.usage(chat, tokens=10_000_000, at=ago(hours=2))

    no_delivery = await service.executions(since=SINCE)
    assert no_delivery.thresholds.spend_tokens is None
    assert [row.anomalies for row in no_delivery.items] == [[]]

    async with engine.begin() as conn:
        await reset_database(conn)
        plant = Plant(conn)
        sara, derek = await plant.user(SARA), await plant.user(DEREK)
        big = await delivered(plant, sara, at=ago(hours=6), tokens=1000)
        for hours in (7, 8, 9):
            await delivered(plant, derek, at=ago(hours=hours), tokens=100)

    everyone = await service.executions(since=SINCE)
    only_sara = await service.executions(since=SINCE, user_name=SARA)
    assert everyone.thresholds.spend_tokens == only_sara.thresholds.spend_tokens == 975
    assert everyone.thresholds.spend_times == 3
    assert {row.conversation_id for row in everyone.items if row.anomalies} == {big}
    assert [(row.conversation_id, row.anomalies) for row in only_sara.items] == [(big, ["spend"])]
    assert (everyone.total, everyone.flagged, only_sara.total, only_sara.flagged) == (4, 1, 1, 1)


async def test_retry_stuck_task_stuck_and_anomaly_order(
    engine: AsyncEngine, service: AuditService
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user(SARA)
        await plant.user(DEREK)

        # Retry & stuck thresholds
        retried, twice, failed_thrice, stuck, fresh, other = [
            await plant.conversation(sara, at=ago(hours=10 - index)) for index in range(6)
        ]
        for conversation_id, statuses in (
            (retried, (STATUS_COMPLETED,) * 3),
            (twice, (STATUS_COMPLETED,) * 2),
            (failed_thrice, (STATUS_FAILED,) * 3 + (STATUS_COMPLETED,)),
        ):
            for index, status in enumerate(statuses):
                at = ago(hours=4, minutes=-index)
                await plant.video(
                    conversation_id,
                    owner=sara,
                    shot=2,
                    status=status,
                    created_at=at,
                    finished_at=at,
                )
        await plant.video(
            twice, owner=sara, shot=1, created_at=ago(hours=4), finished_at=ago(hours=3)
        )
        await plant.video(
            stuck,
            owner=sara,
            shot=1,
            status=STATUS_SUBMITTED,
            created_at=ago(hours=2),
            submitted_at=ago(hours=2),
        )
        await plant.video(
            fresh,
            owner=sara,
            shot=1,
            status=STATUS_SUBMITTED,
            created_at=ago(minutes=30),
            submitted_at=ago(minutes=30),
        )
        for status in (STATUS_SUBMITTING, STATUS_PENDING):
            await plant.video(
                other,
                owner=sara,
                shot=1,
                status=status,
                created_at=ago(hours=5),
                submitted_at=ago(hours=5),
            )

        # Task-stuck thresholds
        t_stuck, t_delivered, t_two, t_idle = [
            await plant.task(sara, at=ago(days=10)) for _ in range(4)
        ]

        async def attempt(task_id: uuid.UUID, *, at: datetime, by: str = SARA) -> uuid.UUID:
            cid = await plant.conversation(sara, at=at, task_id=task_id)
            await plant.turn(cid, user_name=by, started_at=at, ended_at=at)
            return cid

        stuck_rows = [
            await attempt(t_stuck, at=ago(hours=5)),
            await attempt(t_stuck, at=ago(hours=4)),
            await attempt(t_stuck, at=ago(hours=3), by=DEREK),
        ]
        for hours in (5, 4, 3):
            await attempt(t_delivered, at=ago(hours=hours, minutes=10))
        earlier = await plant.conversation(sara, at=ago(days=5), task_id=t_delivered)
        await plant.video(
            earlier, owner=sara, shot=1, created_at=ago(days=5), finished_at=ago(days=5)
        )
        await attempt(t_two, at=ago(days=3))
        for hours in (5, 4):
            await attempt(t_two, at=ago(hours=hours, minutes=20))
        for hours in (5, 4):
            await attempt(t_idle, at=ago(hours=hours, minutes=30))
        await plant.conversation(sara, at=ago(hours=3), task_id=t_idle)

    page = await service.executions(since=SINCE, limit=100)
    rows = by_id(page)
    assert rows[retried].anomalies == ["retry"]
    assert rows[twice].anomalies == []
    assert rows[failed_thrice].anomalies == []
    assert rows[stuck].anomalies == ["stuck"]
    assert rows[fresh].anomalies == []
    assert rows[other].anomalies == []
    assert {r.conversation_id for r in page.items if "task_stuck" in r.anomalies} == set(stuck_rows)
    assert (
        page.thresholds.retry_at_least,
        page.thresholds.stuck_hours,
        page.thresholds.task_conversations,
    ) == (3, 1, 3)
    only_derek = await service.executions(since=SINCE, user_name=DEREK, limit=100)
    assert by_id(only_derek)[stuck_rows[2]].anomalies == ["task_stuck"]

    # Fixed anomaly order & totals across pages
    async with engine.begin() as conn:
        await reset_database(conn)
        plant = Plant(conn)
        sara = await plant.user(SARA)
        task_id = await plant.task(sara, at=ago(days=10))
        ord_retried = await plant.conversation(sara, at=ago(hours=21))
        for index in range(3):
            at = ago(hours=20, minutes=-index)
            await plant.video(ord_retried, owner=sara, shot=1, created_at=at, finished_at=at)
        ord_stalled = await plant.conversation(sara, at=ago(hours=20), task_id=task_id)
        for cid, tokens in ((ord_retried, 6000), (ord_stalled, 5000)):
            await plant.video(
                cid,
                owner=sara,
                shot=2,
                status=STATUS_SUBMITTED,
                created_at=ago(hours=18),
                submitted_at=ago(hours=18),
            )
            await plant.usage(cid, tokens=tokens, at=ago(hours=18))
        for hours in (17, 16):
            sibling = await plant.conversation(sara, at=ago(hours=hours), task_id=task_id)
            await plant.turn(sibling, user_name=SARA, started_at=ago(hours=hours), ended_at=None)
        for hours in range(6):
            await delivered(plant, sara, at=ago(hours=hours + 1), tokens=10)

    first = await service.executions(since=SINCE, sort="tokens", limit=2)
    assert [(row.conversation_id, row.anomalies) for row in first.items] == [
        (ord_retried, ["retry", "stuck", "spend"]),
        (ord_stalled, ["stuck", "spend", "task_stuck"]),
    ]
    assert (first.total, first.flagged) == (10, 4)
    assert first.thresholds.spend_tokens == pytest.approx((6000 + 5000 + 60) / 7 * 3)


async def test_execution_usage_sums_each_model_across_hours(
    engine: AsyncEngine, service: AuditService
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user(SARA)
        chat = await plant.conversation(sara, at=ago(hours=5))
        await plant.turn(chat, user_name=SARA, started_at=ago(hours=5), ended_at=ago(hours=4))
        for model, tokens, requests, hours in (
            ("m-a", 100, 1, 4),
            ("m-a", 30, 2, 2),
            ("m-b", 7, 4, 4),
        ):
            await plant.usage(
                chat, tokens=tokens, at=ago(hours=hours), model=model, requests=requests
            )

    page = await service.executions(since=SINCE, sort="tokens", limit=1)
    [row] = page.items
    assert [(u.model_name, u.usage.requests, u.usage.total_tokens) for u in row.usage] == [
        ("m-a", 3, 130),
        ("m-b", 4, 7),
    ]
    assert page.next_cursor is not None
    assert decode_execution_cursor(page.next_cursor, sort="tokens", order="desc").value == 137


async def test_usage_fetched_by_window_and_by_conversation_counts_each_hour_once(
    engine: AsyncEngine, service: AuditService
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user(SARA)
        chat = await plant.conversation(sara, at=ago(hours=10))
        await plant.video(
            chat, owner=sara, shot=1, created_at=ago(hours=10), finished_at=ago(hours=9)
        )
        for tokens, hours in ((100, 8), (30, 6), (7, 1)):
            await plant.usage(chat, tokens=tokens, at=ago(hours=hours))

    page = await service.executions(since=SINCE, until=ago(hours=4))
    [row] = page.items
    # 明细是这段对话的全量（含窗口之后的那一小时）；阈值只算窗口内的两小时。
    assert [(u.model_name, u.usage.requests, u.usage.total_tokens) for u in row.usage] == [
        ("m-a", 3, 137)
    ]
    assert row.metrics.usage.total_tokens == 137
    assert page.thresholds.spend_tokens == 130 * 3
