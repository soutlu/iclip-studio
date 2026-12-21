from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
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
from iclip.domains.identity.infra_sql import DB_SCHEMA, Base
from iclip.domains.inspirations.infra_sql import metadata_obj as inspirations_metadata
from iclip.domains.mcp_endpoint.infra_sql import metadata_obj as mcp_endpoint_metadata
from iclip.domains.publishing.infra_sql import metadata_obj as publishing_metadata
from iclip.domains.references.infra_sql import metadata_obj as references_metadata
from iclip.domains.tagging.infra_sql import metadata_obj as tagging_metadata
from iclip.domains.tasks.infra_sql import metadata_obj as tasks_metadata
from iclip.domains.tracking.infra_sql import metadata_obj as tracking_metadata
from iclip.domains.uploads.infra_sql import metadata_obj as uploads_metadata
from iclip.platform.db.engine import build_engine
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


_BEFORE_REPORT_REBUILD = "3f6b9d2a8c41"
_BEFORE_TOKEN_COLUMNS = "16f5b71907de"

_REPORT_TEN_COLUMNS = (
    ("user_email", "character varying"),
    ("user_name", "character varying"),
    ("job_id", "uuid"),
    ("started_at", "timestamp without time zone"),
    ("finished_at", "timestamp without time zone"),
    ("model", "text"),
    ("status", "text"),
    ("downloaded", "boolean"),
    ("model_group", "text"),
    ("upstream_model", "text"),
)
_REPORT_HEAD_COLUMNS = (
    *_REPORT_TEN_COLUMNS,
    ("input_tokens", "bigint"),
    ("output_tokens", "bigint"),
)

_REPORT_GRANTS = text(
    "SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END, a.privilege_type,"
    " a.is_grantable"
    " FROM pg_class c"
    " CROSS JOIN LATERAL aclexplode(c.relacl) a"
    " LEFT JOIN pg_roles r ON r.oid = a.grantee"
    " WHERE c.oid = 'iclip.video_generation_report'::regclass"
    " AND (a.grantee = 0 OR r.rolname = :role)"
)

_REPORT_COLUMNS = text(
    "SELECT column_name, data_type FROM information_schema.columns"
    " WHERE table_schema = 'iclip' AND table_name = 'video_generation_report'"
    " ORDER BY ordinal_position"
)


async def _report_state(
    url: str, role: str
) -> tuple[set[tuple[str, str, bool]], tuple[tuple[str, str], ...]]:
    async with connected(url) as conn:
        grants = {(g, p, bool(o)) for g, p, o in await conn.execute(_REPORT_GRANTS, {"role": role})}
        columns = tuple((name, kind) for name, kind in await conn.execute(_REPORT_COLUMNS))
    return grants, columns


async def test_rebuilding_the_report_view_keeps_its_grants(migrated_pg: str) -> None:
    role = f"Report Reader {uuid.uuid4().hex[:8]}"
    quoted = '"' + role + '"'
    cfg = AlembicConfig(str(SERVER_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER_DIR / "migrations"))
    cfg.attributes["sqlalchemy_url"] = migrated_pg
    async with connected(migrated_pg) as conn:
        await conn.execute(text(f"CREATE ROLE {quoted}"))
        await conn.execute(
            text(f"GRANT SELECT ON iclip.video_generation_report TO {quoted} WITH GRANT OPTION")
        )
        await conn.execute(text("GRANT SELECT ON iclip.video_generation_report TO PUBLIC"))
    granted = {(role, "SELECT", True), ("PUBLIC", "SELECT", False)}
    try:
        command.downgrade(cfg, _BEFORE_TOKEN_COLUMNS)
        assert await _report_state(migrated_pg, role) == (granted, _REPORT_TEN_COLUMNS)
        command.upgrade(cfg, "head")
        assert await _report_state(migrated_pg, role) == (granted, _REPORT_HEAD_COLUMNS)
        command.downgrade(cfg, _BEFORE_REPORT_REBUILD)
        grants, columns = await _report_state(migrated_pg, role)
        assert (grants, columns[-1][0]) == (granted, "trial")
        command.upgrade(cfg, "head")
        assert await _report_state(migrated_pg, role) == (granted, _REPORT_HEAD_COLUMNS)
    finally:
        command.upgrade(cfg, "head")
        async with connected(migrated_pg) as conn:
            await conn.execute(text("REVOKE ALL ON iclip.video_generation_report FROM PUBLIC"))
            await conn.execute(text(f"DROP OWNED BY {quoted}"))
            await conn.execute(text(f"DROP ROLE {quoted}"))


