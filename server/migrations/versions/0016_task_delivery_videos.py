"""需求单交付视频：新表 ``iclip.task_delivery_videos``。

Revision ID: 3f6a9d2c8b14
Revises: 5b8d3c1e7a90
Create Date: 2026-12-16 20:00:00.000000

制作人交付时上传的每个视频一行，随需求单级联删除；按 ``position`` 排。``url`` 与 ``size_bytes`` 在交付时从上传
台账抄过来，文件名与时长是前端报的，只用于展示。``upload_id`` 指向上传台账，台账属另一个模块，不设外键；表上
不设取值约束，规则只在应用层校验。

升级只建表。降级删表，已交付的视频记录丢失，需求单的状态与交付链接不变。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "3f6a9d2c8b14"
down_revision: str | None = "5b8d3c1e7a90"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CREATE = (
    """
CREATE TABLE iclip.task_delivery_videos (
    id           uuid PRIMARY KEY,
    task_id      uuid NOT NULL REFERENCES iclip.tasks(id) ON DELETE CASCADE,
    position     integer NOT NULL,
    upload_id    uuid NOT NULL,
    url          text NOT NULL,
    file_name    text NOT NULL,
    size_bytes   bigint NOT NULL,
    duration_ms  integer,
    created_at   timestamptz NOT NULL
)
""",
    "CREATE UNIQUE INDEX ix_task_delivery_videos_task"
    " ON iclip.task_delivery_videos (task_id, position)",
)


def upgrade() -> None:
    bind = op.get_bind()
    for statement in _CREATE:
        bind.exec_driver_sql(statement)


def downgrade() -> None:
    op.get_bind().exec_driver_sql("DROP TABLE iclip.task_delivery_videos")
