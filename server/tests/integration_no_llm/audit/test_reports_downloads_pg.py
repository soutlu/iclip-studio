from __future__ import annotations

import json
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from iclip.domains.audit.models import Scope
from iclip.domains.audit.reports_pg import audit_connection
from iclip.domains.audit.schemas import ExecutionOut
from iclip.domains.audit.service import AuditService
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import STATUS_COMPLETED, STATUS_FAILED, GenerationOutput
from iclip.domains.generation.schemas import (
    KIND_VIDEO,
    KIND_WHOLE_FILM,
    OPERATION_COMPOSE,
    OPERATION_ENHANCE,
    OPERATION_GENERATE,
    OPERATION_RENDER,
    OPERATION_TRIAL,
)
from iclip.platform.db.engine import build_engine
from tests.helpers.audit import EVER, FreshReports, Plant
from tests.helpers.fork_lineage import make_user
from tests.helpers.generation import make_job, trial_request, video_request

BASE = datetime.now(UTC).replace(microsecond=0)


def ago(**delta: float) -> datetime:
    return BASE - timedelta(**delta)


async def executions_by_id(service: AuditService) -> dict[uuid.UUID, ExecutionOut]:
    page = await service.executions(since=ago(days=3), limit=100)
    return {item.conversation_id: item for item in page.items}


async def plant_take(
    conn: AsyncConnection, conversation_id: uuid.UUID, *, owner: uuid.UUID, shot: int, at: datetime
) -> uuid.UUID:
    take = uuid.uuid4()
    await conn.execute(
        text(
            "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, shot_index,"
            " kind, operation, provider, request, status, output, created_at, submitted_at,"
            " finished_at)"
            " VALUES (:id, :owner, :conversation_id, :shot, :kind, :operation, 'p',"
            " CAST(:request AS jsonb), :status, jsonb_build_object('url', CAST(:url AS text)),"
            " :at, :at, :at)"
        ),
        {
            "id": take,
            "owner": owner,
            "conversation_id": conversation_id,
            "shot": shot,
            "kind": KIND_VIDEO,
            "operation": OPERATION_GENERATE,
            "request": json.dumps({"model": "m", "prompt": "p"}),
            "status": STATUS_COMPLETED,
            "url": f"https://example.test/{take}.mp4",
            "at": at,
        },
    )
    return take


async def plant_composite(
    conn: AsyncConnection,
    conversation_id: uuid.UUID,
    *,
    owner: uuid.UUID,
    base: uuid.UUID,
    at: datetime,
) -> uuid.UUID:
    composite = uuid.uuid4()
    await conn.execute(
        text(
            "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, shot_index,"
            " kind, operation, provider, request, status, source_job_id, root_job_id,"
            " output, created_at, submitted_at, finished_at)"
            " SELECT :id, :owner, CAST(:conversation_id AS uuid), shot_index, :kind, :operation,"
            " 'ffmpeg', CAST(:request AS jsonb), :status, id, id,"
            " jsonb_build_object('url', CAST(:url AS text)), :at, :at, :at"
            " FROM iclip.generation_jobs WHERE id = :base"
        ),
        {
            "id": composite,
            "owner": owner,
            "conversation_id": conversation_id,
            "kind": KIND_VIDEO,
            "operation": OPERATION_COMPOSE,
            "request": json.dumps(
                {
                    "segments": [
                        {
                            "sourceJobId": str(base),
                            "url": "https://example.test/b.mp4",
                            "start": 0,
                            "end": 3,
                        }
                    ]
                }
            ),
            "status": STATUS_COMPLETED,
            "base": base,
            "url": f"https://example.test/{composite}.mp4",
            "at": at,
        },
    )
    return composite


