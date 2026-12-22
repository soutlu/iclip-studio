"""投放平台「官网」改名为「DTC」。

Revision ID: 2f6d8b1c9e35
Revises: 7c1e9a4d2b63
Create Date: 2026-12-22 09:00:00.000000

``iclip.tasks`` 里平台为「官网」的单改为「DTC」，标题里编号前的平台段一并改。已交付视频的文件名不改，沿用交付
时的写法。不改表结构。

降级不还原：升级后新选的「DTC」与由「官网」改来的分不开。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "2f6d8b1c9e35"
down_revision: str | None = "7c1e9a4d2b63"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 标题是「…_平台_编号_国家」；没提交过的单标题为空，replace 后仍为空
    op.get_bind().exec_driver_sql(
        "UPDATE iclip.tasks SET platform = 'DTC',"
        " title = replace(title, '_官网_' || number || '_', '_DTC_' || number || '_')"
        " WHERE platform = '官网'"
    )


def downgrade() -> None:
    pass
