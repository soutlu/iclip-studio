"""资料库条目只剩参考视频，删掉手动入选的爆款素材及其 ``kind``、``job_id`` 列。

Revision ID: c3e7f9a2b614
Revises: 8a4c1d7e5f02
Create Date: 2026-12-23 10:00:00.000000

删除 ``kind`` 为 ``hit_case`` 的条目，条目上的标签随外键级联删除，标签本身不动；之后条目按 ``reference_id`` 认，
设为非空并唯一。
降级把两列与原索引加回来，已有条目的 ``kind`` 记为 ``reference``；删掉的爆款素材条目与标签不能恢复。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "c3e7f9a2b614"
down_revision: str | None = "8a4c1d7e5f02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UPGRADE = (
    "DELETE FROM iclip.library_entries WHERE kind = 'hit_case'",
    "DROP INDEX iclip.uq_library_entries_job",
    "DROP INDEX iclip.uq_library_entries_reference",
    "ALTER TABLE iclip.library_entries DROP COLUMN job_id, DROP COLUMN kind,"
    " ALTER COLUMN reference_id SET NOT NULL",
    "CREATE UNIQUE INDEX uq_library_entries_reference ON iclip.library_entries (reference_id)",
)

_DOWNGRADE = (
    "DROP INDEX iclip.uq_library_entries_reference",
    "ALTER TABLE iclip.library_entries ADD COLUMN kind text NOT NULL DEFAULT 'reference',"
    " ADD COLUMN job_id uuid CONSTRAINT library_entries_job_id_fkey"
    " REFERENCES iclip.generation_jobs (id) ON DELETE CASCADE,"
    " ALTER COLUMN reference_id DROP NOT NULL",
    "ALTER TABLE iclip.library_entries ALTER COLUMN kind DROP DEFAULT",
    "CREATE UNIQUE INDEX uq_library_entries_reference ON iclip.library_entries"
    " (kind, reference_id) WHERE reference_id IS NOT NULL",
    "CREATE UNIQUE INDEX uq_library_entries_job ON iclip.library_entries"
    " (kind, job_id) WHERE job_id IS NOT NULL",
)


def upgrade() -> None:
    bind = op.get_bind()
    for statement in _UPGRADE:
        bind.exec_driver_sql(statement)


def downgrade() -> None:
    bind = op.get_bind()
    for statement in _DOWNGRADE:
        bind.exec_driver_sql(statement)
