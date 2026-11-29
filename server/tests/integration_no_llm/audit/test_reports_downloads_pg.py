from __future__ import annotations

import json
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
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

    async def high_definition(self, source: uuid.UUID) -> uuid.UUID:
        return await self.derive(
            kind=KIND_VIDEO,
            operation=OPERATION_ENHANCE,
            request={"model": "video-enhance", "resolution": "1080p"},
            source=source,
        )


async def plant_shots(conn: AsyncConnection) -> ThreeShots:
    plant = Plant(conn)
    sara = await plant.user("Sara.Hong")
    derek = await plant.user("Derek.Lam")
    conversation = await plant.conversation(sara, at=ago(hours=1))
    first, second, _ = [
        await plant_take(conn, conversation, owner=sara, shot=shot, at=ago(minutes=50))
        for shot in (1, 2, 3)
    ]
    return ThreeShots(conn, plant, conversation, sara, derek, first, second, ago(minutes=30))


async def film_of_two_shots(shots: ThreeShots) -> uuid.UUID:
    return await shots.film(shots.first, shots.second)


async def high_definition_of_a_film(shots: ThreeShots) -> uuid.UUID:
    return await shots.high_definition(await film_of_two_shots(shots))


async def high_definition_of_a_take(shots: ThreeShots) -> uuid.UUID:
    return await shots.high_definition(shots.first)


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


async def film_holding_a_composite(shots: ThreeShots) -> uuid.UUID:
    return await shots.film(
        await plant_composite(
            shots.conn, shots.conversation, owner=shots.owner, base=shots.first, at=shots.at
        )
    )


async def report_of(engine: AsyncEngine) -> dict[uuid.UUID, bool]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text("SELECT job_id, downloaded FROM iclip.video_generation_report")
        )
        return {row.job_id: row.downloaded for row in rows}


async def test_a_composite_downloaded_in_a_fork_counts_toward_the_ancestors_shot(
    reports: FreshReports, service: AuditService, engine: AsyncEngine
) -> None:
    at = ago(minutes=30)
    async with engine.begin() as conn:
        shots = await plant_shots(conn)
        fork = await shots.plant.conversation(
            shots.downloader, at=ago(minutes=40), forked_from=shots.conversation
        )
        own = await plant_take(conn, fork, owner=shots.downloader, shot=4, at=at)
        composite = await plant_composite(
            conn, fork, owner=shots.downloader, base=shots.first, at=at
        )
        await shots.plant.download(composite, user_id=shots.downloader)
        await shots.plant.download(own, user_id=shots.downloader)

    overall = await reports.overall(Scope(since=EVER))
    assert (overall.shots, overall.effective_shots) == (3, 1)
    executions = await executions_by_id(service)
    assert fork not in executions
    assert [(shot.shot, shot.effective) for shot in executions[shots.conversation].shots] == [
        (1, True),
        (2, False),
        (3, False),
    ]


@pytest.mark.parametrize(
    ("downloaded", "effective"),
    [
        (film_of_two_shots, [True, True, False]),
        (high_definition_of_a_film, [True, True, False]),
        (high_definition_of_a_take, [True, False, False]),
        (edit_of_a_take, [True, False, False]),
        (film_holding_a_composite, [True, False, False]),
    ],
)
async def test_a_download_makes_the_shots_it_came_from_effective(
    reports: FreshReports,
    service: AuditService,
    engine: AsyncEngine,
    downloaded: Callable[[ThreeShots], Awaitable[uuid.UUID]],
    effective: list[bool],
) -> None:
    async with engine.begin() as conn:
        shots = await plant_shots(conn)
        file = await downloaded(shots)
        await shots.plant.download(file, user_id=shots.downloader)

    overall = await reports.overall(Scope(since=EVER))
    assert (overall.shots, overall.effective_shots) == (3, sum(effective))
    executions = await executions_by_id(service)
    assert [shot.effective for shot in executions[shots.conversation].shots] == effective


@pytest.mark.parametrize("status", [STATUS_COMPLETED, STATUS_FAILED])
async def test_the_report_lists_takes_but_no_edit_segments(
    engine: AsyncEngine, status: str
) -> None:
    async with engine.begin() as conn:
        shots = await plant_shots(conn)
        edit = await edit_of_a_take(shots, status=status)

    report = await report_of(engine)
    assert shots.first in report
    assert edit not in report


async def test_downloading_an_edit_segment_credits_its_take_without_listing_it(
    engine: AsyncEngine,
) -> None:
    async with engine.begin() as conn:
        shots = await plant_shots(conn)
        edit = await edit_of_a_take(shots)
        await shots.plant.download(edit, user_id=shots.downloader)

    report = await report_of(engine)
    assert report[shots.first] is True
    assert edit not in report


async def test_downloading_a_composite_of_an_edit_segment_credits_its_take(
    engine: AsyncEngine,
) -> None:
    async with engine.begin() as conn:
        shots = await plant_shots(conn)
        edit = await edit_of_a_take(shots)
        composite = await shots.derive(
            kind=KIND_VIDEO,
            operation=OPERATION_COMPOSE,
            request={
                "segments": [
                    {
                        "sourceJobId": str(edit),
                        "url": "https://example.test/e.mp4",
                        "start": 0,
                        "end": 3,
                    }
                ]
            },
            source=shots.first,
            root=shots.first,
            conversation=shots.conversation,
        )
        await shots.plant.download(composite, user_id=shots.downloader)

    assert (await report_of(engine))[shots.first] is True


async def test_video_generation_report_appends_model_group_and_trial_columns(
    engine: AsyncEngine,
) -> None:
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
    for job in (grouped, default, trial):
        await repo.mark_completed(
            job.id,
            output=GenerationOutput(url=f"https://cdn.test/{job.id}.mp4"),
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
        "trial",
    ], "原有列的名字和顺序不动，新列追加在末尾"
    assert {job_id: row.trial for job_id, row in rows.items()} == {
        grouped.id: False,
        default.id: False,
        trial.id: True,
    }, "试生成也统计，单列标出"
    assert (
        rows[grouped.id].model,
        rows[grouped.id].model_group,
        rows[grouped.id].upstream_model,
    ) == ("vendor-a-seedance-2-5", "mkt", "mkt-seedance")
    assert (
        rows[default.id].model,
        rows[default.id].model_group,
        rows[default.id].upstream_model,
    ) == ("vendor-a-seedance-2-5-flash", None, "vendor-a-seedance-2-5-flash")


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