_BEFORE_FIXED_OFFSET = "a3b4edfdac06"


async def test_report_times_keep_values_types_and_grants_when_the_offset_becomes_fixed(
    migrated_pg: str,
) -> None:
    role = f"Report Reader {uuid.uuid4().hex[:8]}"
    quoted = '"' + role + '"'
    cfg = AlembicConfig(str(SERVER_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER_DIR / "migrations"))
    cfg.attributes["sqlalchemy_url"] = migrated_pg
    owner, jobs = uuid.uuid4(), [uuid.uuid4(), uuid.uuid4()]
    last_second = datetime(2026, 9, 6, 15, 59, 59, tzinfo=UTC)
    midnight = datetime(2026, 9, 6, 16, tzinfo=UTC)
    report = (
        "SELECT * FROM iclip.video_generation_report WHERE job_id = ANY(:ids) ORDER BY started_at"
    )
    command.downgrade(cfg, _BEFORE_FIXED_OFFSET)
    try:
        async with connected(migrated_pg) as conn:
            await conn.execute(text(f"CREATE ROLE {quoted}"))
            await conn.execute(text(f"GRANT SELECT ON iclip.video_generation_report TO {quoted}"))
            await conn.execute(
                text(
                    "INSERT INTO iclip.users (id, username, email, hashed_password, is_active,"
                    " is_superuser, is_verified, display_name, avatar_url, roles,"
                    " direct_permissions, city, job_title, departments)"
                    " VALUES (:id, 'offset', 'offset@example.test', 'x', true, false,"
                    " true, 'offset', '', '[]'::jsonb, '[]'::jsonb, '', '', '[]'::jsonb)"
                ),
                {"id": owner},
            )
            for job_id, created, finished in (
                (jobs[0], last_second, midnight),
                (jobs[1], midnight, midnight + timedelta(hours=1)),
            ):
                await conn.execute(
                    text(
                        "INSERT INTO iclip.generation_jobs (id, owner_user_id, kind, operation,"
                        " request, status, created_at, finished_at)"
                        " VALUES (:id, :owner, 'video', 'generate', '{\"model\": \"m\"}'::jsonb,"
                        " 'completed', :created, :finished)"
                    ),
                    {"id": job_id, "owner": owner, "created": created, "finished": finished},
                )
        before_state = await _report_state(migrated_pg, role)
        before_rows = await _rows(migrated_pg, report, ids=jobs)

        command.upgrade(cfg, "head")

        assert await _report_state(migrated_pg, role) == before_state
        assert before_state == ({(role, "SELECT", False)}, _REPORT_HEAD_COLUMNS)
        after_rows = await _rows(migrated_pg, report, ids=jobs)
        assert after_rows == before_rows
        assert [(row[3], row[4]) for row in after_rows] == [
            (datetime(2026, 9, 6, 23, 59, 59), datetime(2026, 9, 7)),
            (datetime(2026, 9, 7), datetime(2026, 9, 7, 1)),
        ]
    finally:
        command.upgrade(cfg, "head")
        async with connected(migrated_pg) as conn:
            await conn.execute(text("DELETE FROM iclip.users WHERE id = :id"), {"id": owner})
            await conn.execute(text(f"DROP OWNED BY {quoted}"))
            await conn.execute(text(f"DROP ROLE {quoted}"))


