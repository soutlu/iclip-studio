from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from itertools import pairwise
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.audit.models import Scope
from iclip.domains.audit.schemas import ExecutionOut
from iclip.domains.audit.service import AuditService
from iclip.domains.generation.models import STATUS_COMPLETED, STATUS_FAILED, STATUS_SUBMITTED
from iclip.domains.generation.schemas import (
    KIND_AUDIO,
    KIND_IMAGE,
    KIND_SUBTITLE,
    KIND_VIDEO,
    OPERATION_COMPOSE,
    OPERATION_CUT,
    OPERATION_GENERATE,
)
from iclip.platform.db.engine import build_engine
from tests.helpers.audit import EVER, FreshReports, Plant, audit_reports, open_session
from tests.helpers.pg import reset_database

BASE = datetime.now(UTC).replace(microsecond=0)
SARA = "Sara.Hong"
DEREK = "Derek.Lam"
EVA = "Eva.Lin"


def ago(**delta: float) -> datetime:
    return BASE - timedelta(**delta)


class Seed:
    def __init__(self) -> None:
        self.sara = uuid.uuid4()
        self.derek = uuid.uuid4()
        self.task = uuid.uuid4()
        self.stuck_task = uuid.uuid4()
        self.c1 = uuid.uuid4()
        self.c2 = uuid.uuid4()
        self.c3 = uuid.uuid4()
        self.c4 = uuid.uuid4()
        self.c5 = uuid.uuid4()
        self.c1_agent_job_at = ago(hours=2)
        self.c2_created_at = ago(hours=5)
        self.missing_shot_video = uuid.uuid4()
        self.stuck_video = uuid.uuid4()
        self.c1_shot1_video = uuid.uuid4()
        self.c1_shot2_video = uuid.uuid4()
        self.c1_shot2_master = uuid.uuid4()

    async def plant(self, engine: AsyncEngine) -> None:
        async with engine.begin() as conn:
            plant = Plant(conn)
            for user_id, name in ((self.sara, SARA), (self.derek, DEREK)):
                await conn.execute(
                    text(
                        "INSERT INTO iclip.users (id, username, email, hashed_password, is_active,"
                        " is_superuser, is_verified, display_name, avatar_url, roles,"
                        " direct_permissions, city, job_title, departments)"
                        " VALUES (:id, :name, :email, 'x', true, false, true, :name, '',"
                        " '[\"editor\"]'::jsonb, '[]'::jsonb, '', '', '[]'::jsonb)"
                    ),
                    {"id": user_id, "name": name, "email": f"{name}@example.test"},
                )
            for task_id, title in ((self.task, "夏季连衣裙"), (self.stuck_task, "卡住的单")):
                await conn.execute(
                    text(
                        "INSERT INTO iclip.tasks (id, title, status, creator_user_id,"
                        " delivery_type, production_method, created_at, updated_at)"
                        " VALUES (:id, :title, 'submitted', :creator, 'finished_video', 'ai',"
                        " :at, :at)"
                    ),
                    {"id": task_id, "title": title, "creator": self.sara, "at": ago(days=3)},
                )

            async def conversation(
                conversation_id: uuid.UUID,
                *,
                owner: uuid.UUID,
                task_id: uuid.UUID | None,
                created_at: datetime,
                updated_at: datetime,
                deleted_at: datetime | None = None,
            ) -> None:
                await conn.execute(
                    text(
                        "INSERT INTO iclip.conversations (id, owner_user_id, agent_id, title,"
                        " task_id, created_at, updated_at, deleted_at)"
                        " VALUES (:id, :owner, 'agent', :title, :task_id, :created_at,"
                        " :updated_at, :deleted_at)"
                    ),
                    dict(
                        id=conversation_id,
                        owner=owner,
                        title=f"对话 {conversation_id}",
                        task_id=task_id,
                        created_at=created_at,
                        updated_at=updated_at,
                        deleted_at=deleted_at,
                    ),
                )
                await open_session(conn, conversation_id)

            names = {self.sara: SARA, self.derek: DEREK}

            async def video(
                conversation_id: uuid.UUID,
                *,
                owner: uuid.UUID,
                label: str | None = None,
                shot: int | None,
                status: str,
                created_at: datetime,
                submitted_at: datetime | None = None,
                finished_at: datetime | None = None,
                video_id: uuid.UUID | None = None,
                edit_of: uuid.UUID | None = None,
                metadata: dict[str, Any] | None = None,
            ) -> uuid.UUID:
                job_id = video_id or uuid.uuid4()
                req: dict[str, Any] = {
                    "model": "m",
                    "prompt": "p",
                    "user_name": label or names[owner],
                }
                if edit_of is not None:
                    req.update(range_start_ms=1000, range_end_ms=4000)
                await conn.execute(
                    text(
                        "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id,"
                        " kind, operation, provider, request, status, shot_index, metadata,"
                        " source_job_id, root_job_id, created_at, submitted_at, finished_at)"
                        " VALUES (:id, :owner, :conversation_id, :kind, :operation, 'test',"
                        " CAST(:request AS jsonb), :status, :shot, CAST(:metadata AS jsonb),"
                        " :edit_of, :edit_of, :created_at, :submitted_at, :finished_at)"
                    ),
                    dict(
                        id=job_id,
                        kind=KIND_VIDEO,
                        operation=OPERATION_GENERATE,
                        owner=owner,
                        conversation_id=conversation_id,
                        request=json.dumps(req),
                        status=status,
                        shot=shot,
                        metadata=None if metadata is None else json.dumps(metadata),
                        edit_of=edit_of,
                        created_at=created_at,
                        submitted_at=submitted_at,
                        finished_at=finished_at,
                    ),
                )
                return job_id

            async def master(
                master_id: uuid.UUID,
                conversation_id: uuid.UUID,
                *,
                root: uuid.UUID,
                shot: int,
                created_at: datetime,
            ) -> None:
                edit = await video(
                    conversation_id,
                    owner=self.sara,
                    shot=shot,
                    status=STATUS_COMPLETED,
                    created_at=created_at - timedelta(minutes=1),
                    finished_at=created_at - timedelta(seconds=30),
                    edit_of=root,
                )
                seg = {
                    "sourceJobId": str(edit),
                    "url": "https://example.test/e.mp4",
                    "start": 0,
                    "end": 3,
                }
                await conn.execute(
                    text(
                        "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id,"
                        " kind, operation, provider, request, status, shot_index, source_job_id,"
                        " root_job_id, output, created_at, submitted_at, finished_at)"
                        " VALUES (:id, :owner, :conversation_id, :kind, :operation, 'test',"
                        " CAST(:request AS jsonb), :status, :shot, :root, :root,"
                        " jsonb_build_object('url', 'https://example.test/master.mp4'),"
                        " :at, :at, :at)"
                    ),
                    dict(
                        id=master_id,
                        owner=self.sara,
                        conversation_id=conversation_id,
                        kind=KIND_VIDEO,
                        operation=OPERATION_COMPOSE,
                        request=json.dumps({"segments": [seg]}),
                        status=STATUS_COMPLETED,
                        shot=shot,
                        root=root,
                        at=created_at,
                    ),
                )

            async def usage(
                conversation_id: uuid.UUID,
                model: str,
                *,
                requests: int,
                input_tokens: int,
                cache_read: int,
                cache_write: int,
                output: int,
                at: datetime,
            ) -> None:
                await conn.execute(
                    text(
                        "INSERT INTO agent_runtime.conversation_usage (conversation_id, model_name,"
                        " requests, input_tokens, cache_read_tokens, cache_write_tokens,"
                        " output_tokens, recorded_at)"
                        " VALUES (:cid, :model, :requests, :inp, :cr, :cw, :out, :at)"
                    ),
                    dict(
                        cid=str(conversation_id),
                        model=model,
                        requests=requests,
                        inp=input_tokens,
                        cr=cache_read,
                        cw=cache_write,
                        out=output,
                        at=at,
                    ),
                )

            await conversation(
                self.c1,
                owner=self.sara,
                task_id=self.task,
                created_at=ago(hours=3),
                updated_at=ago(minutes=40),
            )
            await plant.prompt(self.c1, user_name=SARA, at=self.c1_agent_job_at)
            for shot, status, c_m, s_m, f_m, vid, meta, edit_of in (
                (1, STATUS_COMPLETED, 100, 99, 90, self.c1_shot1_video, None, None),
                (1, STATUS_COMPLETED, 95, 94, 85, None, None, None),
                (2, STATUS_FAILED, 80, None, 75, None, None, None),
                (2, STATUS_COMPLETED, 70, 69, 60, self.c1_shot2_video, None, None),
                (2, STATUS_COMPLETED, 50, 49, 40, None, None, None),
                (None, STATUS_COMPLETED, 10, None, 5, self.missing_shot_video, {"shot": 1}, None),
                (None, STATUS_COMPLETED, 8, None, 4, None, None, self.missing_shot_video),
            ):
                await video(
                    self.c1,
                    owner=self.sara,
                    shot=shot,
                    status=status,
                    created_at=ago(minutes=c_m),
                    submitted_at=None if s_m is None else ago(minutes=s_m),
                    finished_at=ago(minutes=f_m),
                    video_id=vid,
                    metadata=meta,
                    edit_of=edit_of,
                )
            await master(
                self.c1_shot2_master,
                self.c1,
                root=self.c1_shot2_video,
                shot=2,
                created_at=ago(minutes=30),
            )
            await plant.download(self.c1_shot1_video, user_id=self.sara)
            await plant.download(self.c1_shot1_video, user_id=self.derek)
            await plant.download(self.c1_shot2_master, user_id=self.sara)
            await usage(
                self.c1,
                "m-a",
                requests=4,
                input_tokens=1000,
                cache_read=500,
                cache_write=100,
                output=200,
                at=ago(minutes=45),
            )
            await usage(
                self.c1,
                "m-b",
                requests=1,
                input_tokens=100,
                cache_read=0,
                cache_write=0,
                output=50,
                at=ago(minutes=44),
            )

            await conversation(
                self.c2,
                owner=self.derek,
                task_id=self.task,
                created_at=self.c2_created_at,
                updated_at=ago(hours=3),
            )
            await video(
                self.c2,
                owner=self.derek,
                label=SARA,
                shot=1,
                status=STATUS_COMPLETED,
                created_at=ago(hours=4),
                submitted_at=ago(hours=4) + timedelta(minutes=1),
                finished_at=ago(hours=3),
            )
            await video(
                self.c2,
                owner=self.derek,
                label=SARA,
                shot=2,
                status=STATUS_SUBMITTED,
                created_at=ago(hours=3),
                submitted_at=ago(hours=3),
                video_id=self.stuck_video,
            )

            await conversation(
                self.c3,
                owner=self.sara,
                task_id=None,
                created_at=ago(hours=30),
                updated_at=ago(hours=28),
            )
            await plant.prompt(self.c3, user_name=SARA, at=ago(hours=29))
            await video(
                self.c3,
                owner=self.sara,
                shot=1,
                status=STATUS_COMPLETED,
                created_at=ago(hours=29),
                submitted_at=ago(hours=29) + timedelta(minutes=1),
                finished_at=ago(hours=28),
            )
            await usage(
                self.c3,
                "m-a",
                requests=2,
                input_tokens=300,
                cache_read=100,
                cache_write=0,
                output=60,
                at=ago(hours=28),
            )

            await conversation(
                self.c4,
                owner=self.derek,
                task_id=self.task,
                created_at=ago(hours=49),
                updated_at=ago(hours=48),
            )
            await plant.prompt(self.c4, user_name=DEREK, at=ago(hours=49))

            await conversation(
                self.c5,
                owner=self.sara,
                task_id=None,
                created_at=ago(hours=2),
                updated_at=ago(hours=1),
                deleted_at=ago(hours=1),
            )
            await plant.prompt(self.c5, user_name=EVA, at=ago(minutes=90))

            for _ in range(3):
                await conversation(
                    uuid.uuid4(),
                    owner=self.derek,
                    task_id=self.stuck_task,
                    created_at=ago(hours=6),
                    updated_at=ago(hours=6),
                )


