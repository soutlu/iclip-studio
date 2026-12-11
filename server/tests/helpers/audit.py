from __future__ import annotations

import json
import uuid
from collections import Counter
from collections.abc import AsyncGenerator, Mapping, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any, Final

import httpx
from agent_runtime.http.app import create_app
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from iclip.app.bootstrap import VIDEO_APP_ID
from iclip.domains.audit.models import OverviewBucket, Scope
from iclip.domains.audit.reports_pg import PgAuditReports
from iclip.domains.audit.runtime_facts import RuntimeStats
from iclip.domains.audit.schemas import (
    AttemptBucketOut,
    MetricsOut,
    PeriodMetricsOut,
    TopShotOut,
)
from iclip.domains.generation.models import STATUS_COMPLETED
from iclip.domains.generation.schemas import KIND_VIDEO, OPERATION_GENERATE
from iclip.domains.tracking.models import VIDEO_DOWNLOADED
from iclip.platform.runtime_api.app_wire import (
    PromptStatsOut,
    RunStatsOut,
    SessionStatsOut,
    StatsQueryIn,
    StatsSessionsIn,
    UsageStatsOut,
)
from iclip.platform.runtime_api.client import RuntimeClient
from tests.helpers.app import RUNTIME_SERVICE_URL, make_runtime_config
from tests.helpers.runtime_backed import RUNTIME_APP_KEY, runtime_settings

EVER: Final = datetime(2000, 1, 1, tzinfo=UTC)


async def open_session(conn: AsyncConnection, conversation_id: uuid.UUID) -> None:
    await conn.execute(
        text("INSERT INTO agent_runtime.sessions (id, app_id) VALUES (:id, :app_id)"),
        {"id": conversation_id, "app_id": VIDEO_APP_ID},
    )


class CountingRuntimeClient(RuntimeClient):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.stats_calls: Counter[str] = Counter()

    async def stats_prompts(self, body: StatsQueryIn) -> PromptStatsOut:
        self.stats_calls["prompts"] += 1
        return await super().stats_prompts(body)

    async def stats_runs(self, body: StatsQueryIn) -> RunStatsOut:
        self.stats_calls["runs"] += 1
        return await super().stats_runs(body)

    async def stats_usage(self, body: StatsQueryIn) -> UsageStatsOut:
        self.stats_calls["usage"] += 1
        return await super().stats_usage(body)

    async def stats_sessions(self, body: StatsSessionsIn) -> SessionStatsOut:
        self.stats_calls["sessions"] += 1
        return await super().stats_sessions(body)


@asynccontextmanager
async def audit_runtime_client(engine: AsyncEngine) -> AsyncGenerator[CountingRuntimeClient]:
    runtime = create_app(
        runtime_settings(make_runtime_config(), engine, hooks=False), plugins={}, engine=engine
    )
    async with CountingRuntimeClient(
        RUNTIME_SERVICE_URL, RUNTIME_APP_KEY, transport=httpx.ASGITransport(app=runtime)
    ) as client:
        yield client


class FreshReports(PgAuditReports):
    async def overall(self, scope: Scope) -> MetricsOut:
        async with self.snapshot(scope) as snapshot:
            return await snapshot.overall(scope)

    async def by_user(self, scope: Scope) -> Mapping[str, MetricsOut]:
        async with self.snapshot(scope) as snapshot:
            return await snapshot.by_user(scope)

    async def by_period(
        self, scope: Scope, *, bucket: OverviewBucket, timezone: str
    ) -> Sequence[PeriodMetricsOut]:
        async with self.snapshot(scope) as snapshot:
            return await snapshot.by_period(scope, bucket=bucket, timezone=timezone)

    async def attempt_distribution(self, scope: Scope) -> Sequence[AttemptBucketOut]:
        async with self.snapshot(scope) as snapshot:
            return await snapshot.attempt_distribution(scope)

    async def top_shots(self, scope: Scope, *, limit: int) -> Sequence[TopShotOut]:
        async with self.snapshot(scope) as snapshot:
            return await snapshot.top_shots(scope, limit=limit)


