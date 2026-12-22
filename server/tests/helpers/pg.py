from __future__ import annotations

import re
import warnings
from collections.abc import AsyncGenerator, Sequence
from contextlib import asynccontextmanager
from pathlib import Path

import psycopg
from agent_runtime.migrations.runner import upgrade as upgrade_runtime
from alembic import command
from alembic.config import Config as AlembicConfig
from psycopg import sql as psycopg_sql
from sqlalchemy import text
from sqlalchemy.engine import URL, make_url
from sqlalchemy.ext.asyncio import AsyncConnection
from sqlalchemy.pool import NullPool

from iclip.platform.db.engine import build_engine

SERVER_DIR = Path(__file__).resolve().parents[2]

APP_TABLES = (
    "iclip.users",
    "iclip.oauth_accounts",
    "iclip.api_keys",
    "iclip.conversations",
    "iclip.agent_previews",
    "iclip.collections",
    "iclip.tasks",
    "iclip.task_products",
    "iclip.task_deliveries",
    "iclip.task_references",
    "iclip.publications",
    "iclip.publication_daily_metrics",
    "iclip.generation_jobs",
    "iclip.group_video_models",
    "iclip.media_uploads",
    "iclip.tracking_events",
    "iclip.conversation_feedback",
    "iclip.inspiration_videos",
    "iclip.references",
    "iclip.reference_videos",
    "iclip.reference_audios",
    "iclip.library_entries",
    "iclip.library_entry_tags",
    "iclip.mcp_oauth_clients",
    "iclip.mcp_oauth_requests",
    "iclip.mcp_oauth_tokens",
)

AGENT_RUNTIME_TABLES = (
    "agent_runtime.runs",
    "agent_runtime.events",
    "agent_runtime.snapshots",
    "agent_runtime.snapshot_messages",
    "agent_runtime.snapshot_instructions",
    "agent_runtime.snapshot_idempotency_keys",
    "agent_runtime.conversation_heads",
    "agent_runtime.tool_effects",
    "agent_runtime.media",
    "agent_runtime.agent_jobs",
    "agent_runtime.agent_job_runs",
    "agent_runtime.conversation_usage",
    "agent_runtime.workspace_files",
    "agent_runtime.sessions",
    "agent_runtime.skills",
    "agent_runtime.skill_draft_files",
    "agent_runtime.skill_versions",
    "agent_runtime.skill_version_files",
    "agent_runtime.model_providers",
    "agent_runtime.provider_credentials",
    "agent_runtime.provider_models",
    "agent_runtime.default_models",
    "agent_runtime.mcp_servers",
    "agent_runtime.mcp_user_connections",
    "agent_runtime.mcp_oauth_states",
    "agent_runtime.agents",
    "agent_runtime.agent_drafts",
    "agent_runtime.agent_versions",
    "agent_runtime.agent_revisions",
    "agent_runtime.agent_skill_bindings",
    "agent_runtime.agent_version_skills",
)

LOCK_TIMEOUT = "10s"


def run_migrations(url: str) -> None:
    """把后端与运行时的迁移都升到最新。"""
    cfg = AlembicConfig(str(SERVER_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER_DIR / "migrations"))
    cfg.attributes["sqlalchemy_url"] = url
    command.upgrade(cfg, "head")
    upgrade_runtime(url)


async def truncate_clean(
    conn: AsyncConnection, tables: Sequence[str], *, cascade: bool = False
) -> None:
    holders = (
        await conn.execute(
            text(
                "SELECT DISTINCT l.pid, a.state, left(a.query, 160) AS query "
                "FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid "
                "WHERE l.locktype = 'relation' AND l.pid <> pg_backend_pid() "
                "AND a.datname = current_database() "
                "AND l.relation = ANY(CAST(:tables AS text[])::regclass[])"
            ),
            {"tables": list(tables)},
        )
    ).all()
    for pid, state, query in holders:
        await conn.execute(text("SELECT pg_terminate_backend(:pid)"), {"pid": pid})
        warnings.warn(
            f"上一个用例遗留的数据库会话（pid={pid}，state={state!r}）还握着表锁，已踢掉；"
            f"它当时在跑：{query}",
            stacklevel=2,
        )
    await conn.execute(text(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'"))
    await conn.execute(text(f"TRUNCATE {', '.join(tables)}{' CASCADE' if cascade else ''}"))


async def reset_database(conn: AsyncConnection) -> None:
    await truncate_clean(conn, (*APP_TABLES, *AGENT_RUNTIME_TABLES))


@asynccontextmanager
async def connected(url: str) -> AsyncGenerator[AsyncConnection]:
    engine = build_engine(url, poolclass=NullPool)
    try:
        async with engine.begin() as conn:
            yield conn
    finally:
        await engine.dispose()


_WORKER_ID_RE = re.compile(r"^[a-z0-9_]+$")


def _admin_dsn(url: URL) -> str:
    return url.set(drivername="postgresql", database="postgres").render_as_string(
        hide_password=False
    )


def clone_worker_database(template_url: str, worker_id: str) -> str:
    """从已迁移的模板库克隆一份按 xdist worker 隔离的测试库，返回对应连接串。"""
    if not _WORKER_ID_RE.fullmatch(worker_id):
        raise ValueError(f"非法的 pytest-xdist worker_id: {worker_id!r}")
    parsed = make_url(template_url)
    template_db = parsed.database
    if not template_db:
        raise ValueError("TEST_DATABASE_URL 必须包含数据库名")
    worker_db = f"{template_db}_{worker_id}"
    with psycopg.connect(_admin_dsn(parsed), autocommit=True) as conn:
        # 确保模板库上没有迁移阶段的残留连接，否则 CREATE DATABASE ... TEMPLATE 会报错。
        conn.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
            "WHERE datname = %s AND pid <> pg_backend_pid()",
            (template_db,),
        )
        conn.execute(
            psycopg_sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(
                psycopg_sql.Identifier(worker_db)
            )
        )
        conn.execute(
            psycopg_sql.SQL("CREATE DATABASE {} TEMPLATE {}").format(
                psycopg_sql.Identifier(worker_db),
                psycopg_sql.Identifier(template_db),
            )
        )
    return parsed.set(database=worker_db).render_as_string(hide_password=False)


def drop_worker_database(worker_url: str) -> None:
    parsed = make_url(worker_url)
    worker_db = parsed.database
    if not worker_db:
        return
    with psycopg.connect(_admin_dsn(parsed), autocommit=True) as conn:
        conn.execute(
            psycopg_sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(
                psycopg_sql.Identifier(worker_db)
            )
        )


__all__ = [
    "AGENT_RUNTIME_TABLES",
    "APP_TABLES",
    "LOCK_TIMEOUT",
    "clone_worker_database",
    "connected",
    "drop_worker_database",
    "reset_database",
    "run_migrations",
    "truncate_clean",
]