@dataclass(frozen=True)
class ThreeShots:
    conn: AsyncConnection
    plant: Plant
    conversation: uuid.UUID
    owner: uuid.UUID
    downloader: uuid.UUID
    first: uuid.UUID
    second: uuid.UUID
    third: uuid.UUID
    at: datetime

    async def derive(
        self,
        *,
        kind: str,
        operation: str,
        request: dict[str, Any],
        source: uuid.UUID | None = None,
        root: uuid.UUID | None = None,
        conversation: uuid.UUID | None = None,
        status: str = STATUS_COMPLETED,
    ) -> uuid.UUID:
        job = uuid.uuid4()
        await self.conn.execute(
            text(
                "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, kind,"
                " operation, provider, request, status, source_job_id, root_job_id, output,"
                " created_at, submitted_at, finished_at)"
                " VALUES (:id, :owner, CAST(:conversation AS uuid), :kind, :operation, 'p',"
                " CAST(:request AS jsonb), :status, CAST(:source AS uuid), CAST(:root AS uuid),"
                " jsonb_build_object('url', CAST(:url AS text)), :at, :at, :at)"
            ),
            {
                "id": job,
                "owner": self.owner,
                "conversation": conversation,
                "kind": kind,
                "operation": operation,
                "request": json.dumps(request),
                "status": status,
                "source": source,
                "root": root,
                "url": f"https://example.test/{job}.mp4",
                "at": self.at,
            },
        )
        return job

    async def film(self, *videos: uuid.UUID) -> uuid.UUID:
        return await self.derive(
            kind=KIND_WHOLE_FILM,
            operation=OPERATION_RENDER,
            request={"videos": [{"jobId": str(video)} for video in videos]},
            conversation=self.conversation,
        )

    async def composite(self, base: uuid.UUID, *segments: uuid.UUID) -> uuid.UUID:
        return await self.derive(
            kind=KIND_VIDEO,
            operation=OPERATION_COMPOSE,
            request={
                "segments": [
                    {
                        "sourceJobId": str(segment),
                        "url": f"https://example.test/{segment}.mp4",
                        "start": 0,
                        "end": 3,
                    }
                    for segment in segments
                ]
            },
            source=base,
            root=base,
            conversation=self.conversation,
        )

    async def high_definition(self, source: uuid.UUID) -> uuid.UUID:
        return await self.derive(
            kind=KIND_VIDEO,
            operation=OPERATION_ENHANCE,
            request={"model": "video-enhance", "resolution": "1080p"},
            source=source,
        )


async def plant_shots_for(
    conn: AsyncConnection, plant: Plant, *, owner: uuid.UUID, downloader: uuid.UUID
) -> ThreeShots:
    conversation = await plant.conversation(owner, at=ago(hours=1))
    first, second, third = [
        await plant_take(conn, conversation, owner=owner, shot=shot, at=ago(minutes=50))
        for shot in (1, 2, 3)
    ]
    return ThreeShots(
        conn, plant, conversation, owner, downloader, first, second, third, ago(minutes=30)
    )


async def edit_of_a_take(shots: ThreeShots, *, status: str = STATUS_COMPLETED) -> uuid.UUID:
    return await shots.derive(
        kind=KIND_VIDEO,
        operation=OPERATION_GENERATE,
        request={"model": "m", "prompt": "p", "range_start_ms": 0, "range_end_ms": 1000},
        source=shots.first,
        root=shots.first,
        conversation=shots.conversation,
        status=status,
    )


async def report_of(engine: AsyncEngine) -> dict[uuid.UUID, bool | None]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text("SELECT job_id, downloaded FROM iclip.video_generation_report")
        )
        return {row.job_id: row.downloaded for row in rows}