_BEFORE_TASKS_CUTOVER = "e9baf7070575"


async def _scalar(url: str, sql: str, **params: object) -> Any:
    async with connected(url) as conn:
        return (await conn.execute(text(sql), params)).scalar_one()


async def test_tasks_cutover_drops_old_tasks_and_detaches_their_work(migrated_pg: str) -> None:
    cfg = AlembicConfig(str(SERVER_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER_DIR / "migrations"))
    cfg.attributes["sqlalchemy_url"] = migrated_pg
    user_id, task_id, conversation_id, job_id = (uuid.uuid4() for _ in range(4))
    command.downgrade(cfg, _BEFORE_TASKS_CUTOVER)
    try:
        async with connected(migrated_pg) as conn:
            await conn.execute(
                text(
                    "INSERT INTO iclip.users (id, username, email, hashed_password, is_active,"
                    " is_superuser, is_verified, display_name, avatar_url, roles,"
                    " direct_permissions, city, job_title, departments)"
                    " VALUES (:id, 'cutover', 'cutover@example.test', 'x', true, false, true,"
                    " 'cutover', '', '[]'::jsonb, '[]'::jsonb, '', '', '[]'::jsonb)"
                ),
                {"id": user_id},
            )
            await conn.execute(
                text(
                    "INSERT INTO iclip.tasks (id, title, status, priority, creator_user_id,"
                    " inputs, created_at, updated_at)"
                    " VALUES (:id, '旧单', 'draft', 0, :user, '{}'::jsonb, now(), now())"
                ),
                {"id": task_id, "user": user_id},
            )
            await conn.execute(
                text(
                    "INSERT INTO iclip.conversations (id, owner_user_id, agent_id, title, task_id,"
                    " created_at, updated_at)"
                    " VALUES (:id, :user, 'agent', '旧对话', :task, now(), now())"
                ),
                {"id": conversation_id, "user": user_id, "task": task_id},
            )
            await conn.execute(
                text(
                    "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id,"
                    " task_id, kind, operation, status, created_at)"
                    " VALUES (:id, :user, :conversation, :task, 'video', 'generate', 'failed',"
                    " now())"
                ),
                {"id": job_id, "user": user_id, "conversation": conversation_id, "task": task_id},
            )
        conversations = await _scalar(migrated_pg, "SELECT count(*) FROM iclip.conversations")

        command.upgrade(cfg, "head")

        assert await _scalar(migrated_pg, "SELECT count(*) FROM iclip.conversations") == (
            conversations
        )
        assert (
            await _scalar(
                migrated_pg,
                "SELECT task_id FROM iclip.conversations WHERE id = :id",
                id=conversation_id,
            )
            is None
        )
        assert (
            await _scalar(
                migrated_pg, "SELECT task_id FROM iclip.generation_jobs WHERE id = :id", id=job_id
            )
            is None
        )
        assert await _scalar(migrated_pg, "SELECT count(*) FROM iclip.tasks") == 0
        assert await _scalar(migrated_pg, "SELECT count(*) FROM iclip.task_products") == 0
        assert (
            await _scalar(
                migrated_pg,
                "SELECT start_value FROM pg_sequences"
                " WHERE schemaname = 'iclip' AND sequencename = 'task_number_seq'",
            )
            == 10001
        )
    finally:
        command.upgrade(cfg, "head")
        async with connected(migrated_pg) as conn:
            await conn.execute(
                text("DELETE FROM iclip.generation_jobs WHERE id = :id"), {"id": job_id}
            )
            await conn.execute(
                text("DELETE FROM iclip.conversations WHERE id = :id"), {"id": conversation_id}
            )
            await conn.execute(
                text("DELETE FROM iclip.tasks WHERE creator_user_id = :id"), {"id": user_id}
            )
            await conn.execute(text("DELETE FROM iclip.users WHERE id = :id"), {"id": user_id})


