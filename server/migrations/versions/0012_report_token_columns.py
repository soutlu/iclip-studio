"""视频生成报表末尾加两列 ``input_tokens``、``output_tokens``。

Revision ID: d406ee4c2fc8
Revises: 16f5b71907de
Create Date: 2026-12-06 18:00:00.000000

升级：

1. ``CREATE OR REPLACE`` 重写 ``iclip.video_generation_report``：定义与 0011 升级后相同，原有十列的
   名字、类型、顺序不变，末尾追加 ``input_tokens``、``output_tokens``（``bigint``），取自
   ``generation_jobs.output`` 的同名键；视频网关没给用量的出片两列为空。
2. 原地替换不删视图，视图上的授权保持不变。

不改表：两个数随出片完成写进已有的 ``output`` JSON。

降级要去掉末尾两列，``CREATE OR REPLACE`` 做不到，照 0011 的做法先读出表级授权、删掉重建成 0011
升级后的定义、再逐条授回。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op
from sqlalchemy.engine import Connection

revision: str = "d406ee4c2fc8"
down_revision: str | None = "16f5b71907de"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_VIEW = "iclip.video_generation_report"

_GRANTS = f"""
SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(r.rolname) END,
       a.privilege_type, a.is_grantable
FROM pg_class c
CROSS JOIN LATERAL aclexplode(c.relacl) a
LEFT JOIN pg_roles r ON r.oid = a.grantee
WHERE c.oid = '{_VIEW}'::regclass
ORDER BY 1, 2
"""

_TOKEN_COLUMNS = """,
    ((g.output ->> 'input_tokens'::text))::bigint AS input_tokens,
    ((g.output ->> 'output_tokens'::text))::bigint AS output_tokens"""


def _report(create: str, extra_columns: str = "") -> str:
    """0011_report_effective_rate 升级后的定义原样照抄，只在末尾列后接 ``extra_columns``。"""
    return f"""
{create} {_VIEW} AS
 WITH RECURSIVE credited(id) AS (
         SELECT e.job_id
           FROM iclip.tracking_events e
          WHERE e.name = 'video.downloaded'::text AND e.job_id IS NOT NULL
        UNION
         SELECT s.id
           FROM credited d
             JOIN iclip.generation_jobs j ON j.id = d.id
             CROSS JOIN LATERAL (
                 SELECT j.source_job_id WHERE j.operation = 'enhance'::text
                 UNION ALL
                 SELECT (v.value ->> 'jobId'::text)::uuid
                   FROM jsonb_array_elements(
                       CASE WHEN j.kind = 'whole_film'::text
                             AND jsonb_typeof(j.request -> 'videos'::text) = 'array'::text
                            THEN j.request -> 'videos'::text END) v(value)
                 UNION ALL
                 SELECT (v.value ->> 'sourceJobId'::text)::uuid
                   FROM jsonb_array_elements(
                       CASE WHEN j.operation = 'compose'::text
                             AND jsonb_typeof(j.request -> 'segments'::text) = 'array'::text
                            THEN j.request -> 'segments'::text END) v(value)
                 UNION ALL
                 SELECT j.root_job_id
                 UNION ALL
                 SELECT (j.request ->> 'draft_job_id'::text)::uuid
             ) s(id)
          WHERE s.id IS NOT NULL
        )
 SELECT u.email AS user_email,
    u.username AS user_name,
    g.id AS job_id,
    (g.created_at AT TIME ZONE 'Asia/Shanghai'::text) AS started_at,
    (g.finished_at AT TIME ZONE 'Asia/Shanghai'::text) AS finished_at,
    (g.request ->> 'model'::text) AS model,
    '成功'::text AS status,
        CASE
            WHEN g.api_key_id IS NOT NULL OR c.api_key_id IS NOT NULL THEN NULL::boolean
            ELSE (d.id IS NOT NULL)
        END AS downloaded,
    g.model_group,
    COALESCE(g.upstream_model, (g.request ->> 'model'::text)) AS upstream_model{extra_columns}
   FROM iclip.generation_jobs g
     JOIN iclip.users u ON u.id = g.owner_user_id
     LEFT JOIN iclip.conversations c ON c.id = g.conversation_id
     LEFT JOIN credited d ON d.id = g.id
  WHERE g.kind = 'video'::text AND g.operation = 'generate'::text
    AND g.source_job_id IS NULL AND g.status = 'completed'::text
"""


def _rebuild_report(bind: Connection, definition: str) -> None:
    grants = bind.exec_driver_sql(_GRANTS).all()
    bind.exec_driver_sql(f"DROP VIEW {_VIEW}")
    bind.exec_driver_sql(definition)
    for grantee, privilege, grantable in grants:
        option = " WITH GRANT OPTION" if grantable else ""
        bind.exec_driver_sql(f"GRANT {privilege} ON {_VIEW} TO {grantee}{option}")


def upgrade() -> None:
    op.get_bind().exec_driver_sql(_report("CREATE OR REPLACE VIEW", _TOKEN_COLUMNS))


def downgrade() -> None:
    _rebuild_report(op.get_bind(), _report("CREATE VIEW"))
