from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, time, timedelta

import pytest
from agent_runtime.harness.jobs import JobQueue
from agent_runtime.harness.step_store_pg import PgMediaStore, PgStepStore
from agent_runtime.harness.transcript.live import LiveConversations
from agent_runtime.harness.transcript.runner import ConversationRunner
from pydantic_ai.messages import ModelMessage
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.common.time import BUSINESS_TIMEZONE
from iclip.domains.audit.models import Scope
from iclip.domains.audit.reports_pg import PgAuditReports
from iclip.domains.audit.runtime_facts import RuntimeStats
from iclip.domains.audit.schemas import MetricsOut
from iclip.domains.audit.service import AuditService
from iclip.domains.generation.models import STATUS_COMPLETED, STATUS_FAILED
from tests.helpers.audit import EVER, FreshReports, Plant, audit_runtime_client
from tests.helpers.runtime import (
    AGENT_ID,
    build_runner,
    calls_tool,
    delegates,
    delegating_agent,
    drained,
    first_run_messages,
    make_runner,
    plant_interrupted,
    says,
    submit_text,
)

SARA = "Sara.Hong"
DEREK = "Derek.Lam"
EVA = "Eva.Lin"
IAN = "Ian.Wen"
FELIX = "Felix.Quan"
T0 = datetime(2026, 6, 1, 2, tzinfo=UTC)
DAY0 = date(2026, 8, 3)
WRITER = "shot-writer"


def minutes(count: float) -> datetime:
    return T0 + timedelta(minutes=count)


def local(day: date, hour: int = 0, minute: int = 0) -> datetime:
    return datetime.combine(day, time(hour, minute), tzinfo=BUSINESS_TIMEZONE).astimezone(UTC)


def delegating_runner(engine: AsyncEngine) -> tuple[ConversationRunner, PgStepStore, JobQueue]:
    step_store = PgStepStore(engine)
    live = LiveConversations()
    agent = delegating_agent(
        parent=delegates((WRITER, "写三个镜头")),
        children={WRITER: says("写好了")},
        step_store=step_store,
        live=live,
        media=PgMediaStore(engine),
    )
    return make_runner(
        engine, agents={AGENT_ID: agent}, step_store=step_store, live=live, context_limits={}
    )


def _boom() -> str:
    raise RuntimeError("工具炸了")


