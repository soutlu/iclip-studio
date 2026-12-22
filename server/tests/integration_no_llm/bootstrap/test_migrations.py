from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config as AlembicConfig
from alembic.script import ScriptDirectory
from sqlalchemy import Column, MetaData, inspect, make_url, text

from iclip.domains.collections.infra_sql import metadata_obj as collections_metadata
from iclip.domains.conversations.infra_sql import metadata_obj as conversations_metadata
from iclip.domains.feedback.infra_sql import metadata_obj as feedback_metadata
from iclip.domains.generation.infra_sql import generation_jobs_table
from iclip.domains.generation.infra_sql import metadata_obj as generation_metadata
from iclip.domains.identity.infra_sql import Base
from iclip.domains.inspirations.infra_sql import metadata_obj as inspirations_metadata
from iclip.domains.mcp_endpoint.infra_sql import metadata_obj as mcp_endpoint_metadata
from iclip.domains.publishing.infra_sql import metadata_obj as publishing_metadata
from iclip.domains.references.infra_sql import metadata_obj as references_metadata
from iclip.domains.tagging.infra_sql import metadata_obj as tagging_metadata
from iclip.domains.tasks.infra_sql import metadata_obj as tasks_metadata
from iclip.domains.tracking.infra_sql import metadata_obj as tracking_metadata
from iclip.domains.uploads.infra_sql import metadata_obj as uploads_metadata
from iclip.platform.db.engine import build_engine
from iclip.platform.db.schema import DB_SCHEMA
from tests.helpers.pg import connected

SERVER_DIR = Path(__file__).resolve().parents[3]

_MODULE_METADATA: tuple[MetaData, ...] = (
    Base.metadata,
    conversations_metadata,
    generation_metadata,
    collections_metadata,
    tasks_metadata,
    inspirations_metadata,
    tracking_metadata,
    references_metadata,
    tagging_metadata,
    uploads_metadata,
    mcp_endpoint_metadata,
    publishing_metadata,
    feedback_metadata,
)


def _columns_in_db(sync_conn: Any) -> dict[str, dict[str, Any]]:
    inspector = inspect(sync_conn)
    return {
        f"{DB_SCHEMA}.{table}": {
            "columns": {
                column["name"]: column["nullable"]
                for column in inspector.get_columns(table, schema=DB_SCHEMA)
            },
            "primary_key": tuple(
                inspector.get_pk_constraint(table, schema=DB_SCHEMA)["constrained_columns"]
            ),
        }
        for table in inspector.get_table_names(schema=DB_SCHEMA)
        if table != "alembic_version"
    }


async def test_alembic_head_matches_orm_metadata(migrated_pg: str) -> None:
    engine = build_engine(migrated_pg)
    try:
        async with engine.connect() as conn:
            actual = await conn.run_sync(_columns_in_db)
    finally:
        await engine.dispose()

    expected = {
        table.fullname: {
            "columns": {column.name: column.nullable for column in table.columns},
            "primary_key": tuple(column.name for column in table.primary_key.columns),
        }
        for metadata in _MODULE_METADATA
        for table in metadata.tables.values()
    }
    assert actual == expected


_INDEXES = text(
    "SELECT c.relname, am.amname,"
    " ARRAY(SELECT pg_get_indexdef(i.indexrelid, k, true)"
    "       FROM generate_series(1, i.indnatts) AS k ORDER BY k),"
    " pg_get_expr(i.indpred, i.indrelid, true)"
    " FROM pg_index i"
    " JOIN pg_class c ON c.oid = i.indexrelid"
    " JOIN pg_am am ON am.oid = c.relam"
    " WHERE i.indrelid = 'iclip.generation_jobs'::regclass AND NOT i.indisprimary"
)


def _generation_jobs_in_db(sync_conn: Any) -> dict[str, Any]:
    inspector = inspect(sync_conn)
    table = generation_jobs_table.name
    return {
        "columns": {
            column["name"]: column["nullable"]
            for column in inspector.get_columns(table, schema=DB_SCHEMA)
        },
        "primary_key": inspector.get_pk_constraint(table, schema=DB_SCHEMA)["constrained_columns"],
        "foreign_keys": {
            fk["name"]: (
                tuple(fk["constrained_columns"]),
                tuple(
                    f"{fk['referred_schema']}.{fk['referred_table']}.{column}"
                    for column in fk["referred_columns"]
                ),
            )
            for fk in inspector.get_foreign_keys(table, schema=DB_SCHEMA)
        },
        "indexes": {
            name: (method, tuple(keys), predicate)
            for name, method, keys, predicate in sync_conn.execute(_INDEXES)
        },
    }


def _generation_jobs_declared() -> dict[str, Any]:
    table = generation_jobs_table
    return {
        "columns": {column.name: column.nullable for column in table.columns},
        "primary_key": [column.name for column in table.primary_key.columns],
        "foreign_keys": {
            fk.name: (
                tuple(column.name for column in fk.columns),
                tuple(element.target_fullname for element in fk.elements),
            )
            for fk in table.foreign_key_constraints
        },
        "indexes": {
            index.name: (
                index.dialect_options["postgresql"]["using"] or "btree",
                tuple(
                    expression.name if isinstance(expression, Column) else str(expression)
                    for expression in index.expressions
                ),
                None
                if index.dialect_options["postgresql"]["where"] is None
                else str(index.dialect_options["postgresql"]["where"]),
            )
            for index in table.indexes
        },
    }


async def test_generation_jobs_matches_its_table_definition(migrated_pg: str) -> None:
    engine = build_engine(migrated_pg)
    try:
        async with engine.connect() as conn:
            actual = await conn.run_sync(_generation_jobs_in_db)
    finally:
        await engine.dispose()

    assert actual == _generation_jobs_declared()


async def _scalar(url: str, sql: str, **params: object) -> Any:
    async with connected(url) as conn:
        return (await conn.execute(text(sql), params)).scalar_one()


async def test_upgrade_runs_without_database_create_privilege_when_the_schema_exists(
    migrated_pg: str,
) -> None:
    role, password = f"migrator_{uuid.uuid4().hex[:8]}", uuid.uuid4().hex
    cfg = AlembicConfig(str(SERVER_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER_DIR / "migrations"))
    cfg.attributes["sqlalchemy_url"] = (
        make_url(migrated_pg)
        .set(username=role, password=password)
        .render_as_string(hide_password=False)
    )
    async with connected(migrated_pg) as conn:
        await conn.execute(text(f"CREATE ROLE {role} LOGIN PASSWORD '{password}'"))
        await conn.execute(text(f"GRANT USAGE ON SCHEMA {DB_SCHEMA} TO {role}"))
        await conn.execute(text(f"GRANT SELECT ON {DB_SCHEMA}.alembic_version TO {role}"))
    try:
        assert not await _scalar(
            migrated_pg,
            "SELECT has_database_privilege(:role, current_database(), 'CREATE')",
            role=role,
        )

        command.upgrade(cfg, "head")

        version = await _scalar(migrated_pg, f"SELECT version_num FROM {DB_SCHEMA}.alembic_version")
        assert version == ScriptDirectory.from_config(cfg).get_current_head()
    finally:
        async with connected(migrated_pg) as conn:
            await conn.execute(text(f"DROP OWNED BY {role}"))
            await conn.execute(text(f"DROP ROLE {role}"))