_BEFORE_TASK_DELIVERIES = "8c4e2b7d1a53"
_DELIVERED_AT = datetime(2026, 12, 16, 8, 0, tzinfo=UTC)


async def _rows(url: str, sql: str, **params: object) -> list[tuple[Any, ...]]:
    async with connected(url) as conn:
        return [tuple(row) for row in await conn.execute(text(sql), params)]


async def test_task_delivery_videos_become_versions_and_keep_their_ids(migrated_pg: str) -> None:
    cfg = AlembicConfig(str(SERVER_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER_DIR / "migrations"))
    cfg.attributes["sqlalchemy_url"] = migrated_pg
    creator, producer = uuid.uuid4(), uuid.uuid4()
    single, double, link_only = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    single_video, first_video, second_video = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    publication = uuid.uuid4()
    command.downgrade(cfg, _BEFORE_TASK_DELIVERIES)
    try:
        async with connected(migrated_pg) as conn:
            for user_id, name in ((creator, "deliveries-c"), (producer, "deliveries-p")):
                await conn.execute(
                    text(
                        "INSERT INTO iclip.users (id, username, email, hashed_password, is_active,"
                        " is_superuser, is_verified, display_name, avatar_url, roles,"
                        " direct_permissions, city, job_title, departments)"
                        " VALUES (:id, :name, :email, 'x', true, false, true, :name, '',"
                        " '[]'::jsonb, '[]'::jsonb, '', '', '[]'::jsonb)"
                    ),
                    {"id": user_id, "name": name, "email": f"{name}@example.test"},
                )
            for task_id, link in (
                (single, None),
                (double, "https://drive.example.com/two"),
                (link_only, "https://drive.example.com/link"),
            ):
                await conn.execute(
                    text(
                        "INSERT INTO iclip.tasks (id, status, title, creator_user_id,"
                        " producer_user_id, delivery_type, production_method, delivery_url,"
                        " created_at, updated_at, delivered_at)"
                        " VALUES (:id, 'delivered', '旧单', :creator, :producer,"
                        " 'finished_video', 'ai', :link, :at, :at, :at)"
                    ),
                    {
                        "id": task_id,
                        "creator": creator,
                        "producer": producer,
                        "link": link,
                        "at": _DELIVERED_AT,
                    },
                )
            # 后一个视频先插，版本号按 position 而不是插入先后排
            for video_id, task_id, position, file_name in (
                (single_video, single, 0, "旧单.MP4"),
                (second_video, double, 1, "旧单_2.mov"),
                (first_video, double, 0, "旧单_1.mp4"),
            ):
                await conn.execute(
                    text(
                        "INSERT INTO iclip.task_delivery_videos (id, task_id, position, upload_id,"
                        " url, file_name, size_bytes, duration_ms, created_at)"
                        " VALUES (:id, :task_id, :position, :upload_id, :url, :file_name, 9, NULL,"
                        " :at)"
                    ),
                    {
                        "id": video_id,
                        "task_id": task_id,
                        "position": position,
                        "upload_id": uuid.uuid4(),
                        "url": f"https://oss.example.test/{video_id}.mp4",
                        "file_name": file_name,
                        "at": _DELIVERED_AT,
                    },
                )
            await conn.execute(
                text(
                    "INSERT INTO iclip.publications (id, delivery_video_id, task_id, platform,"
                    " account, caption, ai_generated, status, created_by, created_at, updated_at)"
                    " VALUES (:id, :video, :task, 'tiktok', 'acct', '', true, 'published',"
                    " :user, now(), now())"
                ),
                {"id": publication, "video": single_video, "task": single, "user": producer},
            )

        command.upgrade(cfg, "head")

        versions = (
            "SELECT id, version, producer_user_id, delivered_at, delivery_url,"
            " video_url IS NOT NULL, outcome FROM iclip.task_deliveries"
            " WHERE task_id = :task ORDER BY version"
        )
        assert await _rows(migrated_pg, versions, task=single) == [
            (single_video, 1, producer, _DELIVERED_AT, None, True, None)
        ]
        assert await _rows(
            migrated_pg,
            "SELECT d.version FROM iclip.publications p"
            " JOIN iclip.task_deliveries d ON d.id = p.delivery_id WHERE p.id = :id",
            id=publication,
        ) == [(1,)]
        assert await _rows(migrated_pg, versions, task=double) == [
            (first_video, 1, producer, _DELIVERED_AT, None, True, None),
            (second_video, 2, producer, _DELIVERED_AT, "https://drive.example.com/two", True, None),
        ]
        [(link_version, *rest)] = await _rows(migrated_pg, versions, task=link_only)
        assert rest == [1, producer, _DELIVERED_AT, "https://drive.example.com/link", False, None]
        assert link_version not in (single_video, first_video, second_video)
        # 文件名改成标题加版本号，扩展名取原名的并转小写；没有视频的版本没有文件名
        assert await _rows(
            migrated_pg,
            "SELECT file_name FROM iclip.task_deliveries WHERE task_id IN (:a, :b, :c)"
            " ORDER BY file_name NULLS LAST",
            a=single,
            b=double,
            c=link_only,
        ) == [("旧单_V1.mp4",), ("旧单_V1.mp4",), ("旧单_V2.mov",), (None,)]

        # 降级只留每张单最新的一版
        command.downgrade(cfg, _BEFORE_TASK_DELIVERIES)
        restored = await _rows(
            migrated_pg,
            "SELECT id, task_id, position FROM iclip.task_delivery_videos"
            " WHERE task_id IN (:a, :b, :c)",
            a=single,
            b=double,
            c=link_only,
        )
        assert set(restored) == {(single_video, single, 0), (second_video, double, 0)}
        assert await _rows(
            migrated_pg,
            "SELECT status, delivery_url, delivered_at FROM iclip.tasks WHERE id = :id",
            id=double,
        ) == [("delivered", "https://drive.example.com/two", _DELIVERED_AT)]
        assert await _rows(
            migrated_pg,
            "SELECT delivery_video_id FROM iclip.publications WHERE id = :id",
            id=publication,
        ) == [(single_video,)]
    finally:
        command.upgrade(cfg, "head")
        async with connected(migrated_pg) as conn:
            await conn.execute(
                text("DELETE FROM iclip.publications WHERE id = :id"), {"id": publication}
            )
            await conn.execute(
                text("DELETE FROM iclip.tasks WHERE creator_user_id = :id"), {"id": creator}
            )
            await conn.execute(
                text("DELETE FROM iclip.users WHERE id = ANY(:ids)"), {"ids": [creator, producer]}
            )


