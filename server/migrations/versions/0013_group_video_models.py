"""新表 ``iclip.group_video_models``：各配置组能用的出片模型、默认模型与视频超分模型，由设置页分配。

Revision ID: 7c2e5a9f1b38
Revises: d406ee4c2fc8
Create Date: 2026-12-10 12:00:00.000000

一个组一行，``model_group`` 为组名（``default`` 表示未分组用户）；``models`` 为能用的出片模型（网关
model_id 的 JSON 数组）。表上不设取值约束，分配规则只在应用层校验，读取时与当前配置取交集。

升级只建表，不回填：上线后各组在设置页分配之前都不能出片。降级删表，已保存的分配丢失。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "7c2e5a9f1b38"
down_revision: str | None = "d406ee4c2fc8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CREATE_TABLE = """
CREATE TABLE iclip.group_video_models (
    model_group   text PRIMARY KEY,
    models        jsonb NOT NULL,
    default_model text,
    enhance_model text,
    updated_at    timestamptz NOT NULL DEFAULT now()
)
"""


def upgrade() -> None:
    op.get_bind().exec_driver_sql(_CREATE_TABLE)


def downgrade() -> None:
    op.get_bind().exec_driver_sql("DROP TABLE iclip.group_video_models")
