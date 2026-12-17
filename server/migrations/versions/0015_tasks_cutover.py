"""需求单换成新模型：重建 ``iclip.tasks``，新表 ``iclip.task_products``，删除 ``iclip.task_assignees``。

Revision ID: 5b8d3c1e7a90
Revises: e9baf7070575
Create Date: 2026-12-16 18:00:00.000000

新需求单只有一个制作人（``producer_user_id``），处理记录由提交、认领、交付、撤回四个时间列推出；编号来自
序列 ``iclip.task_number_seq``，从 10001 起，建单时分配。商品拆到子表，每款记款号、颜色、产品图，以及提交时
带出的品牌、CT 与封面。状态、交付类型、制作方式的取值只在应用层校验，表上不设 CHECK。

升级删除全部旧需求单与认领记录，不可恢复；对话与生成任务保留，``task_id`` 置空。对话表的外键指向需求单，
所以先拆外键、删表重建、再装回，不能用 ``TRUNCATE ... CASCADE``（会连带清空对话）。``generation_jobs.task_id``
没有外键，要单独置空。

降级同样清空两处 ``task_id``、删除新表与序列，按基线建回空的旧表；数据不恢复。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "5b8d3c1e7a90"
down_revision: str | None = "e9baf7070575"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_DETACH = (
    "UPDATE iclip.conversations SET task_id = NULL WHERE task_id IS NOT NULL",
    "UPDATE iclip.generation_jobs SET task_id = NULL WHERE task_id IS NOT NULL",
    "ALTER TABLE iclip.conversations DROP CONSTRAINT conversations_task_id_fkey",
)

_ATTACH = (
    "ALTER TABLE ONLY iclip.conversations ADD CONSTRAINT conversations_task_id_fkey"
    " FOREIGN KEY (task_id) REFERENCES iclip.tasks(id) ON DELETE SET NULL",
)

_CREATE = (
    "CREATE SEQUENCE iclip.task_number_seq START WITH 10001",
    """
CREATE TABLE iclip.tasks (
    id                uuid PRIMARY KEY,
    number            bigint NOT NULL DEFAULT nextval('iclip.task_number_seq'),
    status            text NOT NULL,
    title             text,
    creator_user_id   uuid NOT NULL REFERENCES iclip.users(id) ON DELETE RESTRICT,
    producer_user_id  uuid REFERENCES iclip.users(id) ON DELETE RESTRICT,
    delivery_type     text NOT NULL,
    production_method text NOT NULL,
    deadline          date,
    description       text NOT NULL DEFAULT '',
    country           text NOT NULL DEFAULT 'US',
    platform          text,
    duration_seconds  integer,
    reference_urls    jsonb NOT NULL DEFAULT '[]'::jsonb,
    delivery_url      text,
    created_at        timestamptz NOT NULL,
    updated_at        timestamptz NOT NULL,
    submitted_at      timestamptz,
    claimed_at        timestamptz,
    delivered_at      timestamptz,
    withdrawn_at      timestamptz
)
""",
    "CREATE UNIQUE INDEX ix_tasks_number ON iclip.tasks (number)",
    "CREATE INDEX ix_tasks_creator ON iclip.tasks (creator_user_id, number)",
    "CREATE INDEX ix_tasks_producer ON iclip.tasks (producer_user_id, number)"
    " WHERE producer_user_id IS NOT NULL",
    """
CREATE TABLE iclip.task_products (
    task_id     uuid NOT NULL REFERENCES iclip.tasks(id) ON DELETE CASCADE,
    position    integer NOT NULL,
    style_no    text NOT NULL,
    color       text NOT NULL DEFAULT '',
    image_urls  jsonb NOT NULL DEFAULT '[]'::jsonb,
    brand_id    bigint,
    brand_name  text,
    ct_code     text,
    ct_name     text,
    cover_url   text,
    PRIMARY KEY (task_id, position)
)
""",
    "CREATE INDEX ix_task_products_style ON iclip.task_products (style_no)",
)

# 与基线（baseline_schema.sql）中旧表的定义逐项一致。
_CREATE_LEGACY = (
    """
CREATE TABLE iclip.tasks (
    id uuid NOT NULL,
    title text NOT NULL,
    status text NOT NULL,
    priority integer NOT NULL,
    deadline timestamp with time zone,
    creator_user_id uuid NOT NULL,
    inputs jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT tasks_inputs_object_check CHECK ((jsonb_typeof(inputs) = 'object'::text)),
    CONSTRAINT tasks_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'published'::text,
        'confirmed'::text, 'withdrawn'::text])))
)
""",
    """
CREATE TABLE iclip.task_assignees (
    task_id uuid NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL
)
""",
    "ALTER TABLE ONLY iclip.task_assignees"
    " ADD CONSTRAINT task_assignees_pkey PRIMARY KEY (task_id, user_id)",
    "ALTER TABLE ONLY iclip.tasks ADD CONSTRAINT tasks_pkey PRIMARY KEY (id)",
    "CREATE INDEX ix_task_assignees_user ON iclip.task_assignees USING btree (user_id)",
    "CREATE INDEX ix_tasks_created ON iclip.tasks USING btree (created_at DESC, id DESC)",
    "ALTER TABLE ONLY iclip.task_assignees ADD CONSTRAINT task_assignees_task_id_fkey"
    " FOREIGN KEY (task_id) REFERENCES iclip.tasks(id) ON DELETE CASCADE",
    "ALTER TABLE ONLY iclip.task_assignees ADD CONSTRAINT task_assignees_user_id_fkey"
    " FOREIGN KEY (user_id) REFERENCES iclip.users(id) ON DELETE RESTRICT",
    "ALTER TABLE ONLY iclip.tasks ADD CONSTRAINT tasks_creator_user_id_fkey"
    " FOREIGN KEY (creator_user_id) REFERENCES iclip.users(id) ON DELETE RESTRICT",
)


def upgrade() -> None:
    bind = op.get_bind()
    for statement in (
        *_DETACH,
        "DROP TABLE iclip.task_assignees",
        "DROP TABLE iclip.tasks",
        *_CREATE,
        *_ATTACH,
    ):
        bind.exec_driver_sql(statement)


def downgrade() -> None:
    bind = op.get_bind()
    for statement in (
        *_DETACH,
        "DROP TABLE iclip.task_products",
        "DROP TABLE iclip.tasks",
        "DROP SEQUENCE iclip.task_number_seq",
        *_CREATE_LEGACY,
        *_ATTACH,
    ):
        bind.exec_driver_sql(statement)