_BEFORE_BUFFER_POSTS = "6d2f8a4c9e17"
_BUFFER_POST_COLUMNS = ("channel_id", "post_requested_at", "scheduled_at")


async def _publication_columns(url: str) -> tuple[str, ...]:
    rows = await _rows(
        url,
        "SELECT column_name FROM information_schema.columns"
        " WHERE table_schema = 'iclip' AND table_name = 'publications'"
        " AND column_name = ANY(:names) ORDER BY column_name",
        names=list(_BUFFER_POST_COLUMNS),
    )
    return tuple(name for (name,) in rows)


async def test_buffer_post_columns_come_and_go_and_schedules_fall_back_on_downgrade(
    migrated_pg: str,
) -> None:
    cfg = AlembicConfig(str(SERVER_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER_DIR / "migrations"))
    cfg.attributes["sqlalchemy_url"] = migrated_pg
    scheduled, manual = uuid.uuid4(), uuid.uuid4()
    insert = (
        "INSERT INTO iclip.publications (id, delivery_id, task_id, platform, account, caption,"
        " ai_generated, status, created_by, created_at, updated_at)"
        " VALUES (:id, :delivery, :task, 'tiktok', 'acct', '', true, :status, :user, now(), now())"
    )
    try:
        async with connected(migrated_pg) as conn:
            for publication_id, status in ((scheduled, "scheduled"), (manual, "published")):
                await conn.execute(
                    text(insert),
                    {
                        "id": publication_id,
                        "delivery": uuid.uuid4(),
                        "task": uuid.uuid4(),
                        "status": status,
                        "user": uuid.uuid4(),
                    },
                )
            await conn.execute(
                text(
                    "UPDATE iclip.publications SET channel_id = 'chan-fake',"
                    " scheduled_at = now(), post_requested_at = now() WHERE id = :id"
                ),
                {"id": scheduled},
            )

        command.downgrade(cfg, _BEFORE_BUFFER_POSTS)
        assert await _publication_columns(migrated_pg) == ()
        statuses = "SELECT id, status FROM iclip.publications WHERE id = ANY(:ids) ORDER BY status"
        # 旧版本不认识已排期，降级改回发布中
        assert set(await _rows(migrated_pg, statuses, ids=[scheduled, manual])) == {
            (scheduled, "publishing"),
            (manual, "published"),
        }

        command.upgrade(cfg, "head")
        assert await _publication_columns(migrated_pg) == _BUFFER_POST_COLUMNS
        assert await _rows(
            migrated_pg,
            "SELECT channel_id, scheduled_at, post_requested_at FROM iclip.publications"
            " WHERE id = ANY(:ids)",
            ids=[scheduled, manual],
        ) == [(None, None, None), (None, None, None)]
    finally:
        command.upgrade(cfg, "head")
        async with connected(migrated_pg) as conn:
            await conn.execute(
                text("DELETE FROM iclip.publications WHERE id = ANY(:ids)"),
                {"ids": [scheduled, manual]},
            )


