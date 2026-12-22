"""Alembic 环境：URL 来自 attributes（测试程序化注入优先）或 DATABASE_URL。"""

from __future__ import annotations

import asyncio
import os

from alembic import context
from alembic.runtime.environment import NameFilterParentNames, NameFilterType
from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection

from iclip.domains.identity.infra_sql import Base
from iclip.platform.db.engine import build_engine
from iclip.platform.db.schema import DB_SCHEMA

target_metadata = Base.metadata


def _database_url() -> str:
    url = context.config.attributes.get("sqlalchemy_url") or os.environ.get("DATABASE_URL", "")
    if not url:
        raise RuntimeError("缺少数据库连接串：attributes['sqlalchemy_url'] 或 DATABASE_URL")
    return url


def _include_name(
    name: str | None, type_: NameFilterType, parent_names: NameFilterParentNames
) -> bool:
    return type_ != "schema" or name == DB_SCHEMA


def _run_migrations(connection: Connection) -> None:
    # CREATE SCHEMA IF NOT EXISTS 先查库级建 schema 权限，schema 已建好时也会被拒。
    if not inspect(connection).has_schema(DB_SCHEMA):
        connection.execute(text(f"CREATE SCHEMA {DB_SCHEMA}"))
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        version_table_schema=DB_SCHEMA,
        include_schemas=True,
        include_name=_include_name,
    )
    with context.begin_transaction():
        context.run_migrations()


async def _run_async() -> None:
    engine = build_engine(_database_url())
    try:
        async with engine.connect() as connection:
            await connection.run_sync(_run_migrations)
            await connection.commit()
    finally:
        await engine.dispose()


def _run() -> None:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        asyncio.run(_run_async())
        return
    # 已在事件循环内（如异步测试进程）：另起线程独立跑一个 loop。
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=1) as pool:
        pool.submit(asyncio.run, _run_async()).result()


if context.is_offline_mode():
    raise RuntimeError("不支持 offline 模式：迁移必须在真实数据库上执行")

_run()