@pytest.fixture
async def seed(engine: AsyncEngine) -> Seed:
    planted = Seed()
    await planted.plant(engine)
    return planted


async def executions_by_id(service: AuditService) -> dict[uuid.UUID, ExecutionOut]:
    page = await service.executions(since=ago(days=3), limit=100)
    return {item.conversation_id: item for item in page.items}


class TestReadOnlyReports:
    """只读聚合查询共用同一份类级 Seed，省去重复清空与重灌。"""

    @pytest.fixture(scope="class")
    @classmethod
    def shared_seed(cls, migrated_pg: str) -> Seed:
        planted = Seed()

        async def _setup() -> None:
            eng = build_engine(migrated_pg)
            try:
                async with eng.begin() as conn:
                    await reset_database(conn)
                await planted.plant(eng)
            finally:
                await eng.dispose()

        asyncio.run(_setup())
        return planted

    @pytest.fixture
    async def ro_reports(self, migrated_pg: str, shared_seed: Seed) -> AsyncGenerator[FreshReports]:
        eng = build_engine(migrated_pg)
        try:
            async with audit_reports(eng) as found:
                yield found
        finally:
            await eng.dispose()

    @pytest.fixture
    def ro_service(self, ro_reports: FreshReports) -> AuditService:
        return AuditService(ro_reports)

    async def test_overall_window_empty_scope_and_attempt_distribution(
        self, ro_reports: FreshReports, shared_seed: Seed
    ) -> None:
        overall = await ro_reports.overall(Scope(since=EVER))
        assert overall.completed_videos == 7
        assert (overall.delivered_tasks, overall.delivered_orphan_conversations) == (1, 1)
        assert (overall.deliveries, overall.producers) == (2, 2)
        assert (overall.shots, overall.attempts, overall.one_take_shots) == (4, 6, 2)
        assert (overall.attempts_per_shot, overall.one_take_rate) == (1.5, 0.5)
        assert (overall.runs, overall.delivered_conversations) == (4, 3)
        assert overall.cycle_seconds is not None
        assert (overall.cycle_seconds.avg, overall.cycle_seconds.median) == (5900, 6900)
        assert overall.cycle_seconds.p90 == pytest.approx(7140)
        assert overall.upstream_seconds is not None and overall.upstream_seconds.avg == 1540
        assert (
            overall.usage.requests,
            overall.usage.input_tokens,
            overall.usage.cache_read_tokens,
            overall.usage.cache_write_tokens,
            overall.usage.output_tokens,
        ) == (7, 1400, 600, 100, 310)
        assert overall.usage.cache_hit_rate == pytest.approx(600 / 2100)
        assert overall.tokens_per_delivery == 2410 / 2
        assert (overall.downloaded_videos, overall.effective_rate) == (2, 2 / 7)

        recent = await ro_reports.overall(Scope(since=ago(hours=2)))
        assert (
            recent.completed_videos,
            recent.delivered_tasks,
            recent.delivered_orphan_conversations,
        ) == (
            5,
            1,
            0,
        )
        assert (recent.shots, recent.attempts, recent.one_take_shots) == (2, 4, 0)
        assert (recent.downloaded_videos, recent.effective_rate) == (2, 2 / 5)
        assert (recent.runs, recent.delivered_conversations, recent.usage.requests) == (2, 1, 5)
        assert recent.cycle_seconds is not None and recent.cycle_seconds.avg == 6900

        nothing = await ro_reports.overall(Scope(since=EVER, user_name="Nobody"))
        assert (
            nothing.completed_videos,
            nothing.deliveries,
            nothing.cycle_seconds,
            nothing.usage.requests,
        ) == (
            0,
            0,
            None,
            0,
        )

        assert [
            (r.attempts, r.shots) for r in await ro_reports.attempt_distribution(Scope(since=EVER))
        ] == [
            (1, 2),
            (2, 2),
        ]
        assert [
            (r.attempts, r.shots)
            for r in await ro_reports.attempt_distribution(Scope(since=ago(hours=2)))
        ] == [(2, 2)]
        assert [
            (r.attempts, r.shots)
            for r in await ro_reports.attempt_distribution(Scope(since=EVER, user_name=DEREK))
        ] == [(1, 1)]
        assert await ro_reports.attempt_distribution(Scope(since=EVER, user_name="Nobody")) == []

    async def test_by_user_by_period_and_executions_with_downloaded_videos(
        self, ro_reports: FreshReports, ro_service: AuditService, shared_seed: Seed
    ) -> None:
        by_user = await ro_reports.by_user(Scope(since=EVER))
        assert set(by_user) == {SARA, DEREK, EVA}
        sara, derek, eva = by_user[SARA], by_user[DEREK], by_user[EVA]
        assert (
            sara.completed_videos,
            sara.deliveries,
            sara.shots,
            sara.attempts,
            sara.one_take_shots,
        ) == (
            6,
            2,
            3,
            5,
            1,
        )
        assert (
            sara.runs,
            sara.delivered_conversations,
            sara.usage.requests,
            sara.downloaded_videos,
            sara.effective_rate,
        ) == (
            2,
            2,
            7,
            2,
            2 / 6,
        )
        assert (
            derek.completed_videos,
            derek.deliveries,
            derek.shots,
            derek.attempts,
            derek.one_take_shots,
        ) == (
            1,
            1,
            1,
            1,
            1,
        )
        assert (derek.runs, derek.delivered_conversations, derek.usage.requests) == (1, 1, 0)
        assert (derek.downloaded_videos, derek.effective_rate) == (0, 0)
        assert derek.cycle_seconds is not None and derek.cycle_seconds.avg == 7200
        assert (
            eva.runs,
            eva.deliveries,
            eva.shots,
            eva.usage.requests,
            eva.cycle_seconds,
            eva.effective_rate,
        ) == (
            1,
            0,
            0,
            0,
            None,
            None,
        )

        singapore = ZoneInfo("Asia/Singapore")
        since = ago(days=3)
        period_rows = await ro_reports.by_period(
            Scope(since=since), bucket="day", timezone="Asia/Singapore"
        )
        starts = [row.period_start.astimezone(singapore) for row in period_rows]
        assert len(starts) == 4 and all(s.hour == 0 for s in starts)
        assert starts[0].date() == since.astimezone(singapore).date()
        assert all(later - earlier == timedelta(days=1) for earlier, later in pairwise(starts))
        assert (
            sum(r.metrics.completed_videos for r in period_rows),
            sum(r.metrics.shots for r in period_rows),
            sum(r.metrics.downloaded_videos for r in period_rows),
            sum(r.metrics.runs for r in period_rows),
            sum(r.metrics.delivered_conversations for r in period_rows),
            sum(r.metrics.usage.requests for r in period_rows),
        ) == (7, 4, 2, 4, 3, 7)
        quiet = [r.metrics for r in period_rows if r.metrics.completed_videos == 0]
        assert quiet and all(
            m.cycle_seconds is None
            and m.upstream_seconds is None
            and m.downloaded_videos == 0
            and m.effective_rate is None
            for m in quiet
        )

        rows = await executions_by_id(ro_service)
        assert set(rows) == {
            shared_seed.c1,
            shared_seed.c2,
            shared_seed.c3,
            shared_seed.c4,
            shared_seed.c5,
        }
        c1, c2, c3, c4, c5 = (
            rows[shared_seed.c1],
            rows[shared_seed.c2],
            rows[shared_seed.c3],
            rows[shared_seed.c4],
            rows[shared_seed.c5],
        )
        assert (c1.user_name, c1.task_id, c1.task_title) == (SARA, shared_seed.task, "夏季连衣裙")
        assert (c1.created_at, c1.started_at, c1.delivered_at, c1.deleted_at) == (
            ago(hours=3),
            shared_seed.c1_agent_job_at,
            ago(minutes=5),
            None,
        )
        # 两个镜各成功两条、各只有一条被下载（镜 2 经合成计入原作），另有一条没镜号的出片，
        # 按条算是 2 / 5。
        assert (
            c1.metrics.completed_videos,
            c1.metrics.downloaded_videos,
            c1.metrics.runs,
            c1.metrics.effective_rate,
        ) == (5, 2, 1, 0.4)
        assert c1.metrics.cycle_seconds is not None and c1.metrics.cycle_seconds.avg == 6900
        assert [(s.shot, s.attempts, s.one_take) for s in c1.shots] == [
            (1, 2, False),
            (2, 2, False),
        ]
        assert [(u.model_name, u.usage.requests) for u in c1.usage] == [("m-a", 4), ("m-b", 1)]
        assert (
            c2.user_name,
            c2.started_at,
            c2.task_title,
            c2.usage,
            c2.metrics.effective_rate,
        ) == (
            DEREK,
            shared_seed.c2_created_at,
            "夏季连衣裙",
            [],
            0,
        )
        assert [(s.shot, s.attempts, s.one_take) for s in c2.shots] == [(1, 1, True)]
        assert (c3.task_id, c3.task_title, c3.metrics.delivered_orphan_conversations) == (
            None,
            None,
            1,
        )
        assert (c4.delivered_at, c4.shots, c4.metrics.runs) == (None, [], 1)
        assert (c5.deleted_at, c5.user_name) == (ago(hours=1), EVA)

        recent_exec = await ro_service.executions(since=ago(hours=4), limit=10)
        by_derek = await ro_service.executions(since=ago(days=3), user_name=DEREK, limit=10)
        assert ([r.conversation_id for r in recent_exec.items], recent_exec.total) == (
            [shared_seed.c5, shared_seed.c1],
            2,
        )
        assert {r.conversation_id for r in by_derek.items} == {shared_seed.c2, shared_seed.c4}


