"""需求单交付改为版本记录：新表 ``iclip.task_deliveries`` 取代 ``iclip.task_delivery_videos``。

Revision ID: 6d2f8a4c9e17
Revises: 8c4e2b7d1a53
Create Date: 2026-12-17 12:00:00.000000

一次交付一行，即一版，随需求单级联删除；``(task_id, version)`` 唯一，版本号从 1 起逐次加 1。``producer_user_id``
是交这一版的人，``delivery_url`` 是这一版的交付链接；视频五列 ``upload_id``、``video_url``、``file_name``、
``size_bytes``、``duration_ms`` 在没带视频时前四列为空。``outcome``（``accepted`` / ``changes_requested`` /
``withdrawn``）为空表示还没有结论，``feedback`` 只在提修改意见时有，``resolved_by`` 与 ``resolved_at`` 是下结论
的人与时间。表上不设取值约束，规则只在应用层校验。``iclip.tasks`` 去掉 ``delivery_url`` 与 ``delivered_at``，
交付链接与时间只存在版本行上；``iclip.publications.delivery_video_id`` 改名 ``delivery_id``，唯一约束一并改名。

升级搬旧数据：``task_delivery_videos`` 的每一行成为一版，id 沿用视频行的 id，已有的发布记录照样对得上；同一张单
的多个视频按 ``position`` 依次为 V1、V2…（旧做法一次交付可带多个视频，现在拆成同一张单的几版）。搬过来的版本
都不写结论，不替需求方补验收或撤回，于是需求单仍是已交付、待验收的是版本号最大的那一版。交付人取需求单当前的
制作人，交付时间取视频行的 ``created_at``，需求单上的交付链接挂在最后一版。文件名按新规则重写为需求单标题加
``_V{版本号}`` 再加原文件名的扩展名（转小写）。已交付、只有链接没有视频的单生成一个只带链接的 V1，交付时间取
需求单的 ``delivered_at``。

降级把已验收的单改回已交付；每张已交付的单只留版本号最大的一版：交付时间与链接写回需求单，带视频时以同一个 id
建回一行交付视频，文件名保持带版本号的写法。更早的版本、各版的结论与修改意见、以及进行中的单上被撤回或被提
意见的版本都丢失；挂在这些版本上的发布记录留着，但不再对得上交付视频。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "6d2f8a4c9e17"
down_revision: str | None = "8c4e2b7d1a53"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UPGRADE = (
    """
CREATE TABLE iclip.task_deliveries (
    id                uuid PRIMARY KEY,
    task_id           uuid NOT NULL REFERENCES iclip.tasks(id) ON DELETE CASCADE,
    version           integer NOT NULL,
    producer_user_id  uuid NOT NULL REFERENCES iclip.users(id) ON DELETE RESTRICT,
    delivered_at      timestamptz NOT NULL,
    delivery_url      text,
    upload_id         uuid,
    video_url         text,
    file_name         text,
    size_bytes        bigint,
    duration_ms       integer,
    outcome           text,
    feedback          text,
    resolved_by       uuid REFERENCES iclip.users(id) ON DELETE RESTRICT,
    resolved_at       timestamptz
)
""",
    "CREATE UNIQUE INDEX ix_task_deliveries_task ON iclip.task_deliveries (task_id, version)",
    """
INSERT INTO iclip.task_deliveries (id, task_id, version, producer_user_id, delivered_at,
                                   delivery_url, upload_id, video_url, file_name, size_bytes,
                                   duration_ms)
SELECT v.id, v.task_id, v.version, t.producer_user_id, v.created_at,
       CASE WHEN v.version = v.versions THEN t.delivery_url END,
       v.upload_id, v.url,
       t.title || '_V' || v.version
           || COALESCE(lower(substring(v.file_name from '^.+([.][^.]+)$')), ''),
       v.size_bytes, v.duration_ms
FROM (
    SELECT tv.*,
           row_number() OVER (PARTITION BY tv.task_id ORDER BY tv.position) AS version,
           count(*) OVER (PARTITION BY tv.task_id) AS versions
    FROM iclip.task_delivery_videos tv
) v
JOIN iclip.tasks t ON t.id = v.task_id
""",
    """
INSERT INTO iclip.task_deliveries (id, task_id, version, producer_user_id, delivered_at,
                                   delivery_url)
SELECT gen_random_uuid(), t.id, 1, t.producer_user_id, t.delivered_at, t.delivery_url
FROM iclip.tasks t
WHERE t.status = 'delivered'
  AND NOT EXISTS (SELECT 1 FROM iclip.task_delivery_videos v WHERE v.task_id = t.id)
""",
    "DROP TABLE iclip.task_delivery_videos",
    "ALTER TABLE iclip.tasks DROP COLUMN delivery_url, DROP COLUMN delivered_at",
    "ALTER TABLE iclip.publications RENAME COLUMN delivery_video_id TO delivery_id",
    "ALTER TABLE iclip.publications"
    " RENAME CONSTRAINT publications_delivery_video_id_key TO publications_delivery_id_key",
)

_DOWNGRADE = (
    "ALTER TABLE iclip.publications"
    " RENAME CONSTRAINT publications_delivery_id_key TO publications_delivery_video_id_key",
    "ALTER TABLE iclip.publications RENAME COLUMN delivery_id TO delivery_video_id",
    "ALTER TABLE iclip.tasks ADD COLUMN delivery_url text, ADD COLUMN delivered_at timestamptz",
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
    "UPDATE iclip.tasks SET status = 'delivered' WHERE status = 'accepted'",
    """
UPDATE iclip.tasks t
SET delivered_at = d.delivered_at, delivery_url = d.delivery_url
FROM (
    SELECT DISTINCT ON (task_id) * FROM iclip.task_deliveries ORDER BY task_id, version DESC
) d
WHERE d.task_id = t.id AND t.status = 'delivered'
""",
    """
INSERT INTO iclip.task_delivery_videos (id, task_id, position, upload_id, url, file_name,
                                        size_bytes, duration_ms, created_at)
SELECT d.id, d.task_id, 0, d.upload_id, d.video_url, d.file_name, d.size_bytes, d.duration_ms,
       d.delivered_at
FROM (
    SELECT DISTINCT ON (task_id) * FROM iclip.task_deliveries ORDER BY task_id, version DESC
) d
JOIN iclip.tasks t ON t.id = d.task_id
WHERE t.status = 'delivered' AND d.upload_id IS NOT NULL
""",
    "DROP TABLE iclip.task_deliveries",
)


def upgrade() -> None:
    bind = op.get_bind()
    for statement in _UPGRADE:
        bind.exec_driver_sql(statement)


def downgrade() -> None:
    bind = op.get_bind()
    for statement in _DOWNGRADE:
        bind.exec_driver_sql(statement)
