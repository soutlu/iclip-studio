"""对话记下创建它的 API Key；视频生成报表只列成功的出片，``downloaded`` 改成三种取值。

Revision ID: 16f5b71907de
Revises: 3f6b9d2a8c41
Create Date: 2026-12-06 12:00:00.000000

升级：

1. ``iclip.conversations`` 加可空列 ``api_key_id``，不加外键、不回填；网页创建的对话为空。
2. 删掉重建 ``iclip.video_generation_report``：只列成功的出片（没有来源的视频 ``generate``），
   不再有失败行、试生成行和 ``trial`` 列；前八列的名字、类型、顺序不变，``status`` 恒为 ``'成功'``。
3. ``downloaded``：出片本身带 API Key，或所在对话由 API Key 创建时为空，不参与有效率；其余为是否
   有人下载过。从每条 ``video.downloaded`` 事件指向的记录出发，沿来源递归到底，路上经过的记录都算
   下载过。来源只有五种：高清版的 ``source_job_id``、成片的 ``request.videos[].jobId``、合成的
   ``request.segments[].sourceJobId``、任何记录的 ``root_job_id`` 与 ``request.draft_job_id``。

视图删掉重建前读出它上面的表级授权，建好后逐条授回。

降级删掉对话的 ``api_key_id`` 列（已记下的 Key 丢掉），视图恢复成 0009 升级后的定义，授权同样带回。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op
from sqlalchemy.engine import Connection

revision: str = "16f5b71907de"
down_revision: str | None = "3f6b9d2a8c41"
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

_REPORT = f"""
CREATE VIEW {_VIEW} AS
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
    COALESCE(g.upstream_model, (g.request ->> 'model'::text)) AS upstream_model
   FROM iclip.generation_jobs g
     JOIN iclip.users u ON u.id = g.owner_user_id
     LEFT JOIN iclip.conversations c ON c.id = g.conversation_id
     LEFT JOIN credited d ON d.id = g.id
  WHERE g.kind = 'video'::text AND g.operation = 'generate'::text
    AND g.source_job_id IS NULL AND g.status = 'completed'::text
"""

# 0009_references 升级后的定义原样照抄。
_REPORT_WITH_TRIALS = f"""
CREATE VIEW {_VIEW} AS
 WITH downloaded AS (
         SELECT DISTINCT tracking_events.job_id AS id
           FROM iclip.tracking_events
          WHERE (tracking_events.name = 'video.downloaded'::text)
        ), with_source AS (
         SELECT downloaded.id
           FROM downloaded
        UNION
         SELECT g_1.source_job_id
           FROM (downloaded d
             JOIN iclip.generation_jobs g_1 ON ((g_1.id = d.id)))
          WHERE (g_1.operation = 'enhance'::text)
        ), with_film AS (
         SELECT with_source.id
           FROM with_source
        UNION
         SELECT ((v.value ->> 'jobId'::text))::uuid AS uuid
           FROM ((with_source w
             JOIN iclip.generation_jobs g_1 ON (((g_1.id = w.id) AND (g_1.kind = 'whole_film'::text))))
             CROSS JOIN LATERAL jsonb_array_elements((g_1.request -> 'videos'::text)) v(value))
        ), credited AS (
         SELECT with_film.id
           FROM with_film
        UNION
         SELECT g_1.root_job_id
           FROM (with_film w
             JOIN iclip.generation_jobs g_1 ON ((g_1.id = w.id)))
          WHERE (g_1.root_job_id IS NOT NULL)
        )
 SELECT u.email AS user_email,
    u.username AS user_name,
    g.id AS job_id,
    (g.created_at AT TIME ZONE 'Asia/Shanghai'::text) AS started_at,
    (g.finished_at AT TIME ZONE 'Asia/Shanghai'::text) AS finished_at,
    (g.request ->> 'model'::text) AS model,
        CASE g.status
            WHEN 'completed'::text THEN '成功'::text
            ELSE '失败'::text
        END AS status,
    (c.id IS NOT NULL) AS downloaded,
    g.model_group,
    COALESCE(g.upstream_model, (g.request ->> 'model'::text)) AS upstream_model,
    (g.operation = 'trial'::text) AS trial
   FROM ((iclip.generation_jobs g
     JOIN iclip.users u ON ((u.id = g.owner_user_id)))
     LEFT JOIN credited c ON ((c.id = g.id)))
  WHERE ((g.kind = 'video'::text) AND (g.operation = ANY (ARRAY['generate'::text, 'trial'::text])) AND (g.source_job_id IS NULL) AND (g.status = ANY (ARRAY['completed'::text, 'failed'::text])))"""


def _rebuild_report(bind: Connection, definition: str) -> None:
    grants = bind.exec_driver_sql(_GRANTS).all()
    bind.exec_driver_sql(f"DROP VIEW {_VIEW}")
    bind.exec_driver_sql(definition)
    for grantee, privilege, grantable in grants:
        option = " WITH GRANT OPTION" if grantable else ""
        bind.exec_driver_sql(f"GRANT {privilege} ON {_VIEW} TO {grantee}{option}")


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("ALTER TABLE iclip.conversations ADD COLUMN api_key_id uuid")
    _rebuild_report(bind, _REPORT)


def downgrade() -> None:
    bind = op.get_bind()
    _rebuild_report(bind, _REPORT_WITH_TRIALS)
    bind.exec_driver_sql("ALTER TABLE iclip.conversations DROP COLUMN api_key_id")