@asynccontextmanager
async def audit_reports(engine: AsyncEngine) -> AsyncGenerator[FreshReports]:
    async with audit_runtime_client(engine) as client:
        yield FreshReports(engine, RuntimeStats(client))


class Plant:
    def __init__(self, conn: AsyncConnection) -> None:
        self._conn = conn
        self._names: dict[uuid.UUID, str] = {}

    async def user(self, name: str) -> uuid.UUID:
        user_id = uuid.uuid4()
        await self._conn.execute(
            text(
                "INSERT INTO iclip.users (id, username, email, hashed_password, is_active,"
                " is_superuser, is_verified, display_name, avatar_url, roles,"
                " direct_permissions, city, job_title, departments)"
                " VALUES (:id, :name, :email, 'x', true, false, true, :name, '',"
                " '[\"editor\"]'::jsonb, '[]'::jsonb, '', '', '[]'::jsonb)"
            ),
            {"id": user_id, "name": name, "email": f"{name}@example.test"},
        )
        self._names[user_id] = name
        return user_id

    async def task(
        self, creator: uuid.UUID, *, at: datetime, title: str | None = None
    ) -> uuid.UUID:
        task_id = uuid.uuid4()
        await self._conn.execute(
            text(
                "INSERT INTO iclip.tasks (id, title, status, priority, creator_user_id, inputs,"
                " created_at, updated_at)"
                " VALUES (:id, :title, 'draft', 0, :creator, '{}'::jsonb, :at, :at)"
            ),
            {"id": task_id, "title": title or f"单 {task_id}", "creator": creator, "at": at},
        )
        return task_id

    async def conversation(
        self,
        owner: uuid.UUID,
        *,
        at: datetime,
        task_id: uuid.UUID | None = None,
        title: str | None = None,
        deleted_at: datetime | None = None,
        forked_from: uuid.UUID | None = None,
        api_key_id: uuid.UUID | None = None,
        same_as: uuid.UUID | None = None,
    ) -> uuid.UUID:
        conversation_id = uuid.uuid4()
        await self._conn.execute(
            text(
                "INSERT INTO iclip.conversations (id, owner_user_id, agent_id, title, task_id,"
                " created_at, updated_at, deleted_at, forked_from, fork_turn, api_key_id,"
                " same_as)"
                " VALUES (:id, :owner, 'agent', :title, :task_id, :at, :at, :deleted_at,"
                " :forked_from, :fork_turn, :api_key_id, :same_as)"
            ),
            {
                "api_key_id": api_key_id,
                "same_as": same_as,
                "id": conversation_id,
                "owner": owner,
                "title": title or f"对话 {conversation_id}",
                "task_id": task_id,
                "at": at,
                "deleted_at": deleted_at,
                "forked_from": forked_from,
                "fork_turn": None if forked_from is None else 1,
            },
        )
        await open_session(self._conn, conversation_id)
        return conversation_id

    async def prompt(self, conversation_id: uuid.UUID, *, user_name: str, at: datetime) -> str:
        prompt_id = f"prm_{uuid.uuid4().hex[:8]}"
        await self._conn.execute(
            text(
                "INSERT INTO agent_runtime.agent_jobs (prompt_id, conversation_id, agent_id,"
                " owner_user_id, user_name, content, status, created_at, finished_at)"
                " VALUES (:prompt_id, :conversation_id, 'agent', :owner, :user_name, '',"
                " 'done', :at, :at)"
            ),
            {
                "prompt_id": prompt_id,
                "conversation_id": str(conversation_id),
                "owner": uuid.uuid4(),
                "user_name": user_name,
                "at": at,
            },
        )
        return prompt_id

    async def run(
        self,
        prompt_id: str,
        *,
        started_at: datetime,
        ended_at: datetime | None,
        end: str = "run_completed",
    ) -> None:
        run_id = f"agent-{uuid.uuid4().hex[:8]}"
        await self._conn.execute(
            text(
                "INSERT INTO agent_runtime.agent_job_runs (run_id, prompt_id, started_at)"
                " VALUES (:run_id, :prompt_id, :at)"
            ),
            {"run_id": run_id, "prompt_id": prompt_id, "at": started_at},
        )
        for kind, at in (("run_started", started_at), (end, ended_at)):
            if at is None:
                continue
            await self._conn.execute(
                text(
                    "INSERT INTO agent_runtime.events (run_id, kind, step_index, timestamp,"
                    " metadata) VALUES (:run_id, :kind, 0, :at, '{}')"
                ),
                {"run_id": run_id, "kind": kind, "at": at},
            )

    async def turn(
        self,
        conversation_id: uuid.UUID,
        *,
        user_name: str,
        started_at: datetime,
        ended_at: datetime | None,
    ) -> None:
        prompt_id = await self.prompt(conversation_id, user_name=user_name, at=started_at)
        await self.run(prompt_id, started_at=started_at, ended_at=ended_at)

    async def video(
        self,
        conversation_id: uuid.UUID | None,
        *,
        owner: uuid.UUID,
        shot: int | None,
        created_at: datetime,
        finished_at: datetime | None = None,
        submitted_at: datetime | None = None,
        status: str = STATUS_COMPLETED,
        duration_ms: int | None = None,
        draft_of: uuid.UUID | None = None,
        api_key_id: uuid.UUID | None = None,
        task_id: uuid.UUID | None = None,
        operation: str = OPERATION_GENERATE,
        source: uuid.UUID | None = None,
        model: str | None = "m",
    ) -> uuid.UUID:
        """``model`` 为空时请求里不写模型。"""
        video_id = uuid.uuid4()
        request: dict[str, Any] = {"prompt": "p", "user_name": self._names[owner]}
        if model is not None:
            request["model"] = model
        if draft_of is not None:
            request |= {"draft_job_id": str(draft_of), "draft_task_id": f"up-{draft_of}"}
        await self._conn.execute(
            text(
                "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, task_id,"
                " kind, operation, provider, request, status, shot_index, source_job_id,"
                " root_job_id, output, created_at, submitted_at, finished_at, api_key_id)"
                " VALUES (:id, :owner, :conversation_id, :task_id, :kind, :operation, 'test',"
                " CAST(:request AS jsonb), :status, :shot, :source, :source,"
                " CAST(:output AS jsonb), :created_at, :submitted_at, :finished_at, :api_key_id)"
            ),
            {
                "id": video_id,
                "api_key_id": api_key_id,
                "owner": owner,
                "conversation_id": conversation_id,
                "task_id": task_id,
                "source": source,
                "kind": KIND_VIDEO,
                "operation": operation,
                "request": json.dumps(request),
                "status": status,
                "shot": shot,
                "output": None if duration_ms is None else json.dumps({"duration_ms": duration_ms}),
                "created_at": created_at,
                "submitted_at": submitted_at,
                "finished_at": finished_at,
            },
        )
        return video_id

    async def download(self, job_id: uuid.UUID, *, user_id: uuid.UUID) -> None:
        await self._conn.execute(
            text(
                "INSERT INTO iclip.tracking_events (id, name, job_id, user_id, occurred_at)"
                " VALUES (:id, :name, :job_id, :user_id, now())"
            ),
            {"id": uuid.uuid4(), "name": VIDEO_DOWNLOADED, "job_id": job_id, "user_id": user_id},
        )

    async def usage(
        self,
        conversation_id: uuid.UUID,
        *,
        tokens: int,
        at: datetime,
        model: str = "m-a",
        requests: int = 1,
    ) -> None:
        await self._conn.execute(
            text(
                "INSERT INTO agent_runtime.conversation_usage (conversation_id, model_name,"
                " requests, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens,"
                " recorded_at)"
                " VALUES (:conversation_id, :model, :requests, :tokens, 0, 0, 0, :at)"
            ),
            {
                "conversation_id": str(conversation_id),
                "model": model,
                "requests": requests,
                "tokens": tokens,
                "at": at,
            },
        )


__all__ = [
    "EVER",
    "CountingRuntimeClient",
    "FreshReports",
    "Plant",
    "audit_reports",
    "audit_runtime_client",
    "open_session",
]