async def test_forks_count_like_any_conversation_but_non_video_or_cut_records_do_not(
    reports: FreshReports, service: AuditService, seed: Seed, engine: AsyncEngine
) -> None:
    before = await reports.overall(Scope(since=EVER))
    at = ago(hours=1)
    grid, cell = uuid.uuid4(), uuid.uuid4()

    async with engine.begin() as conn:
        plant = Plant(conn)
        fork_id = await plant.conversation(
            seed.sara, at=at, task_id=seed.task, title="副本", forked_from=seed.c1
        )
        fork_video = uuid.uuid4()
        await conn.execute(
            text(
                "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, shot_index,"
                " kind, operation, provider, request, status, output, created_at,"
                " submitted_at, finished_at)"
                " VALUES (:id, :owner, :conversation_id, 1, :kind, :operation, 'p',"
                " :request, :status, jsonb_build_object('url', 'https://example.test/copy.mp4'),"
                " :at, :at, :at)"
            ),
            {
                "id": fork_video,
                "owner": seed.sara,
                "conversation_id": fork_id,
                "kind": KIND_VIDEO,
                "operation": OPERATION_GENERATE,
                "status": STATUS_COMPLETED,
                "request": json.dumps({"kind": "video", "user_name": SARA}),
                "at": at,
            },
        )
        await plant.prompt(fork_id, user_name=SARA, at=at)
        await plant.usage(fork_id, tokens=900, at=at, model="test-model", requests=9)
        await plant.download(fork_video, user_id=seed.sara)

    with_fork = await reports.overall(Scope(since=EVER))
    with_fork_users = await reports.by_user(Scope(since=EVER))
    with_fork_executions = await executions_by_id(service)
    assert (
        with_fork.completed_videos - before.completed_videos,
        with_fork.downloaded_videos - before.downloaded_videos,
        with_fork.shots - before.shots,
        with_fork.attempts - before.attempts,
        with_fork.runs - before.runs,
        with_fork.delivered_conversations - before.delivered_conversations,
        with_fork.usage.requests - before.usage.requests,
        with_fork.usage.input_tokens - before.usage.input_tokens,
    ) == (1, 1, 1, 1, 1, 1, 9, 900)
    # 分叉对话挂在原对话的需求单上，件数不变。
    assert with_fork.deliveries == before.deliveries
    fork_row = with_fork_executions[fork_id]
    assert [(s.shot, s.attempts, s.one_take) for s in fork_row.shots] == [(1, 1, True)]
    assert [(u.model_name, u.usage.requests) for u in fork_row.usage] == [("test-model", 9)]
    assert (fork_row.metrics.completed_videos, fork_row.metrics.runs) == (1, 1)

    async with engine.begin() as conn:
        insert = text(
            "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id,"
            " kind, operation, provider, request, status, source_job_id, output,"
            " created_at, submitted_at, finished_at)"
            " VALUES (:id, :owner, :conversation_id, :kind, :operation, :provider,"
            " CAST(:request AS jsonb), :status, :source, CAST(:output AS jsonb),"
            " :at, :at, :finished_at)"
        )
        non_video_rows: list[dict[str, Any]] = [
            {
                "id": grid,
                "kind": KIND_IMAGE,
                "operation": OPERATION_GENERATE,
                "provider": "p",
                "request": '{"prompt": "p"}',
                "status": STATUS_COMPLETED,
                "source": None,
                "output": json.dumps({"url": f"https://example.test/{grid}"}),
                "finished_at": at,
            },
            {
                "id": cell,
                "kind": KIND_IMAGE,
                "operation": OPERATION_CUT,
                "provider": "p",
                "request": None,
                "status": STATUS_COMPLETED,
                "source": grid,
                "output": json.dumps({"url": f"https://example.test/{cell}"}),
                "finished_at": at,
            },
        ]
        for status, sentences in (
            (STATUS_COMPLETED, '{"sentences": []}'),
            (STATUS_FAILED, None),
            (STATUS_SUBMITTED, None),
        ):
            non_video_rows.append(
                {
                    "id": uuid.uuid4(),
                    "kind": KIND_SUBTITLE,
                    "operation": OPERATION_GENERATE,
                    "provider": "qwen_asr",
                    "request": json.dumps({"model": "m", "videoUrl": "https://example.test/v"}),
                    "status": status,
                    "source": seed.c1_shot1_video,
                    "output": sentences,
                    "finished_at": None if status == STATUS_SUBMITTED else at,
                }
            )
        for status in (STATUS_COMPLETED, STATUS_FAILED, STATUS_SUBMITTED):
            non_video_rows.append(
                {
                    "id": uuid.uuid4(),
                    "kind": KIND_AUDIO,
                    "operation": OPERATION_GENERATE,
                    "provider": "qwen_music",
                    "request": json.dumps({"model": "m", "prompt": "轻快"}),
                    "status": status,
                    "source": None,
                    "output": json.dumps(
                        {"url": "https://example.test/m.m4a", "duration_ms": 30_000}
                    )
                    if status == STATUS_COMPLETED
                    else None,
                    "finished_at": None if status == STATUS_SUBMITTED else at,
                }
            )
        for row in non_video_rows:
            await conn.execute(
                insert, {"owner": seed.sara, "conversation_id": seed.c1, "at": at, **row}
            )

    assert await reports.overall(Scope(since=EVER)) == with_fork
    assert await reports.by_user(Scope(since=EVER)) == with_fork_users
    assert await executions_by_id(service) == with_fork_executions