_BEFORE_TASK_REFERENCES = "4b9e1c7a2d58"


async def test_reference_urls_become_link_rows_in_order_and_come_back_on_downgrade(
    migrated_pg: str,
) -> None:
    cfg = AlembicConfig(str(SERVER_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER_DIR / "migrations"))
    cfg.attributes["sqlalchemy_url"] = migrated_pg
    creator, with_links, without = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    second, first = "https://example.com/b", "https://vm.tiktok.com/ZMfake01/"
    stored = "https://cdn.example.test/iclip/agent/task-references/fake.mp4"
    command.downgrade(cfg, _BEFORE_TASK_REFERENCES)
    try:
        async with connected(migrated_pg) as conn:
            await conn.execute(
                text(
                    "INSERT INTO iclip.users (id, username, email, hashed_password, is_active,"
                    " is_superuser, is_verified, display_name, avatar_url, roles,"
                    " direct_permissions, city, job_title, departments)"
                    " VALUES (:id, 'references', 'references@example.test', 'x', true, false,"
                    " true, 'references', '', '[]'::jsonb, '[]'::jsonb, '', '', '[]'::jsonb)"
                ),
                {"id": creator},
            )
            for task_id, links in ((with_links, f'["{first}", "{second}"]'), (without, "[]")):
                await conn.execute(
                    text(
                        "INSERT INTO iclip.tasks (id, status, creator_user_id, delivery_type,"
                        " production_method, reference_urls, created_at, updated_at)"
                        " VALUES (:id, 'draft', :creator, 'finished_video', 'ai',"
                        " CAST(:links AS jsonb), :at, :at)"
                    ),
                    {"id": task_id, "creator": creator, "links": links, "at": _DELIVERED_AT},
                )

        command.upgrade(cfg, "head")

        references = (
            "SELECT task_id, position, source_url, status, url, created_at"
            " FROM iclip.task_references WHERE task_id = ANY(:ids) ORDER BY position"
        )
        assert await _rows(migrated_pg, references, ids=[with_links, without]) == [
            (with_links, 0, first, "link", None, _DELIVERED_AT),
            (with_links, 1, second, "link", None, _DELIVERED_AT),
        ]

        # 降级写回各行对外的地址：已转存的写存储地址
        async with connected(migrated_pg) as conn:
            await conn.execute(
                text(
                    "UPDATE iclip.task_references SET status = 'ready', url = :url"
                    " WHERE task_id = :id AND position = 0"
                ),
                {"url": stored, "id": with_links},
            )
        command.downgrade(cfg, _BEFORE_TASK_REFERENCES)
        restored = "SELECT reference_urls FROM iclip.tasks WHERE id = :id"
        assert await _scalar(migrated_pg, restored, id=with_links) == [stored, second]
        assert await _scalar(migrated_pg, restored, id=without) == []
    finally:
        command.upgrade(cfg, "head")
        async with connected(migrated_pg) as conn:
            await conn.execute(
                text("DELETE FROM iclip.tasks WHERE creator_user_id = :id"), {"id": creator}
            )
            await conn.execute(text("DELETE FROM iclip.users WHERE id = :id"), {"id": creator})


