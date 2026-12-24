"""生成记录把请求里的模型、是否样片、来源样片存成列，审计不用再读整份 ``request``。

Revision ID: b27d5e9a1c43
Revises: 8e4c2a7d9b16
Create Date: 2026-12-24 21:30:00.000000

三列由数据库从 ``request`` 算出，写入时不用给值。

加列要重写整张 ``iclip.generation_jobs``，期间它不能读也不能写（76 万行的模拟数据约 19 秒），应在低峰
升级。拿表锁最多等 5 秒，等不到就报错、整批迁移回滚，之后重跑即可。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "b27d5e9a1c43"
down_revision: str | None = "8e4c2a7d9b16"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _alter(actions: str) -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("SET LOCAL lock_timeout = '5s'")
    bind.exec_driver_sql(f"ALTER TABLE iclip.generation_jobs {actions}")
    bind.exec_driver_sql("SET LOCAL lock_timeout = DEFAULT")


def upgrade() -> None:
    _alter(
        "ADD COLUMN model text GENERATED ALWAYS AS (request ->> 'model') STORED,"
        " ADD COLUMN draft boolean NOT NULL GENERATED ALWAYS AS"
        " (COALESCE(request #>> '{provider_options,draft}' = 'true', false)) STORED,"
        " ADD COLUMN draft_job_id uuid GENERATED ALWAYS AS"
        " (CAST(request ->> 'draft_job_id' AS uuid)) STORED"
    )


def downgrade() -> None:
    _alter("DROP COLUMN draft_job_id, DROP COLUMN draft, DROP COLUMN model")