async def test_run_seconds_count_top_level_runs_that_reached_an_end(
    engine: AsyncEngine, reports: FreshReports
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        owner = await plant.user(SARA)
        delegated, failed, interrupted = [
            await plant.conversation(owner, at=datetime.now(UTC)) for _ in range(3)
        ]

    runner, step_store, queue = delegating_runner(engine)
    await submit_text(runner, queue, str(delegated), "给这条视频做分镜")
    await drained(queue, str(delegated))
    await runner.shutdown()

    failing, _, failing_queue = build_runner(
        engine, calls_tool("boom"), live=LiveConversations(), tools=[_boom]
    )
    await submit_text(failing, failing_queue, str(failed), "出图")
    await drained(failing_queue, str(failed))
    await failing.shutdown()

    messages: list[ModelMessage] = first_run_messages("agent-dead0001")
    await plant_interrupted(
        engine, step_store, queue, str(interrupted), run_id="agent-dead0001", messages=messages
    )

    async with engine.connect() as conn:
        events = (
            await conn.execute(
                text(
                    "SELECT r.parent_run_id IS NULL AS top, j.run_id IS NOT NULL AS registered,"
                    " array_agg(e.kind ORDER BY e.seq) FILTER (WHERE e.kind LIKE 'run_%') AS kinds"
                    " FROM agent_runtime.runs r"
                    " LEFT JOIN agent_runtime.agent_job_runs j ON j.run_id = r.run_id"
                    " JOIN agent_runtime.events e ON e.run_id = r.run_id"
                    " GROUP BY r.run_id, r.parent_run_id, j.run_id"
                )
            )
        ).all()
    assert sorted((row.top, row.registered, tuple(row.kinds)) for row in events) == [
        (False, False, ("run_started", "run_completed")),
        (True, True, ("run_started",)),
        (True, True, ("run_started", "run_completed")),
        (True, True, ("run_started", "run_failed")),
    ]

    overall = await reports.overall(Scope(since=EVER))
    assert overall.runs == 3 and overall.agent_run_seconds is not None
    assert overall.agent_run_seconds.count == 2


async def test_active_cycle_counts_only_agent_run_time(
    engine: AsyncEngine, reports: FreshReports, service: AuditService
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user(SARA)
        x, y, z, w = [await plant.conversation(sara, at=minutes(-5)) for _ in range(4)]
        for conversation_id in (x, y, z):
            await plant.turn(
                conversation_id,
                user_name=SARA,
                started_at=T0,
                ended_at=minutes(60 if conversation_id == z else 10),
            )
        # x: two runs 20 minutes apart; the video is generated inside the second run.
        await plant.turn(x, user_name=SARA, started_at=minutes(30), ended_at=minutes(40))
        await plant.video(
            x,
            owner=sara,
            shot=1,
            created_at=minutes(30.5),
            submitted_at=minutes(31),
            finished_at=minutes(40),
        )
        # y: the video overlaps the run and finishes after it; the later run is past delivery.
        await plant.video(y, owner=sara, shot=1, created_at=minutes(5), finished_at=minutes(25))
        await plant.turn(y, user_name=SARA, started_at=minutes(120), ended_at=minutes(130))
        # z: a failed take inside the run, then a video 20 minutes after the run ends.
        await plant.video(
            z,
            owner=sara,
            shot=1,
            status=STATUS_FAILED,
            created_at=minutes(5),
            finished_at=minutes(6),
        )
        await plant.video(z, owner=sara, shot=1, created_at=minutes(80), finished_at=minutes(90))
        prompt_id = await plant.prompt(z, user_name=SARA, at=minutes(95))
        await plant.run(prompt_id, started_at=minutes(95), ended_at=None)
        # w: delivered without any agent run, so it has no active-time sample.
        await plant.video(w, owner=sara, shot=1, created_at=minutes(0), finished_at=minutes(10))

    page = await service.executions(since=minutes(-10), limit=10)
    rows = {row.conversation_id: row.metrics for row in page.items}
    assert {
        k: v.active_cycle_seconds.avg if v.active_cycle_seconds else None for k, v in rows.items()
    } == {x: 1200, y: 600, z: 3600, w: None}
    assert {k: v.cycle_seconds.avg if v.cycle_seconds else None for k, v in rows.items()} == {
        x: 2400,
        y: 1500,
        z: 5400,
        w: 900,
    }

    overall = await reports.overall(Scope(since=EVER))
    assert overall.active_cycle_seconds is not None and overall.cycle_seconds is not None
    assert (overall.active_cycle_seconds.count, overall.active_cycle_seconds.median) == (3, 1200)
    assert overall.cycle_seconds.count == 4
    assert overall.agent_run_seconds is not None
    assert (overall.agent_run_seconds.count, overall.agent_run_seconds.avg) == (
        5,
        (600 + 600 + 600 + 600 + 3600) / 5,
    )
    assert overall.upstream_seconds is not None
    assert (overall.upstream_seconds.count, overall.upstream_seconds.avg) == (1, 540)
    assert (overall.runs, overall.active_users) == (6, 1)


async def test_length_counts_only_known_durations_and_discards_all_but_the_last_take(
    engine: AsyncEngine, reports: FreshReports, service: AuditService
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara, derek = await plant.user(SARA), await plant.user(DEREK)
        takes = await plant.conversation(sara, at=T0)
        unknown = await plant.conversation(derek, at=T0)
        await plant.video(
            takes, owner=sara, shot=1, created_at=T0, finished_at=minutes(10), duration_ms=5000
        )
        await plant.video(
            takes,
            owner=derek,
            shot=1,
            created_at=minutes(20),
            finished_at=minutes(30),
            duration_ms=6000,
        )
        await plant.video(
            takes, owner=sara, shot=2, created_at=minutes(35), finished_at=minutes(40)
        )
        await plant.video(
            takes,
            owner=sara,
            shot=2,
            status=STATUS_FAILED,
            created_at=minutes(45),
            finished_at=minutes(46),
            duration_ms=7000,
        )
        await plant.video(unknown, owner=derek, shot=1, created_at=T0, finished_at=minutes(15))

    by_user = await reports.by_user(Scope(since=EVER))
    by_conv = {
        row.conversation_id: row.metrics
        for row in (await service.executions(since=minutes(-1), limit=10)).items
    }
    assert lengths(await reports.overall(Scope(since=EVER))) == (2, 11.0, 6.0, 5.0)
    assert lengths(await reports.overall(Scope(since=minutes(25)))) == (1, 6.0, 6.0, 0.0)
    assert lengths(await reports.overall(Scope(since=EVER, until=minutes(25)))) == (
        1,
        5.0,
        0.0,
        5.0,
    )
    assert (lengths(by_user[SARA]), lengths(by_user[DEREK]), lengths(by_conv[unknown])) == (
        (1, 5.0, 0.0, 5.0),
        (1, 6.0, 6.0, 0.0),
        (0, 0.0, 0.0, 0.0),
    )


def lengths(found: MetricsOut) -> tuple[int, float, float, float]:
    return (
        found.length_videos,
        found.length_seconds,
        found.final_length_seconds,
        found.discarded_length_seconds,
    )


async def test_final_and_discarded_length_split_each_shot_of_a_conversation(
    engine: AsyncEngine, reports: FreshReports, service: AuditService
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user(SARA)
        retaken, drafted, replaced, loose = [
            await plant.conversation(sara, at=T0) for _ in range(4)
        ]

        async def take(
            conversation_id: uuid.UUID | None,
            shot: int | None,
            seconds: int,
            at: float,
            draft_of: uuid.UUID | None = None,
        ) -> uuid.UUID:
            return await plant.video(
                conversation_id,
                owner=sara,
                shot=shot,
                created_at=minutes(at),
                finished_at=minutes(at),
                duration_ms=seconds * 1000,
                draft_of=draft_of,
            )

        for at, seconds in ((1, 4), (2, 5), (3, 6)):
            await take(retaken, 1, seconds, at)
        draft = await take(drafted, 1, 5, 1)
        await take(drafted, 1, 5, 2, draft_of=draft)
        draft = await take(replaced, 1, 5, 1)
        await take(replaced, 1, 5, 2, draft_of=draft)
        await take(replaced, 1, 7, 3)
        await take(loose, None, 8, 1)
        await take(None, 1, 8, 1)

    by_conv = {
        row.conversation_id: row.metrics
        for row in (await service.executions(since=minutes(-1), limit=10)).items
    }
    assert [lengths(by_conv[c]) for c in (retaken, drafted, replaced, loose)] == [
        (3, 15.0, 6.0, 9.0),
        (2, 10.0, 5.0, 0.0),
        (3, 17.0, 7.0, 10.0),
        (1, 8.0, 0.0, 0.0),
    ]
    assert lengths(await reports.overall(Scope(since=EVER))) == (10, 58.0, 18.0, 19.0)


async def test_daily_overview_dedupes_deliveries_and_fetches_each_runtime_fact_once(
    engine: AsyncEngine,
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara, derek, eva = [await plant.user(name) for name in (SARA, DEREK, EVA)]
        tasks = [await plant.task(sara, at=T0) for _ in range(9)]
        deliveries: list[tuple[int, uuid.UUID | None]] = [
            (0, tasks[0]),
            (0, tasks[1]),
            (1, tasks[0]),
            (1, tasks[2]),
            (3, tasks[3]),
            (3, tasks[4]),
            (4, tasks[5]),
            (4, tasks[6]),
            (5, tasks[7]),
            (6, tasks[8]),
            (6, None),
        ]
        for day, task_id in deliveries:
            at = local(DAY0 + timedelta(days=day), 12)
            cid = await plant.conversation(sara, at=at, task_id=task_id)
            await plant.video(
                cid, owner=sara, shot=1, created_at=at, finished_at=at + timedelta(minutes=5)
            )
            await plant.usage(cid, tokens=100, at=at + timedelta(minutes=6))
        chat = await plant.conversation(sara, at=local(DAY0 - timedelta(days=7)))
        for day, name in [
            (0, SARA),
            (1, DEREK),
            (3, SARA),
            (3, EVA),
            (4, SARA),
            (5, SARA),
            (6, SARA),
        ]:
            at = local(DAY0 + timedelta(days=day), 9)
            await plant.turn(
                chat, user_name=name, started_at=at, ended_at=at + timedelta(minutes=2)
            )
        await plant.turn(
            chat,
            user_name=DEREK,
            started_at=local(DAY0 - timedelta(days=3), 9),
            ended_at=local(DAY0 - timedelta(days=3), 10),
        )
        retried = await plant.conversation(
            eva,
            at=local(DAY0, 8),
            task_id=tasks[3],
            title="重试最多",
            deleted_at=local(DAY0 + timedelta(days=5)),
        )
        latest = await plant.conversation(
            derek, at=local(DAY0, 8), task_id=tasks[5], title="最近重试"
        )
        fewer = await plant.conversation(
            sara, at=local(DAY0, 8), task_id=tasks[7], title="试了两次"
        )
        failed_only = await plant.conversation(sara, at=local(DAY0, 8), title="只失败过")
        for cid, owner, shot, first_at, outcomes in (
            (retried, eva, 1, local(DAY0 + timedelta(days=3), 14), (True, True, True)),
            (latest, derek, 2, local(DAY0 + timedelta(days=4), 14), (False, True, True, True)),
            (fewer, sara, 1, local(DAY0 + timedelta(days=5), 14), (False,) * 3 + (True,) * 2),
            (failed_only, sara, 1, local(DAY0 + timedelta(days=6), 14), (False,) * 4),
        ):
            for idx, ok in enumerate(outcomes):
                at = first_at + timedelta(minutes=10 * idx)
                await plant.video(
                    cid,
                    owner=owner,
                    shot=shot,
                    status=STATUS_COMPLETED if ok else STATUS_FAILED,
                    created_at=at,
                    finished_at=at + timedelta(minutes=1),
                )

    since, until = local(DAY0), local(DAY0 + timedelta(days=7))
    async with audit_runtime_client(engine) as client:
        svc = AuditService(PgAuditReports(engine, RuntimeStats(client)))
        overview = await svc.overview(since=since, until=until)
        assert client.stats_calls == {"prompts": 1, "usage": 1, "runs": 1, "sessions": 1}
        clipped = await svc.overview(since=local(DAY0, 6), until=until)

    assert overview.window.bucket == "day"
    assert (overview.window.previous_since, overview.window.previous_until) == (
        since - timedelta(days=7),
        since,
    )
    assert (
        overview.current.metrics.deliveries,
        overview.current.metrics.runs,
        overview.current.metrics.active_users,
        overview.current.active_days,
    ) == (10, 7, 3, 6)
    assert (overview.previous.metrics.runs, overview.previous.active_days) == (1, 1)
    assert [p.period_start for p in overview.series] == [
        local(DAY0 + timedelta(days=d)) for d in range(7)
    ]
    assert [p.inactive for p in overview.series] == [False, False, True, False, False, False, False]
    assert overview.series[3].metrics.active_users == 2
    assert sum(p.metrics.deliveries for p in overview.series) == 11
    ma7 = overview.series[-1].ma7
    assert ma7 is not None
    assert ma7.tokens_per_delivery.value == overview.current.metrics.tokens_per_delivery == 110
    assert ma7.deliveries is not None and ma7.deliveries.value == pytest.approx(11 / 6)
    assert [
        (s.conversation_id, s.shot, s.attempts, s.title, s.user_name) for s in overview.top_shots
    ] == [
        (latest, 2, 3, "最近重试", DEREK),
        (retried, 1, 3, "重试最多", EVA),
        (fewer, 1, 2, "试了两次", SARA),
    ]
    assert [(r.attempts, r.shots) for r in overview.attempt_distribution] == [
        (1, 11),
        (2, 1),
        (3, 2),
    ]
    assert clipped.series[0].period_start == local(DAY0) and len(clipped.top_shots) == 3


async def test_same_style_counts_only_conversations_opened_from_a_sample(
    service: AuditService, engine: AsyncEngine
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user(SARA)
        plain = await plant.conversation(sara, at=local(DAY0 - timedelta(days=10)))
        same = await plant.conversation(sara, at=local(DAY0, 8), same_as=plain)
        earlier = await plant.conversation(
            sara, at=local(DAY0 - timedelta(days=3), 8), same_as=plain
        )
        for cid, shot, at in (
            (same, 1, local(DAY0, 9)),
            (same, 1, local(DAY0, 10)),
            (same, 2, local(DAY0, 11)),
            (plain, 1, local(DAY0, 12)),
            (plain, 2, local(DAY0, 13)),
            (earlier, 1, local(DAY0 - timedelta(days=3), 9)),
        ):
            await plant.video(
                cid, owner=sara, shot=shot, created_at=at, finished_at=at + timedelta(minutes=5)
            )
        # 没有对话的出片归入其他出片。
        await plant.video(
            None, owner=sara, shot=None, created_at=local(DAY0, 14), finished_at=local(DAY0, 15)
        )

    overview = await service.overview(since=local(DAY0), until=local(DAY0 + timedelta(days=7)))

    def shots(found: MetricsOut) -> tuple[int, int, int, float | None, int]:
        return (
            found.completed_videos,
            found.shots,
            found.attempts,
            found.attempts_per_shot,
            found.one_take_shots,
        )

    assert shots(overview.same_style.current) == (3, 2, 3, 1.5, 1)
    assert shots(overview.same_style.others) == (3, 2, 2, 1.0, 2)
    assert shots(overview.current.metrics) == (6, 4, 5, 1.25, 3)
    assert shots(overview.same_style.previous) == (1, 1, 1, 1.0, 1)
    parts = (overview.same_style.current, overview.same_style.others)
    assert sum(part.completed_videos for part in parts) == overview.current.metrics.completed_videos
    assert sum(part.shots for part in parts) == overview.current.metrics.shots
    assert sum(part.attempts for part in parts) == overview.current.metrics.attempts


async def test_previous_period_ignores_what_happened_after_it_ended(
    service: AuditService, engine: AsyncEngine
) -> None:
    now = datetime.now(UTC)
    since = now - timedelta(days=3)
    cut = (await service.overview(since=since)).window.previous_until
    hour = cut.replace(minute=0, second=0, microsecond=0)
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user(SARA)
        chat = await plant.conversation(sara, at=cut - timedelta(hours=5))
        await plant.turn(
            chat,
            user_name=SARA,
            started_at=cut - timedelta(hours=5),
            ended_at=cut - timedelta(hours=4),
        )
        await plant.turn(
            chat,
            user_name=SARA,
            started_at=cut + timedelta(hours=2),
            ended_at=cut + timedelta(hours=3),
        )
        before, late, _ = [
            await plant.video(
                chat,
                owner=sara,
                shot=shot,
                created_at=at,
                finished_at=at,
                duration_ms=5000,
            )
            for shot, at in (
                (1, cut - timedelta(hours=3)),
                (2, cut - timedelta(hours=2)),
                (1, cut + timedelta(hours=3)),
            )
        ]
        for job, at in (
            (before, cut - timedelta(hours=1)),
            (late, cut + timedelta(hours=1)),
        ):
            await plant.download(job, user_id=sara)
            await conn.execute(
                text("UPDATE iclip.tracking_events SET occurred_at = :at WHERE job_id = :job"),
                {"at": at, "job": job},
            )
        await plant.usage(chat, tokens=1000, at=hour - timedelta(hours=1))
        await plant.usage(chat, tokens=360_000, at=hour)

    overview = await service.overview(since=since)
    previous, until = overview.previous.metrics, overview.window.previous_until
    assert (previous.shots, previous.attempts, previous.one_take_shots) == (2, 2, 2)
    assert (previous.rated_videos, previous.downloaded_videos) == (2, 1)
    assert (previous.final_length_seconds, previous.discarded_length_seconds) == (10, 0)
    assert previous.active_cycle_seconds is not None
    assert (previous.delivered_conversations, previous.active_cycle_seconds.avg) == (1, 3600)
    share = min((until - hour) / timedelta(hours=1), 1)
    assert previous.usage.total_tokens == pytest.approx(1000 + 360_000 * share, abs=1)


async def test_video_models_count_completed_videos_of_the_window_by_model(
    service: AuditService, engine: AsyncEngine
) -> None:
    seedance, wan = "mmt-seedance-2-5", "wan3.0-video-prime"
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user(SARA)
        plain = await plant.conversation(sara, at=local(DAY0 - timedelta(days=3)))
        same = await plant.conversation(sara, at=local(DAY0, 8), same_as=plain)
        for cid, shot, model, status, at in (
            (plain, 1, seedance, STATUS_COMPLETED, local(DAY0, 9)),
            (same, 1, seedance, STATUS_COMPLETED, local(DAY0, 10)),
            (plain, 2, wan, STATUS_COMPLETED, local(DAY0, 11)),
            (same, 2, wan, STATUS_FAILED, local(DAY0, 12)),
            (plain, 3, None, STATUS_COMPLETED, local(DAY0, 13)),
            (same, 3, wan, STATUS_COMPLETED, local(DAY0 - timedelta(days=2), 9)),
        ):
            await plant.video(
                cid,
                owner=sara,
                shot=shot,
                model=model,
                status=status,
                created_at=at,
                finished_at=at + timedelta(minutes=5),
            )

    overview = await service.overview(since=local(DAY0), until=local(DAY0 + timedelta(days=7)))

    assert [(row.model, row.videos, row.same_style_videos) for row in overview.video_models] == [
        (seedance, 2, 1),
        (wan, 1, 0),
        (None, 1, 0),
    ]
    assert sum(row.videos for row in overview.video_models) == (
        overview.current.metrics.completed_videos
    )
    assert sum(row.same_style_videos for row in overview.video_models) == (
        overview.same_style.current.completed_videos
    )


async def test_shot_landing_hourly_clipping_weekly_buckets_and_post_window_runner(
    engine: AsyncEngine, reports: FreshReports, service: AuditService
) -> None:
    day1, day2, day3 = (DAY0 + timedelta(days=offset) for offset in range(3))
    hourly_day = date(2026, 11, 20)
    monday = date(2026, 3, 2)
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara, derek = await plant.user(SARA), await plant.user(DEREK)

        # Shot lands on first success and belongs to its owner
        landing = await plant.conversation(sara, at=local(day1, 8))
        for owner, status, created_at, finished_at in (
            (sara, STATUS_FAILED, local(day1, 9), local(day1, 9, 5)),
            (derek, STATUS_COMPLETED, local(day1, 23, 50), local(day2, 0, 10)),
            (sara, STATUS_COMPLETED, local(day2, 1), local(day2, 1, 10)),
        ):
            await plant.video(
                landing,
                owner=owner,
                shot=1,
                status=status,
                created_at=created_at,
                finished_at=finished_at,
            )

        # Post-window delivery still names latest runner for in-window top shot
        post_until = local(DAY0 + timedelta(days=12))
        post_conv = await plant.conversation(sara, at=local(DAY0 + timedelta(days=5), 8))
        await plant.turn(
            post_conv,
            user_name=DEREK,
            started_at=local(DAY0 + timedelta(days=5), 9),
            ended_at=local(DAY0 + timedelta(days=5), 10),
        )
        for shot, at in (
            (1, local(DAY0 + timedelta(days=5), 11)),
            (2, post_until + timedelta(days=1)),
        ):
            await plant.video(
                post_conv,
                owner=sara,
                shot=shot,
                created_at=at,
                finished_at=at + timedelta(minutes=5),
            )

        # Hourly clipping
        hchat = await plant.conversation(sara, at=local(hourly_day - timedelta(days=2)))
        for at in (local(hourly_day, 0, 10), local(hourly_day, 0, 40), local(hourly_day, 2, 5)):
            await plant.turn(
                hchat, user_name=SARA, started_at=at, ended_at=at + timedelta(minutes=5)
            )
        await plant.turn(
            hchat,
            user_name=SARA,
            started_at=local(hourly_day - timedelta(days=1), 5),
            ended_at=local(hourly_day - timedelta(days=1), 6),
        )
        await plant.video(
            hchat,
            owner=sara,
            shot=1,
            created_at=local(hourly_day, 1, 10),
            finished_at=local(hourly_day, 1, 30),
        )

        # Weekly buckets (March, disjoint)
        wchat = await plant.conversation(sara, at=local(monday))
        wat = local(monday + timedelta(days=40), 9)
        await plant.turn(wchat, user_name=SARA, started_at=wat, ended_at=wat + timedelta(minutes=1))

    first_day = Scope(since=local(day1), until=local(day2))
    second_day = Scope(since=local(day2), until=local(day3))
    days = await reports.by_period(Scope(since=local(day1), until=local(day3)), bucket="day")
    assert [(r.metrics.shots, r.metrics.attempts) for r in days] == [(0, 0), (1, 2)]
    assert (await reports.overall(first_day)).shots == 0
    sec = await reports.overall(second_day)
    assert (sec.shots, sec.attempts, sec.one_take_shots) == (1, 2, 0)
    assert await reports.attempt_distribution(first_day) == []
    assert [(r.attempts, r.shots) for r in await reports.attempt_distribution(second_day)] == [
        (2, 1)
    ]
    assert await reports.top_shots(first_day, limit=3) == []
    assert [
        (s.conversation_id, s.shot, s.attempts)
        for s in await reports.top_shots(second_day, limit=3)
    ] == [(landing, 1, 2)]
    by_user_landing = await reports.by_user(second_day)
    assert (by_user_landing[DEREK].shots, by_user_landing[DEREK].attempts) == (1, 2)
    assert (by_user_landing[SARA].shots, by_user_landing[SARA].attempts) == (0, 0)

    post_ov = await service.overview(since=local(DAY0 + timedelta(days=5)), until=post_until)
    assert [(s.shot, s.user_name) for s in post_ov.top_shots] == [(1, DEREK)]

    hourly = await service.overview(since=local(hourly_day, 0, 30), until=local(hourly_day, 3))
    assert hourly.window.bucket == "hour"
    assert [p.period_start for p in hourly.series] == [local(hourly_day, h) for h in range(3)]
    assert [p.metrics.runs for p in hourly.series] == [1, 0, 1]
    assert [p.metrics.completed_videos for p in hourly.series] == [0, 1, 0]
    assert not any(p.inactive for p in hourly.series)
    assert (hourly.current.metrics.runs, hourly.current.active_days) == (2, 1)
    assert (hourly.previous.metrics.runs, hourly.previous.active_days) == (0, 0)
    hlast = hourly.series[-1].ma7
    assert hlast is not None and hlast.deliveries is None and hlast.total_tokens is None
    assert hlast.attempts_per_shot.value == 1 and hlast.attempts_per_shot.until == local(
        hourly_day, 3
    )

    weekly = await service.overview(
        since=local(monday) + timedelta(hours=9),
        until=local(monday + timedelta(days=130)),
    )
    starts = [p.period_start for p in weekly.series]
    assert weekly.window.bucket == "week" and starts[0] == local(monday) and len(starts) == 19
    assert all(s.astimezone(BUSINESS_TIMEZONE).weekday() == 0 for s in starts)
    assert all(p.ma7 is None and p.ma30 is None and not p.inactive for p in weekly.series)
    assert sum(p.metrics.runs for p in weekly.series) == 1


async def test_daily_and_hourly_people_rank_dedupe_and_window_filter(
    engine: AsyncEngine, service: AuditService
) -> None:
    def p_local(day: int, hour: int = 0, minute: int = 0) -> datetime:
        return local(DAY0 + timedelta(days=day), hour, minute)

    async with engine.begin() as conn:
        plant = Plant(conn)
        sara, derek, eva, felix = [await plant.user(n) for n in (SARA, DEREK, EVA, FELIX)]
        task_a, task_b, task_c = [await plant.task(sara, at=p_local(-7)) for _ in range(3)]

        async def delivered(owner: uuid.UUID, at: datetime, task_id: uuid.UUID | None) -> None:
            cid = await plant.conversation(owner, at=at, task_id=task_id)
            await plant.video(
                cid, owner=owner, shot=1, created_at=at, finished_at=at + timedelta(minutes=5)
            )

        await delivered(sara, p_local(0, 12), task_a)
        await delivered(sara, p_local(0, 18), task_a)
        await delivered(sara, p_local(2, 12), None)
        await delivered(sara, p_local(-1, 12), None)
        await delivered(derek, p_local(1, 12), task_b)
        await delivered(eva, p_local(4, 12), task_c)

        chat = await plant.conversation(sara, at=p_local(-7))
        turns = [(1, SARA)] + [(1, DEREK)] * 3 + [(3, EVA)] * 3 + [(3, IAN)] * 5 + [(-2, FELIX)]
        for idx, (day, name) in enumerate(turns):
            at = p_local(day, 9, idx)
            await plant.turn(
                chat, user_name=name, started_at=at, ended_at=at + timedelta(minutes=1)
            )
        failed = await plant.conversation(felix, at=p_local(0, 10))
        await plant.video(
            failed,
            owner=felix,
            shot=1,
            status=STATUS_FAILED,
            created_at=p_local(0, 10, 30),
            finished_at=p_local(0, 10, 31),
        )

    daily = await service.people(since=p_local(0), until=p_local(7))
    assert daily.bucket == "day"
    assert [p.user_name for p in daily.items] == [SARA, DEREK, EVA, IAN]
    assert [(p.metrics.deliveries, p.metrics.runs) for p in daily.items] == [
        (2, 1),
        (1, 3),
        (1, 3),
        (0, 5),
    ]
    by_name = {p.user_name: p for p in daily.items}
    days = [p_local(offset) for offset in range(7)]
    assert all([pt.period_start for pt in p.trend] == days for p in daily.items)
    assert [pt.deliveries for pt in by_name[SARA].trend] == [1, 0, 1, 0, 0, 0, 0]
    assert [pt.deliveries for pt in by_name[DEREK].trend] == [0, 1, 0, 0, 0, 0, 0]
    assert [pt.deliveries for pt in by_name[EVA].trend] == [0, 0, 0, 0, 1, 0, 0]
    assert [pt.deliveries for pt in by_name[IAN].trend] == [0] * 7

    hourly = await service.people(since=p_local(0, 10), until=p_local(0, 14))
    assert hourly.bucket == "hour"
    [only_sara] = hourly.items
    assert (only_sara.user_name, only_sara.metrics.deliveries, only_sara.metrics.runs) == (
        SARA,
        1,
        0,
    )
    assert [pt.period_start for pt in only_sara.trend] == [p_local(0, h) for h in range(10, 14)]
    assert [pt.deliveries for pt in only_sara.trend] == [0, 0, 1, 0]


async def test_usage_lands_on_the_day_of_each_call(
    engine: AsyncEngine, reports: FreshReports
) -> None:
    day1, day2, day3 = (DAY0 + timedelta(days=offset) for offset in range(3))
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user(SARA)
        chat = await plant.conversation(sara, at=local(day1, 8))
        for tokens, requests, at in (
            (100, 1, local(day1, 10)),
            (7, 1, local(day1, 23, 50)),
            (30, 3, local(day2, 0, 10)),
        ):
            await plant.usage(chat, tokens=tokens, at=at, requests=requests)

    days = await reports.by_period(Scope(since=local(day1), until=local(day3)), bucket="day")
    assert [
        (d.period_start, d.metrics.usage.total_tokens, d.metrics.usage.requests) for d in days
    ] == [
        (local(day1), 107, 2),
        (local(day2), 30, 3),
    ]
    first_day = await reports.overall(Scope(since=local(day1), until=local(day2)))
    assert (first_day.usage.total_tokens, first_day.usage.requests) == (107, 2)
