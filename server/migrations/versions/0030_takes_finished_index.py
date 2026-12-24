"""给生成记录加一条按完成时刻排的索引，审计按时间窗取出片时用。

Revision ID: 5d1f8b3c7e90
Revises: c3e7f9a2b614
Create Date: 2026-12-24 17:00:00.000000

只收完成的出片（没有来源的视频 generate）。建索引期间 ``iclip.generation_jobs`` 不能写入。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "5d1f8b3c7e90"
down_revision: str | None = "c3e7f9a2b614"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.get_bind().exec_driver_sql(
        "CREATE INDEX ix_generation_jobs_takes_finished"
        " ON iclip.generation_jobs (finished_at, conversation_id, id)"
        " WHERE kind = 'video' AND operation = 'generate' AND source_job_id IS NULL"
        " AND status = 'completed' AND finished_at IS NOT NULL"
    )


def downgrade() -> None:
    op.get_bind().exec_driver_sql("DROP INDEX iclip.ix_generation_jobs_takes_finished")
