"""交付视频的发布记录与每日数据：新表 ``iclip.publications`` 与 ``iclip.publication_daily_metrics``。

Revision ID: 8c4e2b7d1a53
Revises: 3f6a9d2c8b14
Create Date: 2026-12-16 22:00:00.000000

一个交付视频最多一条发布记录。交付视频与需求单属另一个模块，不设外键；``status`` 的取值只在应用层校验。
第三方只给累计值，每天存一份累计值快照，一天一行，同一天再记覆盖；按日新增由相邻两份快照相减得到。

升级只建表。降级删表，发布记录与每日数据丢失。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "8c4e2b7d1a53"
down_revision: str | None = "3f6a9d2c8b14"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CREATE = (
    """
CREATE TABLE iclip.publications (
    id                 uuid PRIMARY KEY,
    delivery_video_id  uuid NOT NULL UNIQUE,
    task_id            uuid NOT NULL,
    platform           text NOT NULL,
    account            text NOT NULL,
    caption            text NOT NULL,
    ai_generated       boolean NOT NULL,
    status             text NOT NULL,
    provider_post_id   text,
    external_url       text,
    published_at       timestamptz,
    error              text,
    created_by         uuid NOT NULL,
    created_at         timestamptz NOT NULL,
    updated_at         timestamptz NOT NULL
)
""",
    "CREATE INDEX ix_publications_task ON iclip.publications (task_id)",
    """
CREATE TABLE iclip.publication_daily_metrics (
    publication_id  uuid NOT NULL REFERENCES iclip.publications(id) ON DELETE CASCADE,
    day             date NOT NULL,
    metrics         jsonb NOT NULL,
    captured_at     timestamptz NOT NULL,
    PRIMARY KEY (publication_id, day)
)
""",
)


def upgrade() -> None:
    bind = op.get_bind()
    for statement in _CREATE:
        bind.exec_driver_sql(statement)


def downgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("DROP TABLE iclip.publication_daily_metrics")
    bind.exec_driver_sql("DROP TABLE iclip.publications")
