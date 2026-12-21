"""为需求单表新增 ``business_line`` 列以记录所属业务线。

Revision ID: 5b8e2d7c4a19
Revises: 9d3a6e1f4c28
Create Date: 2026-12-21 12:00:00.000000

字段可为空：草稿可以先不选，提交时由业务层要求已选；取值规则只在 Python 里。
升级后已有的需求单不做数据回填，这一项为空；降级将删除该列并清除已选的业务线。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "5b8e2d7c4a19"
down_revision: str | None = "9d3a6e1f4c28"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.get_bind().exec_driver_sql("ALTER TABLE iclip.tasks ADD COLUMN business_line text")


def downgrade() -> None:
    op.get_bind().exec_driver_sql("ALTER TABLE iclip.tasks DROP COLUMN business_line")
