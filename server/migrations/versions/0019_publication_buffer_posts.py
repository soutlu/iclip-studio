"""经 Buffer 发布交付视频：``iclip.publications`` 加 ``channel_id``、``scheduled_at`` 与 ``post_requested_at``。

Revision ID: 4b9e1c7a2d58
Revises: 6d2f8a4c9e17
Create Date: 2026-12-17 18:00:00.000000

``channel_id`` 是发布用的 Buffer 频道，``scheduled_at`` 是定时发布的时间，``post_requested_at`` 是发出建帖请求
之前记下的时刻；三列都可空，人工录入的旧记录没有。新增状态 ``scheduled``（已排期），取值仍只在应用层校验。

升级只加列。降级先把已排期的记录改回发布中（旧版本不认识已排期），再删掉三列，频道、排期时间与建帖时刻丢失。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "4b9e1c7a2d58"
down_revision: str | None = "6d2f8a4c9e17"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UPGRADE = (
    "ALTER TABLE iclip.publications"
    " ADD COLUMN channel_id text,"
    " ADD COLUMN scheduled_at timestamptz,"
    " ADD COLUMN post_requested_at timestamptz",
)

_DOWNGRADE = (
    "UPDATE iclip.publications SET status = 'publishing' WHERE status = 'scheduled'",
    "ALTER TABLE iclip.publications"
    " DROP COLUMN channel_id,"
    " DROP COLUMN scheduled_at,"
    " DROP COLUMN post_requested_at",
)


def upgrade() -> None:
    bind = op.get_bind()
    for statement in _UPGRADE:
        bind.exec_driver_sql(statement)


def downgrade() -> None:
    bind = op.get_bind()
    for statement in _DOWNGRADE:
        bind.exec_driver_sql(statement)
