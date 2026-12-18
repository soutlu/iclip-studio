"""需求单参考项：新表 ``iclip.task_references`` 取代 ``iclip.tasks.reference_urls``。

Revision ID: a3b4edfdac06
Revises: 4b9e1c7a2d58
Create Date: 2026-12-17 21:00:00.000000

一条参考项一行，随需求单级联删除，按 ``position`` 排（保存时逐行改顺序，``(task_id, position)`` 不设唯一）。
``source_url`` 是下单人给的原链接，直接上传的视频为空；``status`` 取 ``link`` / ``pending`` / ``ready`` /
``failed``；``url``、``size_bytes``、``duration_ms`` 是转存到对象存储后的地址、大小与时长；``error`` 是失败原因；
``requested_at`` 是这一轮向外部服务发出请求的时刻。表上不设取值约束，规则只在应用层校验。

升级把每张单 ``reference_urls`` 里的链接按原顺序搬成 ``link`` 状态的行（不补下载），时间取需求单的
``updated_at``，然后删掉这一列；之后参考项只存在新表里。

降级按位置把每行对外的地址（``ready`` 取 ``url``，其余取 ``source_url``）写回 ``reference_urls``，再删表；
转存状态、文件信息、失败原因与原链接（已转存的行）丢失。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "a3b4edfdac06"
down_revision: str | None = "4b9e1c7a2d58"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UPGRADE = (
    """
CREATE TABLE iclip.task_references (
    id            uuid PRIMARY KEY,
    task_id       uuid NOT NULL REFERENCES iclip.tasks(id) ON DELETE CASCADE,
    position      integer NOT NULL,
    source_url    text,
    status        text NOT NULL,
    url           text,
    size_bytes    bigint,
    duration_ms   integer,
    error         text,
    requested_at  timestamptz,
    created_at    timestamptz NOT NULL,
    updated_at    timestamptz NOT NULL
)
""",
    "CREATE INDEX ix_task_references_task ON iclip.task_references (task_id, position)",
    "CREATE INDEX ix_task_references_pending ON iclip.task_references (requested_at)"
    " WHERE status = 'pending'",
    """
INSERT INTO iclip.task_references (id, task_id, position, source_url, status, created_at,
                                   updated_at)
SELECT gen_random_uuid(), t.id, r.ordinality - 1, r.value, 'link', t.updated_at, t.updated_at
FROM iclip.tasks t
CROSS JOIN LATERAL jsonb_array_elements_text(t.reference_urls) WITH ORDINALITY AS r(value, ordinality)
""",
    "ALTER TABLE iclip.tasks DROP COLUMN reference_urls",
)

_DOWNGRADE = (
    "ALTER TABLE iclip.tasks ADD COLUMN reference_urls jsonb NOT NULL DEFAULT '[]'::jsonb",
    """
UPDATE iclip.tasks t
SET reference_urls = r.urls
FROM (
    SELECT task_id,
           jsonb_agg(CASE WHEN status = 'ready' THEN url ELSE source_url END
                     ORDER BY position) AS urls
    FROM iclip.task_references
    GROUP BY task_id
) r
WHERE r.task_id = t.id
""",
    "DROP TABLE iclip.task_references",
)


def upgrade() -> None:
    bind = op.get_bind()
    for statement in _UPGRADE:
        bind.exec_driver_sql(statement)


def downgrade() -> None:
    bind = op.get_bind()
    for statement in _DOWNGRADE:
        bind.exec_driver_sql(statement)
