"""为反馈表新增 ``images`` 列，存反馈附带的图片地址。

Revision ID: 8a4c1d7e5f02
Revises: 2f6d8b1c9e35
Create Date: 2026-12-22 18:00:00.000000

值是图片地址的数组，按添加的先后排列；张数上限只在应用层校验。
升级后已有的反馈为空数组。降级删除该列，已附的图片地址丢失。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "8a4c1d7e5f02"
down_revision: str | None = "2f6d8b1c9e35"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.get_bind().exec_driver_sql(
        "ALTER TABLE iclip.conversation_feedback"
        " ADD COLUMN images jsonb NOT NULL DEFAULT '[]'::jsonb"
    )


def downgrade() -> None:
    op.get_bind().exec_driver_sql("ALTER TABLE iclip.conversation_feedback DROP COLUMN images")