async def test_downloads_across_derived_artifacts_and_forks_credit_ancestor_videos(
    reports: FreshReports, service: AuditService, engine: AsyncEngine
) -> None:
    async def film_of_two(s: ThreeShots) -> uuid.UUID:
        return await s.film(s.first, s.second)

    async def hd_of_film(s: ThreeShots) -> uuid.UUID:
        return await s.high_definition(await film_of_two(s))

    async def hd_of_take(s: ThreeShots) -> uuid.UUID:
        return await s.high_definition(s.first)

    async def film_of_composite(s: ThreeShots) -> uuid.UUID:
        return await s.film(
            await plant_composite(s.conn, s.conversation, owner=s.owner, base=s.first, at=s.at)
        )

    async def composite_of_two(s: ThreeShots) -> uuid.UUID:
        return await s.composite(s.first, s.first, s.second)

    async def composite_of_composite(s: ThreeShots) -> uuid.UUID:
        inner = await s.composite(s.first, s.third)
        return await s.composite(s.second, inner)

    cases: tuple[tuple[Callable[[ThreeShots], Awaitable[uuid.UUID]], list[bool]], ...] = (
        (film_of_two, [True, True, False]),
        (hd_of_film, [True, True, False]),
        (hd_of_take, [True, False, False]),
        (edit_of_a_take, [True, False, False]),
        (film_of_composite, [True, False, False]),
        (composite_of_two, [True, True, False]),
        (composite_of_composite, [True, True, True]),
    )
    expected_by_conv: dict[uuid.UUID, list[bool]] = {}
    takes_by_conv: dict[uuid.UUID, list[uuid.UUID]] = {}
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user("Sara.Hong")
        derek = await plant.user("Derek.Lam")

        # Fork composite download credits the ancestor's take; the fork's own take counts too
        fork_ancestor = await plant_shots_for(conn, plant, owner=sara, downloader=derek)
        fork = await plant.conversation(
            derek, at=ago(minutes=40), forked_from=fork_ancestor.conversation
        )
        own = await plant_take(conn, fork, owner=derek, shot=4, at=ago(minutes=30))
        comp = await plant_composite(
            conn, fork, owner=derek, base=fork_ancestor.first, at=ago(minutes=30)
        )
        await plant.download(comp, user_id=derek)
        await plant.download(own, user_id=derek)
        expected_by_conv[fork_ancestor.conversation] = [True, False, False]
        takes_by_conv[fork_ancestor.conversation] = [
            fork_ancestor.first,
            fork_ancestor.second,
            fork_ancestor.third,
        ]

        for builder, downloaded in cases:
            shots = await plant_shots_for(conn, plant, owner=sara, downloader=derek)
            artifact = await builder(shots)
            await plant.download(artifact, user_id=derek)
            expected_by_conv[shots.conversation] = downloaded
            takes_by_conv[shots.conversation] = [shots.first, shots.second, shots.third]

    overall = await reports.overall(Scope(since=EVER))
    assert (overall.completed_videos, overall.downloaded_videos) == (
        3 * len(expected_by_conv) + 1,
        sum(sum(flags) for flags in expected_by_conv.values()) + 1,
    )
    report = await report_of(engine)
    executions = await executions_by_id(service)
    assert report[own] is True
    assert (
        executions[fork].metrics.completed_videos,
        executions[fork].metrics.downloaded_videos,
    ) == (1, 1)
    for conv_id, downloaded in expected_by_conv.items():
        assert [report[take] for take in takes_by_conv[conv_id]] == downloaded
        assert (
            executions[conv_id].metrics.completed_videos,
            executions[conv_id].metrics.downloaded_videos,
        ) == (3, sum(downloaded))


async def test_downloads_are_rated_by_window_for_totals_and_by_conversation_for_executions(
    reports: FreshReports, service: AuditService, engine: AsyncEngine
) -> None:
    since = ago(days=3)
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user("Sara.Hong")

        opened_before = await plant.conversation(sara, at=ago(days=9))
        old, fresh = [
            await plant_take(conn, opened_before, owner=sara, shot=shot, at=at)
            for shot, at in ((1, ago(days=8)), (2, ago(hours=5)))
        ]
        film = await plant_composite(conn, opened_before, owner=sara, base=fresh, at=ago(hours=4))

        opened_after_its_take = await plant.conversation(sara, at=ago(hours=6))
        earliest = await plant_take(conn, opened_after_its_take, owner=sara, shot=1, at=ago(days=5))
        for job in (old, film, earliest):
            await plant.download(job, user_id=sara)
        await conn.execute(
            text("UPDATE iclip.tracking_events SET occurred_at = :at WHERE job_id = :job"),
            {"at": ago(days=4), "job": earliest},
        )

    window = await reports.overall(Scope(since=since))
    assert (window.completed_videos, window.rated_videos, window.downloaded_videos) == (1, 1, 1)
    executions = await executions_by_id(service)
    assert set(executions) == {opened_after_its_take}
    row = executions[opened_after_its_take].metrics
    assert (row.completed_videos, row.rated_videos, row.downloaded_videos) == (1, 1, 1)