_BEFORE_CT_PLACEHOLDERS = "3f6c1d2b8a47"


async def test_placeholder_ct_codes_become_no_ct_and_real_codes_are_trimmed(
    migrated_pg: str,
) -> None:
    cfg = AlembicConfig(str(SERVER_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER_DIR / "migrations"))
    cfg.attributes["sqlalchemy_url"] = migrated_pg
    creator, task = uuid.uuid4(), uuid.uuid4()
    codes = ["", "   ", "EMPTY", " / ", "\tEMPTY\n", " DPC ", "EXC", None]
    command.downgrade(cfg, _BEFORE_CT_PLACEHOLDERS)
    try:
        async with connected(migrated_pg) as conn:
            await conn.execute(
                text(
                    "INSERT INTO iclip.users (id, username, email, hashed_password, is_active,"
                    " is_superuser, is_verified, display_name, avatar_url, roles,"
                    " direct_permissions, city, job_title, departments)"
                    " VALUES (:id, 'ct-codes', 'ct-codes@example.test', 'x', true, false,"
                    " true, 'ct-codes', '', '[]'::jsonb, '[]'::jsonb, '', '', '[]'::jsonb)"
                ),
                {"id": creator},
            )
            await conn.execute(
                text(
                    "INSERT INTO iclip.tasks (id, status, creator_user_id, delivery_type,"
                    " production_method, created_at, updated_at)"
                    " VALUES (:id, 'submitted', :creator, 'finished_video', 'ai', :at, :at)"
                ),
                {"id": task, "creator": creator, "at": _DELIVERED_AT},
            )
            for position, code in enumerate(codes):
                await conn.execute(
                    text(
                        "INSERT INTO iclip.task_products (task_id, position, style_no, ct_code,"
                        " ct_name) VALUES (:task, :position, 'S1', :code, :name)"
                    ),
                    {
                        "task": task,
                        "position": position,
                        "code": code,
                        "name": None if code is None else f"名称{position}",
                    },
                )

        command.upgrade(cfg, "head")

        assert await _rows(
            migrated_pg,
            "SELECT ct_code, ct_name FROM iclip.task_products WHERE task_id = :task"
            " ORDER BY position",
            task=task,
        ) == [
            (None, None),
            (None, None),
            (None, None),
            (None, None),
            (None, None),
            ("DPC", "名称5"),
            ("EXC", "名称6"),
            (None, None),
        ]
    finally:
        command.upgrade(cfg, "head")
        async with connected(migrated_pg) as conn:
            await conn.execute(text("DELETE FROM iclip.tasks WHERE id = :id"), {"id": task})
            await conn.execute(text("DELETE FROM iclip.users WHERE id = :id"), {"id": creator})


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