async def test_videos_of_an_owner_without_username_count_overall_only(
    reports: FreshReports, service: AuditService, seed: Seed, engine: AsyncEngine
) -> None:
    before = await reports.overall(Scope(since=EVER))
    before_users = set(await reports.by_user(Scope(since=EVER)))
    bare, conversation_id, unmarked = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    at = ago(hours=1)
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO iclip.users (id, email, hashed_password, is_active, is_superuser,"
                " is_verified, display_name, avatar_url, roles, direct_permissions, city,"
                " job_title, departments)"
                " VALUES (:id, :email, 'x', true, false, true, '撞名的人', '',"
                " '[\"editor\"]'::jsonb, '[]'::jsonb, '', '', '[]'::jsonb)"
            ),
            {"id": bare, "email": f"{bare}@example.test"},
        )
        await conn.execute(
            text(
                "INSERT INTO iclip.conversations (id, owner_user_id, agent_id, title, created_at,"
                " updated_at) VALUES (:id, :owner, 'agent', '没有用户名', :at, :at)"
            ),
            {"id": conversation_id, "owner": bare, "at": at},
        )
        await open_session(conn, conversation_id)
        for video_id, shot in ((uuid.uuid4(), 1), (unmarked, None)):
            await conn.execute(
                text(
                    "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id,"
                    " shot_index, kind, operation, provider, request, status, output,"
                    " created_at, submitted_at, finished_at)"
                    " VALUES (:id, :owner, :conversation_id, :shot, :kind, :operation, 'p',"
                    " :request, :status, jsonb_build_object('url', 'https://example.test/bare.mp4'),"
                    " :at, :at, :at)"
                ),
                {
                    "id": video_id,
                    "owner": bare,
                    "conversation_id": conversation_id,
                    "shot": shot,
                    "kind": KIND_VIDEO,
                    "operation": OPERATION_GENERATE,
                    "status": STATUS_COMPLETED,
                    "request": json.dumps({"model": "m", "prompt": "p", "user_name": "Ghost"}),
                    "at": at,
                },
            )

    after = await reports.overall(Scope(since=EVER))
    rows = await reports.by_user(Scope(since=EVER))
    executions = await executions_by_id(service)
    assert after.completed_videos == before.completed_videos + 2
    assert after.producers == before.producers and set(rows) == before_users
    assert executions[conversation_id].user_name is None
    assert [(shot.shot, shot.attempts) for shot in executions[conversation_id].shots] == [(1, 1)]
