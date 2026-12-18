"""视频生成报表的 ``started_at``、``finished_at`` 改用固定偏移 UTC+8 换算。

Revision ID: 72f0b72021af
Revises: a3b4edfdac06
Create Date: 2026-12-17 22:30:00.000000

升级用 ``CREATE OR REPLACE`` 重写 ``iclip.video_generation_report``：定义与 0012 升级后相同，只把
``AT TIME ZONE 'Asia/Shanghai'`` 换成 ``AT TIME ZONE INTERVAL '+08:00'``。两列仍是
``timestamp without time zone``，数值不变；列名、顺序与视图上的授权都不变。

降级原地换回 0012 的写法。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "72f0b72021af"
down_revision: str | None = "a3b4edfdac06"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# 固定偏移只能写 INTERVAL：文本 '+08'、'UTC+8' 按 POSIX 规则是 UTC-8。
_FIXED_OFFSET = "INTERVAL '+08:00'"
_NAMED_ZONE = "'Asia/Shanghai'::text"


def _report(zone: str) -> str:
    return f"""
CREATE OR REPLACE VIEW iclip.video_generation_report AS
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
    (g.created_at AT TIME ZONE {zone}) AS started_at,
    (g.finished_at AT TIME ZONE {zone}) AS finished_at,
    (g.request ->> 'model'::text) AS model,
    '成功'::text AS status,
        CASE
            WHEN g.api_key_id IS NOT NULL OR c.api_key_id IS NOT NULL THEN NULL::boolean
            ELSE (d.id IS NOT NULL)
        END AS downloaded,
    g.model_group,
    COALESCE(g.upstream_model, (g.request ->> 'model'::text)) AS upstream_model,
    ((g.output ->> 'input_tokens'::text))::bigint AS input_tokens,
    ((g.output ->> 'output_tokens'::text))::bigint AS output_tokens
   FROM iclip.generation_jobs g
     JOIN iclip.users u ON u.id = g.owner_user_id
     LEFT JOIN iclip.conversations c ON c.id = g.conversation_id
     LEFT JOIN credited d ON d.id = g.id
  WHERE g.kind = 'video'::text AND g.operation = 'generate'::text
    AND g.source_job_id IS NULL AND g.status = 'completed'::text
"""


def upgrade() -> None:
    op.get_bind().exec_driver_sql(_report(_FIXED_OFFSET))


def downgrade() -> None:
    op.get_bind().exec_driver_sql(_report(_NAMED_ZONE))