async def test_takes_submitted_with_an_api_key_and_drafts_stay_out_of_the_effective_rate(
    reports: FreshReports, engine: AsyncEngine
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user("Sara.Hong")
        web = await plant.conversation(sara, at=ago(hours=1))
        by_key = await plant.conversation(sara, at=ago(hours=1), api_key_id=uuid.uuid4())
        at = ago(minutes=30)
        keyed = await plant.video(
            web, owner=sara, shot=1, created_at=at, finished_at=at, api_key_id=uuid.uuid4()
        )
        in_key_conversation = await plant.video(
            by_key, owner=sara, shot=1, created_at=at, finished_at=at
        )
        fetched, ignored = [
            await plant.video(web, owner=sara, shot=shot, created_at=at, finished_at=at)
            for shot in (2, 3)
        ]
        drafts = [
            await plant.video(web, owner=sara, shot=shot, created_at=at, finished_at=at, draft=True)
            for shot in (4, 5)
        ]
        ignored_full, fetched_full = [
            await plant.video(
                web, owner=sara, shot=shot, created_at=at, finished_at=at, draft_of=draft
            )
            for shot, draft in zip((4, 5), drafts, strict=True)
        ]
        for job in (keyed, in_key_conversation, fetched, drafts[0], fetched_full):
            await plant.download(job, user_id=sara)

    report = await report_of(engine)
    assert [report[job] for job in (keyed, in_key_conversation, fetched, ignored)] == [
        None,
        None,
        True,
        False,
    ]
    assert [report[job] for job in (*drafts, ignored_full, fetched_full)] == [
        None,
        None,
        False,
        True,
    ]
    overall = await reports.overall(Scope(since=EVER))
    assert (
        overall.completed_videos,
        overall.rated_videos,
        overall.downloaded_videos,
        overall.effective_rate,
    ) == (8, 4, 2, 0.5)


async def test_audit_counts_the_report_takes_and_scopes_each_metric_to_what_it_can_measure(
    reports: FreshReports, service: AuditService, engine: AsyncEngine
) -> None:
    at = ago(hours=1)
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user("Sara.Hong")
        old_task, new_task, key_task = [await plant.task(sara, at=at) for _ in range(3)]
        moved = await plant.conversation(sara, at=at, task_id=new_task)
        fork = await plant.conversation(sara, at=at, forked_from=moved)
        no_shot = await plant.conversation(sara, at=at)

        async def take(
            conversation_id: uuid.UUID | None, shot: int | None, **extra: Any
        ) -> uuid.UUID:
            return await plant.video(
                conversation_id,
                owner=sara,
                shot=shot,
                created_at=at,
                finished_at=at,
                duration_ms=4000,
                **extra,
            )

        # 对话在出片后挪到了新单：记录上还是旧单。
        moved_take = await take(moved, 1, task_id=old_task)
        takes = [
            moved_take,
            await take(fork, 1),
            await take(None, 1, task_id=key_task, api_key_id=uuid.uuid4()),
            await take(None, 1),
            await take(no_shot, None),
            # 对话行不存在：按没对话算。
            await take(uuid.uuid4(), 1),
        ]
        excluded = [
            await take(moved, 2, status=STATUS_FAILED),
            await take(moved, 3, operation=OPERATION_TRIAL),
            await take(moved, 1, source=moved_take),
        ]

    listed = set(await report_of(engine))
    overall = await reports.overall(Scope(since=EVER))
    assert listed == set(takes) and not listed & set(excluded)
    assert (overall.completed_videos, overall.length_videos, overall.length_seconds) == (
        len(listed),
        6,
        24.0,
    )
    assert (overall.shots, overall.attempts, overall.one_take_shots) == (2, 2, 2)
    assert (overall.final_length_seconds, overall.discarded_length_seconds) == (8.0, 0.0)
    assert (overall.delivered_tasks, overall.delivered_orphan_conversations) == (2, 2)

    async with reports.snapshot(Scope(since=EVER)) as snapshot:
        units = await snapshot.delivery_units(Scope(since=EVER), bucket="day")
        per_user = await snapshot.user_deliveries(Scope(since=EVER), bucket="day")
    assert set().union(*units.values()) == {
        str(new_task),
        str(key_task),
        f"c:{fork}",
        f"c:{no_shot}",
    }
    assert sum(per_user["Sara.Hong"].values()) == 4

    executions = await executions_by_id(service)
    assert set(executions) == {moved, fork, no_shot}
    assert executions[moved].task_id == new_task
    assert executions[no_shot].shots == []


async def test_video_generation_report_lists_only_completed_takes_with_fixed_columns(
    engine: AsyncEngine,
) -> None:
    async with engine.begin() as conn:
        plant = Plant(conn)
        sara = await plant.user("Sara.Hong")
        derek = await plant.user("Derek.Lam")

        # Edit segments and failed takes never appear in report
        s_plain = await plant_shots_for(conn, plant, owner=sara, downloader=derek)
        edit_done = await edit_of_a_take(s_plain, status=STATUS_COMPLETED)
        edit_fail = await edit_of_a_take(s_plain, status=STATUS_FAILED)
        failed_take = await plant.video(
            s_plain.conversation, owner=sara, shot=4, created_at=s_plain.at, status=STATUS_FAILED
        )

        # Downloading edit segment directly credits take
        s_edit = await plant_shots_for(conn, plant, owner=sara, downloader=derek)
        dl_edit = await edit_of_a_take(s_edit)
        await plant.download(dl_edit, user_id=derek)

        # Downloading composite built from edit segment credits take
        s_comp = await plant_shots_for(conn, plant, owner=sara, downloader=derek)
        comp_edit = await edit_of_a_take(s_comp)
        composite = await s_comp.derive(
            kind=KIND_VIDEO,
            operation=OPERATION_COMPOSE,
            request={
                "segments": [
                    {
                        "sourceJobId": str(comp_edit),
                        "url": "https://example.test/e.mp4",
                        "start": 0,
                        "end": 3,
                    }
                ]
            },
            source=s_comp.first,
            root=s_comp.first,
            conversation=s_comp.conversation,
        )
        await plant.download(composite, user_id=derek)

    report = await report_of(engine)
    assert s_plain.first in report and report[s_plain.first] is False
    assert edit_done not in report and edit_fail not in report and dl_edit not in report
    assert failed_take not in report
    assert report[s_edit.first] is True
    assert report[s_comp.first] is True

    # Columns & model_group / upstream_model / token values; trials are not takes
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    grouped = await repo.create(
        replace(
            make_job(video_request(model="vendor-a-seedance-2-5"), owner_user_id=owner),
            model_group="mkt",
            upstream_model="mkt-seedance",
        )
    )
    default = await repo.create(
        make_job(video_request(model="vendor-a-seedance-2-5-flash"), owner_user_id=owner)
    )
    trial = await repo.create(make_job(trial_request(), owner_user_id=owner))
    for job in (default, trial):
        await repo.mark_completed(
            job.id,
            output=GenerationOutput(url=f"https://cdn.test/{job.id}.mp4"),
            provider_status="ok",
        )
    await repo.mark_completed(
        grouped.id,
        output=GenerationOutput(
            url=f"https://cdn.test/{grouped.id}.mp4", input_tokens=0, output_tokens=85000
        ),
        provider_status="ok",
    )

    async with engine.connect() as conn:
        result = await conn.execute(
            text(
                "SELECT * FROM iclip.video_generation_report"
                " WHERE job_id IN (:grouped, :default, :trial)"
            ),
            {"grouped": grouped.id, "default": default.id, "trial": trial.id},
        )
        columns = list(result.keys())
        rows = {row.job_id: row for row in result}

    assert columns == [
        "user_email",
        "user_name",
        "job_id",
        "started_at",
        "finished_at",
        "model",
        "status",
        "downloaded",
        "model_group",
        "upstream_model",
        "input_tokens",
        "output_tokens",
    ]
    assert set(rows) == {grouped.id, default.id}
    assert {row.status for row in rows.values()} == {"成功"}
    assert (
        rows[grouped.id].model,
        rows[grouped.id].model_group,
        rows[grouped.id].upstream_model,
        rows[grouped.id].input_tokens,
        rows[grouped.id].output_tokens,
    ) == ("vendor-a-seedance-2-5", "mkt", "mkt-seedance", 0, 85000)
    assert (
        rows[default.id].model,
        rows[default.id].model_group,
        rows[default.id].upstream_model,
        rows[default.id].input_tokens,
        rows[default.id].output_tokens,
    ) == ("vendor-a-seedance-2-5-flash", None, "vendor-a-seedance-2-5-flash", None, None)


async def test_audit_connections_turn_off_jit_only_for_their_own_transaction(
    migrated_pg: str,
) -> None:
    engine = build_engine(
        migrated_pg,
        pool_size=1,
        max_overflow=0,
        connect_args={"server_settings": {"jit": "on"}},
    )
    probe = text("SELECT current_setting('jit') AS jit, pg_backend_pid() AS pid")
    try:
        async with engine.connect() as conn:
            before = (await conn.execute(probe)).one()
        async with audit_connection(engine) as conn:
            inside = (await conn.execute(probe)).one()
        async with engine.connect() as conn:
            after = (await conn.execute(probe)).one()
    finally:
        await engine.dispose()

    assert (before.jit, inside.jit, after.jit) == ("on", "off", "on")
    assert before.pid == inside.pid == after.pid
