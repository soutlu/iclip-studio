"""视频生成报表里样片的 ``downloaded`` 改为空，不参与有效率。

Revision ID: 8e4c2a7d9b16
Revises: 5d1f8b3c7e90
Create Date: 2026-12-24 18:30:00.000000

升级用 ``CREATE OR REPLACE`` 重写 ``iclip.video_generation_report``，与 0021 升级后的定义只差两处：

1. 样片（请求里 ``provider_options.draft`` 为 true）的 ``downloaded`` 为空，与 API Key 提交的出片一样
   不参与有效率；样片仍各占一行，其余列不变。由样片转出的 1080p 照常为是否有人下载过。
2. 下载不再沿 ``request.draft_job_id`` 追到样片。

列名、类型、顺序与视图上的授权都不变。降级原地换回 0021 的定义。

有人正在查报表时最多等 5 秒，等不到就报错、整批迁移回滚，之后重跑即可。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "8e4c2a7d9b16"
down_revision: str | None = "5d1f8b3c7e90"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_DRAFT_SOURCE = """
                 UNION ALL
                 SELECT (j.request ->> 'draft_job_id'::text)::uuid"""
_IS_DRAFT = """
              OR (g.request #>> '{provider_options,draft}'::text[]) = 'true'::text"""


def _report(*, draft_source: str = "", unrated: str = "") -> str:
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
                 SELECT j.root_job_id{draft_source}
             ) s(id)
          WHERE s.id IS NOT NULL
        )
 SELECT u.email AS user_email,
    u.username AS user_name,
    g.id AS job_id,
    (g.created_at AT TIME ZONE INTERVAL '+08:00') AS started_at,
    (g.finished_at AT TIME ZONE INTERVAL '+08:00') AS finished_at,
    (g.request ->> 'model'::text) AS model,
    '成功'::text AS status,
        CASE
            WHEN g.api_key_id IS NOT NULL OR c.api_key_id IS NOT NULL{unrated} THEN NULL::boolean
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


def _replace_report(definition: str) -> None:
    bind = op.get_bind()
    # 同一批的 0030 建索引后一直锁着 generation_jobs 的写入，在这里久等会让线上的生成任务写不进库。
    bind.exec_driver_sql("SET LOCAL lock_timeout = '5s'")
    bind.exec_driver_sql(definition)
    bind.exec_driver_sql("SET LOCAL lock_timeout = DEFAULT")


def upgrade() -> None:
    _replace_report(_report(unrated=_IS_DRAFT))


def downgrade() -> None:
    _replace_report(_report(draft_source=_DRAFT_SOURCE))
