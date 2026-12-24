from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator, Iterable, Mapping, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Final

from sqlalchemy import Row, TextClause, text
from sqlalchemy.engine import RowMapping
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from iclip.domains.audit.executions import (
    RETRY_AT_LEAST,
    STUCK_HOURS,
    TASK_CONVERSATIONS,
    ExecutionCursor,
)
from iclip.domains.audit.models import (
    ExecutionSort,
    OverviewBucket,
    PreviousPeriod,
    Scope,
    SortOrder,
)
from iclip.domains.audit.repository import ExecutionPage
from iclip.domains.audit.runtime_facts import (
    PROMPT_FACTS,
    RUN_FACTS,
    SESSION_FACTS,
    USAGE_FACTS,
    RuntimeStats,
)
from iclip.domains.audit.schemas import (
    EMPTY_METRICS,
    AttemptBucketOut,
    ExecutionOut,
    ExecutionShotOut,
    MetricsOut,
    ModelUsageOut,
    PeriodMetricsOut,
    SpreadOut,
    TopShotOut,
    UsageOut,
    VideoModelShareOut,
)

# 出片 = 没有来源的视频 generate，与视频生成报表同一批；编辑段与合成带来源，不算。
_TAKE: Final = "g.kind = 'video' AND g.operation = 'generate' AND g.source_job_id IS NULL"

# 完成的出片：出成了且有完成时刻；各口径只引用这一列。
_DELIVERED: Final = "(g.status = 'completed' AND g.finished_at IS NOT NULL)"
_DRAFT: Final = "COALESCE(g.request #>> '{provider_options,draft}' = 'true', false)"

_TAKE_COLUMNS: Final = """g.id, g.owner_user_id, g.api_key_id, g.task_id, g.shot_index, g.status,
                   g.request, g.output, g.created_at, g.submitted_at, g.finished_at"""

# 记录 j 被下载过，它的这些来源也算下载过。规则同 iclip.video_generation_report，只是不追到样片：样片不计入
# 有效率。
_CREDITED_SOURCES: Final = """
                SELECT j.source_job_id WHERE j.operation = 'enhance'
                UNION ALL
                SELECT (v.value ->> 'jobId')::uuid
                FROM jsonb_array_elements(
                    CASE WHEN j.kind = 'whole_film'
                          AND jsonb_typeof(j.request -> 'videos') = 'array'
                         THEN j.request -> 'videos' END) v(value)
                UNION ALL
                SELECT (v.value ->> 'sourceJobId')::uuid
                FROM jsonb_array_elements(
                    CASE WHEN j.operation = 'compose'
                          AND jsonb_typeof(j.request -> 'segments') = 'array'
                         THEN j.request -> 'segments' END) v(value)
                UNION ALL
                SELECT j.root_job_id"""

# conversation_id 取真实存在的对话行（generation_jobs 上没有外键）；没对话时镜号无从归组，记为空。
# draft：样片。样片不计入有效率和重试次数，由它转出的 1080p 照常计入。
# same_shot_draft：由样片转出的 1080p，且样片在同一段对话、同一个镜号里时，是那条样片的 id。
# rated：计入有效率的出片，只在窗口内完成的和窗口内新建对话的里面判定。
# downloaded_at：rated 的出片第一次被下载的时刻。下载只会晚于完成，所以只从这批里最早一条完成以后的
# 下载往回找来源。
# OFFSET 0 让子查询逐行走索引，否则窗口一大规划器就改成扫全表。
_VIDEOS: Final = f"""
    WITH RECURSIVE scoped AS (
        SELECT c.id AS conversation_id, c.task_id AS conversation_task_id,
               c.api_key_id AS conversation_api_key_id, g.*
        FROM unnest(CAST(:conversations AS uuid[])) AS s(id)
        JOIN iclip.conversations c ON c.id = s.id
        CROSS JOIN LATERAL (
            SELECT {_TAKE_COLUMNS}
            FROM iclip.generation_jobs g
            WHERE g.conversation_id = c.id AND {_TAKE}
            OFFSET 0
        ) g
        UNION ALL
        SELECT NULL, NULL, NULL, g.*
        FROM unnest(CAST(:orphans AS uuid[])) AS s(id)
        CROSS JOIN LATERAL (
            SELECT {_TAKE_COLUMNS}
            FROM iclip.generation_jobs g
            WHERE g.id = s.id
            OFFSET 0
        ) g
    ),
    rated AS (
        SELECT g.id, g.finished_at
        FROM scoped g
        WHERE {_DELIVERED} AND g.api_key_id IS NULL AND g.conversation_api_key_id IS NULL
          AND NOT {_DRAFT}
          AND (g.finished_at >= CAST(:since AS timestamptz)
               OR g.conversation_id = ANY(CAST(:created AS uuid[])))
    ),
    credited(id, at) AS (
        SELECT e.job_id, min(e.occurred_at)
        FROM iclip.tracking_events e
        WHERE e.name = 'video.downloaded' AND e.job_id IS NOT NULL
          AND e.occurred_at >= (SELECT min(t.finished_at) FROM rated t)
        GROUP BY e.job_id
        UNION
        SELECT s.id, d.at
        FROM credited d
        CROSS JOIN LATERAL (
            SELECT o.id
            FROM iclip.generation_jobs j
            CROSS JOIN LATERAL ({_CREDITED_SOURCES}
            ) o(id)
            WHERE j.id = d.id AND o.id IS NOT NULL
            OFFSET 0
        ) s
    )
    SELECT g.id, g.conversation_id, g.status, g.created_at, g.submitted_at, g.finished_at,
           (g.output ->> 'duration_ms')::int AS duration_ms,
           q.model,
           {_DELIVERED} AS delivered,
           {_DRAFT} AS draft,
           CASE WHEN g.conversation_id IS NOT NULL THEN g.shot_index END AS shot,
           u.username AS user_name,
           CASE WHEN g.conversation_id IS NOT NULL THEN g.conversation_task_id
                ELSE g.task_id END AS task_id,
           (SELECT d.id FROM iclip.generation_jobs d
            WHERE d.id = q.draft_job_id AND d.conversation_id = g.conversation_id
              AND d.shot_index = g.shot_index) AS same_shot_draft,
           t.id IS NOT NULL AS rated,
           d.at AS downloaded_at
    FROM scoped g
    JOIN iclip.users u ON u.id = g.owner_user_id
    LEFT JOIN LATERAL jsonb_to_record(g.request) AS q(model text, draft_job_id uuid) ON TRUE
    LEFT JOIN rated t ON t.id = g.id
    LEFT JOIN (SELECT c.id, min(c.at) AS at FROM credited c GROUP BY c.id) d ON d.id = t.id"""

_PERSON: Final = f"""
    WITH latest_video_owner AS (
        SELECT DISTINCT ON (v.conversation_id) v.conversation_id, v.user_name
        FROM videos v
        ORDER BY v.conversation_id, v.created_at DESC, v.id DESC
    )
    SELECT c.id AS conversation_id, c.title, c.owner_user_id, c.task_id,
           c.created_at, c.updated_at, c.deleted_at,
           COALESCE(f.latest_user_name, o.user_name) AS user_name,
           f.first_prompt_at,
           c.same_as IS NOT NULL AS same_style
    FROM unnest(CAST(:conversations AS uuid[])) AS s(id)
    JOIN iclip.conversations c ON c.id = s.id
    LEFT JOIN {SESSION_FACTS} ON f.conversation_id = c.id
    LEFT JOIN latest_video_owner o ON o.conversation_id = c.id"""


def _shots(videos: str) -> str:
    return f"""
    SELECT v.conversation_id, v.shot, v.task_id,
           count(*) AS attempts,
           min(v.finished_at) AS first_at,
           max(v.finished_at) AS last_at,
           count(*) = 1 AS one_take,
           (array_agg(v.user_name ORDER BY v.finished_at, v.id))[1] AS user_name
    FROM {videos} v
    WHERE v.delivered AND NOT v.draft AND v.shot IS NOT NULL
    GROUP BY v.conversation_id, v.shot, v.task_id"""


_RUNS: Final = f"""
    SELECT f.created_at, f.user_name, p.conversation_id, p.task_id
    FROM {PROMPT_FACTS}
    JOIN person p ON p.conversation_id = f.conversation_id"""

_AGENT_RUNS: Final = f"""
    SELECT f.user_name, p.conversation_id, p.task_id, f.started_at, f.ended_at
    FROM {RUN_FACTS}
    JOIN person p ON p.conversation_id = f.conversation_id"""

_STARTED_AT: Final = "COALESCE(p.first_prompt_at, p.created_at)"


def _active_cycles(videos: str) -> str:
    return f"""
    WITH cycles AS (
        SELECT d.conversation_id, p.user_name, p.task_id, d.delivered_at,
               {_STARTED_AT} AS started_at
        FROM (
            SELECT v.conversation_id, max(v.finished_at) AS delivered_at
            FROM {videos} v
            WHERE v.delivered
            GROUP BY v.conversation_id
        ) d
        JOIN person p ON p.conversation_id = d.conversation_id
    ),
    cycle_spans AS (
        SELECT y.conversation_id,
               greatest(a.started_at, y.started_at) AS s,
               least(a.ended_at, y.delivered_at) AS e
        FROM cycles y
        JOIN agent_runs a ON a.conversation_id = y.conversation_id
        WHERE a.started_at <= y.delivered_at AND a.ended_at >= y.started_at
    ),
    cycle_reach AS (
        SELECT z.conversation_id, z.s, z.e,
               max(z.e) OVER (PARTITION BY z.conversation_id ORDER BY z.s, z.e
                              ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS reach
        FROM cycle_spans z
    ),
    cycle_islands AS (
        SELECT m.conversation_id, m.s, m.e,
               sum(CASE WHEN m.reach IS NULL OR m.s > m.reach THEN 1 ELSE 0 END)
                   OVER (PARTITION BY m.conversation_id ORDER BY m.s, m.e
                         ROWS UNBOUNDED PRECEDING) AS island
        FROM cycle_reach m
    ),
    island_spans AS (
        SELECT l.conversation_id, max(l.e) - min(l.s) AS span
        FROM cycle_islands l
        GROUP BY l.conversation_id, l.island
    )
    SELECT y.conversation_id, y.user_name, y.task_id, y.started_at, y.delivered_at,
           sum(extract(epoch FROM w.span)) AS active_seconds
    FROM cycles y
    LEFT JOIN island_spans w ON w.conversation_id = y.conversation_id
    GROUP BY y.conversation_id, y.user_name, y.task_id, y.started_at, y.delivered_at"""


# 镜号为空的行在窗口里会并成一组，两个标记都先要求有镜号；最终出片的同组样片不算废片。
def _takes(videos: str) -> str:
    return f"""
    SELECT v.*,
           v.shot IS NOT NULL AND row_number() OVER shot_takes = 1 AS final,
           v.shot IS NOT NULL AND row_number() OVER shot_takes > 1
               AND v.id IS DISTINCT FROM first_value(v.same_shot_draft) OVER shot_takes
               AS discarded
    FROM {videos} v
    WHERE v.delivered
    WINDOW shot_takes AS (PARTITION BY v.conversation_id, v.shot
                          ORDER BY v.finished_at DESC, v.id DESC)"""


_USAGE: Final = f"""
    SELECT p.conversation_id, p.user_name, p.task_id, f.model_name, f.hour,
           f.requests, f.input_tokens, f.cache_read_tokens, f.cache_write_tokens,
           f.output_tokens
    FROM {USAGE_FACTS}
    JOIN person p ON p.conversation_id = f.conversation_id"""

_TABLES: Final[Mapping[str, str]] = {
    "videos": _VIDEOS,
    "takes": _takes("videos"),
    "person": _PERSON,
    "runs": _RUNS,
    "agent_runs": _AGENT_RUNS,
    "usage_rows": _USAGE,
    "shots": _shots("videos"),
    "active_cycles": _active_cycles("videos"),
}

_PREVIOUS: Final = "previous_"
_PREVIOUS_VIDEOS: Final = """
    SELECT v.id, v.conversation_id, v.submitted_at, v.finished_at, v.duration_ms, v.delivered,
           v.draft, v.shot, v.user_name, v.task_id, v.same_shot_draft, v.rated,
           CASE WHEN v.downloaded_at < CAST(:previous_as_of AS timestamptz)
                THEN v.downloaded_at END AS downloaded_at
    FROM videos v
    WHERE v.delivered AND v.finished_at < CAST(:previous_as_of AS timestamptz)"""


def _elapsed_share(column: str) -> str:
    return f"""CAST(round(u.{column} * least(1, extract(
               epoch FROM CAST(:previous_until AS timestamptz) - u.hour) / 3600)) AS bigint)
               AS {column}"""


# 用量按整点小时合计，上一期截止在一小时中间时，那一小时按截止前所占的比例折算。
_PREVIOUS_USAGE: Final = f"""
    SELECT u.conversation_id, u.user_name, u.task_id, u.hour,
           {_elapsed_share("requests")},
           {_elapsed_share("input_tokens")},
           {_elapsed_share("cache_read_tokens")},
           {_elapsed_share("cache_write_tokens")},
           {_elapsed_share("output_tokens")}
    FROM usage_rows u
    WHERE u.hour >= CAST(:previous_since AS timestamptz)
      AND u.hour < CAST(:previous_until AS timestamptz)"""

_PREVIOUS_TABLES: Final[Mapping[str, str]] = {
    f"{_PREVIOUS}videos": _PREVIOUS_VIDEOS,
    f"{_PREVIOUS}takes": _takes(f"{_PREVIOUS}videos"),
    f"{_PREVIOUS}shots": _shots(f"{_PREVIOUS}videos"),
    f"{_PREVIOUS}active_cycles": _active_cycles(f"{_PREVIOUS}videos"),
    f"{_PREVIOUS}usage_rows": _PREVIOUS_USAGE,
}


# autovacuum 不分析临时表，不手动 ANALYZE 规划器就没有统计信息。
def _build(tables: Mapping[str, str]) -> tuple[TextClause, ...]:
    return tuple(
        statement
        for name, body in tables.items()
        for statement in (
            text(f"CREATE TEMP TABLE {name} ON COMMIT DROP AS {body}"),
            text(f"ANALYZE {name}"),
        )
    )


_BUILD_TABLES: Final = _build(_TABLES)
_BUILD_PREVIOUS_TABLES: Final = _build(_PREVIOUS_TABLES)

_WINDOW: Final = """
    AND (CAST(:since AS timestamptz) IS NULL OR {anchor} >= CAST(:since AS timestamptz))
    AND (CAST(:until AS timestamptz) IS NULL OR {anchor} < CAST(:until AS timestamptz))"""
# same_style 为空不筛，真只留做同款对话里的行，假只留其余的行；没有对话的行 IN 得 NULL，
# COALESCE 成假后归入其余，做同款与其余相加等于不筛。
_FILTERS: Final = """
    AND (CAST(:user_name AS text) IS NULL OR {t}.user_name = CAST(:user_name AS text))
    AND (CAST(:conversation_ids AS uuid[]) IS NULL
         OR {t}.conversation_id = ANY(CAST(:conversation_ids AS uuid[])))
    AND (CAST(:same_style AS boolean) IS NULL
         OR COALESCE({t}.conversation_id IN (SELECT ss.conversation_id FROM person ss
                                             WHERE ss.same_style), false)
            = CAST(:same_style AS boolean))"""


def _spread(expr: str, prefix: str) -> str:
    return f"""
           avg({expr}) AS {prefix}_avg,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY {expr}) AS {prefix}_median,
           percentile_cont(0.9) WITHIN GROUP (ORDER BY {expr}) AS {prefix}_p90,
           count({expr}) AS {prefix}_count"""


def _spread_columns(alias: str, prefix: str) -> str:
    return ", ".join(f"{alias}.{prefix}_{name}" for name in ("avg", "median", "p90", "count"))


# 固定偏移只能写 INTERVAL：文本 '+08'、'UTC+8' 按 POSIX 规则是 UTC-8。
_LOCAL: Final = "AT TIME ZONE INTERVAL '+08:00'"


def _bucket(anchor: str, unit: str = "CAST(:bucket AS text)") -> str:
    return f"date_trunc({unit}, ({anchor}) {_LOCAL}) {_LOCAL}"


_PERIOD_AXIS: Final = f"""
    UNION SELECT generate_series(
        date_trunc(CAST(:bucket AS text), CAST(:since AS timestamptz) {_LOCAL}),
        date_trunc(CAST(:bucket AS text),
                   (COALESCE(CAST(:until AS timestamptz), now()) - interval '1 microsecond')
                   {_LOCAL}),
        CAST('1 ' || CAST(:bucket AS text) AS interval)) {_LOCAL}"""

_METRICS: Final = f"""
WITH completed AS (
    SELECT {{k_video}} AS k,
           count(*) AS completed_videos,
           count(v.downloaded_at) AS downloaded_videos,
           count(*) FILTER (WHERE v.rated) AS rated_videos,
           count(DISTINCT v.task_id) AS delivered_tasks,
           count(DISTINCT v.conversation_id) FILTER (WHERE v.task_id IS NULL)
               AS delivered_orphan_conversations,
           count(DISTINCT v.user_name) AS producers,
           count(v.duration_ms) AS length_videos,
           COALESCE(sum(v.duration_ms), 0) / 1000.0 AS length_seconds,
           COALESCE(sum(v.duration_ms) FILTER (WHERE v.final), 0) / 1000.0
               AS final_length_seconds,
           COALESCE(sum(v.duration_ms) FILTER (WHERE v.discarded), 0) / 1000.0
               AS discarded_length_seconds,
           {_spread("extract(epoch FROM v.finished_at - v.submitted_at)", "upstream")}
    FROM {{source}}takes v
    WHERE TRUE
    {_WINDOW.format(anchor="v.finished_at")}
    {_FILTERS.format(t="v")}
    GROUP BY 1
),
shot_metrics AS (
    SELECT {{k_shot}} AS k,
           count(*) AS shots,
           sum(s.attempts) AS attempts,
           count(*) FILTER (WHERE s.one_take) AS one_take_shots
    FROM {{source}}shots s
    WHERE TRUE
    {_WINDOW.format(anchor="s.first_at")}
    {_FILTERS.format(t="s")}
    GROUP BY 1
),
run_metrics AS (
    SELECT {{k_run}} AS k,
           count(*) AS runs,
           count(DISTINCT r.user_name) AS active_users
    FROM runs r
    WHERE TRUE
    {_WINDOW.format(anchor="r.created_at")}
    {_FILTERS.format(t="r")}
    GROUP BY 1
),
agent_run_metrics AS (
    SELECT {{k_agent_run}} AS k,
           {_spread("extract(epoch FROM a.ended_at - a.started_at)", "agent_run")}
    FROM agent_runs a
    WHERE TRUE
    {_WINDOW.format(anchor="a.started_at")}
    {_FILTERS.format(t="a")}
    GROUP BY 1
),
cycle_metrics AS (
    SELECT {{k_cycle}} AS k,
           count(*) AS delivered_conversations,
           {_spread("extract(epoch FROM y.delivered_at - y.started_at)", "cycle")},
           {_spread("y.active_seconds", "active_cycle")}
    FROM {{source}}active_cycles y
    WHERE TRUE
    {_WINDOW.format(anchor="y.delivered_at")}
    {_FILTERS.format(t="y")}
    GROUP BY 1
),
usage_metrics AS (
    SELECT {{k_usage}} AS k,
           sum(u.requests) AS requests,
           sum(u.input_tokens) AS input_tokens,
           sum(u.cache_read_tokens) AS cache_read_tokens,
           sum(u.cache_write_tokens) AS cache_write_tokens,
           sum(u.output_tokens) AS output_tokens
    FROM {{source}}usage_rows u
    WHERE TRUE
    {_WINDOW.format(anchor="u.hour")}
    {_FILTERS.format(t="u")}
    GROUP BY 1
),
keys AS (
    SELECT k FROM completed UNION SELECT k FROM shot_metrics UNION SELECT k FROM run_metrics
    UNION SELECT k FROM agent_run_metrics UNION SELECT k FROM cycle_metrics
    UNION SELECT k FROM usage_metrics{{axis}}
)
SELECT keys.k,
       c.completed_videos, c.downloaded_videos, c.rated_videos, c.delivered_tasks,
       c.delivered_orphan_conversations, c.producers,
       c.length_videos, c.length_seconds, c.final_length_seconds, c.discarded_length_seconds,
       {_spread_columns("c", "upstream")},
       s.shots, s.attempts, s.one_take_shots,
       r.runs, r.active_users,
       {_spread_columns("a", "agent_run")},
       y.delivered_conversations,
       {_spread_columns("y", "cycle")},
       {_spread_columns("y", "active_cycle")},
       u.requests, u.input_tokens, u.cache_read_tokens, u.cache_write_tokens, u.output_tokens
FROM keys
LEFT JOIN completed c ON c.k = keys.k
LEFT JOIN shot_metrics s ON s.k = keys.k
LEFT JOIN run_metrics r ON r.k = keys.k
LEFT JOIN agent_run_metrics a ON a.k = keys.k
LEFT JOIN cycle_metrics y ON y.k = keys.k
LEFT JOIN usage_metrics u ON u.k = keys.k
WHERE keys.k IS NOT NULL
ORDER BY keys.k
"""


@dataclass(frozen=True, slots=True)
class _Dimension:
    k_video: str
    k_shot: str
    k_run: str
    k_agent_run: str
    k_cycle: str
    k_usage: str
    axis: str = ""

    def sql(self, *, source: str = "") -> str:
        """``source`` 是出片、镜头、时长与用量取自哪一套临时表的表名前缀。"""

        return _METRICS.format(
            source=source,
            k_video=self.k_video,
            k_shot=self.k_shot,
            k_run=self.k_run,
            k_agent_run=self.k_agent_run,
            k_cycle=self.k_cycle,
            k_usage=self.k_usage,
            axis=self.axis,
        )


def _same(column: str) -> _Dimension:
    return _Dimension(
        *(f"{alias}.{column}" for alias in ("v", "s", "r", "a", "y", "u")),
    )


_DIMENSIONS: Final[Mapping[str, _Dimension]] = {
    "overall": _Dimension("'all'", "'all'", "'all'", "'all'", "'all'", "'all'"),
    "user": _same("user_name"),
    "conversation": _same("conversation_id"),
    "period": _Dimension(
        _bucket("v.finished_at"),
        _bucket("s.first_at"),
        _bucket("r.created_at"),
        _bucket("a.started_at"),
        _bucket("y.delivered_at"),
        _bucket("u.hour"),
        axis=_PERIOD_AXIS,
    ),
}
_METRICS_SQL: Final = {name: text(dimension.sql()) for name, dimension in _DIMENSIONS.items()}
_PREVIOUS_OVERALL: Final = text(_DIMENSIONS["overall"].sql(source=_PREVIOUS))

_ATTEMPTS: Final = text(f"""
SELECT s.attempts, count(*) AS shots
FROM shots s
WHERE TRUE
{_WINDOW.format(anchor="s.first_at")}
{_FILTERS.format(t="s")}
GROUP BY s.attempts
ORDER BY s.attempts
""")

# 行与时间窗锚点同 _METRICS 的 completed_videos（takes 即 videos 里 delivered 的行），各模型之和与它相等。
_VIDEO_MODELS: Final = text(f"""
SELECT v.model, count(*) AS videos,
       count(*) FILTER (WHERE v.conversation_id IN (
           SELECT ss.conversation_id FROM person ss WHERE ss.same_style)) AS same_style_videos
FROM videos v
WHERE v.delivered
{_WINDOW.format(anchor="v.finished_at")}
{_FILTERS.format(t="v")}
GROUP BY v.model
ORDER BY videos DESC, v.model NULLS LAST
""")

_ACTIVE_DAYS: Final = text(f"""
SELECT count(DISTINCT {_bucket("r.created_at", "'day'")}) AS days
FROM runs r
WHERE TRUE
{_WINDOW.format(anchor="r.created_at")}
{_FILTERS.format(t="r")}
""")

_DELIVERY_UNITS: Final = text(f"""
SELECT {_bucket("v.finished_at")} AS k,
       array_agg(DISTINCT COALESCE(CAST(v.task_id AS text), 'c:' || CAST(v.conversation_id AS text)))
           AS units
FROM videos v
-- 既没有需求单也没有对话的出片不成件。
WHERE v.delivered AND (v.task_id IS NOT NULL OR v.conversation_id IS NOT NULL)
{_WINDOW.format(anchor="v.finished_at")}
{_FILTERS.format(t="v")}
GROUP BY 1
ORDER BY 1
""")

_USER_DELIVERIES: Final = text(f"""
SELECT v.user_name, {_bucket("v.finished_at")} AS k,
       count(DISTINCT v.task_id)
           + count(DISTINCT v.conversation_id) FILTER (WHERE v.task_id IS NULL) AS deliveries
FROM videos v
WHERE v.delivered AND v.user_name IS NOT NULL
{_WINDOW.format(anchor="v.finished_at")}
GROUP BY 1, 2
""")

_TOP_ORDER: Final = "{t}.attempts DESC, {t}.last_at DESC, {t}.conversation_id, {t}.shot"
_TOP_SHOTS: Final = text(f"""
WITH top AS (
    SELECT s.*
    FROM shots s
    WHERE TRUE
    {_WINDOW.format(anchor="s.first_at")}
    {_FILTERS.format(t="s")}
    ORDER BY {_TOP_ORDER.format(t="s")}
    LIMIT :limit
)
SELECT t.conversation_id, t.shot, t.attempts, p.title, p.user_name
FROM top t
JOIN person p ON p.conversation_id = t.conversation_id
ORDER BY {_TOP_ORDER.format(t="t")}
""")

# 对话行不存在的出片按没对话算，逐条列在 orphan_id。
_DELIVERED_IN_WINDOW: Final = text(f"""
SELECT DISTINCT c.id AS conversation_id,
       CASE WHEN c.id IS NULL THEN g.id END AS orphan_id,
       c.created_at < CAST(:since AS timestamptz) AS opened_before
FROM iclip.generation_jobs g
LEFT JOIN iclip.conversations c ON c.id = g.conversation_id
WHERE {_TAKE} AND {_DELIVERED}
{_WINDOW.format(anchor="g.finished_at")}
""")

_CREATED_CONVERSATIONS: Final = text(f"""
SELECT c.id FROM iclip.conversations c
WHERE TRUE
{_WINDOW.format(anchor="c.created_at")}
""")

# 需求单有没有出过片看它的全部历史：窗口内新建对话所属的需求单，连同单上别的对话与没有对话的出片。
_TASK_HISTORY: Final = text(f"""
WITH window_tasks AS (
    SELECT DISTINCT c.task_id
    FROM iclip.conversations c
    WHERE c.task_id IS NOT NULL
    {_WINDOW.format(anchor="c.created_at")}
)
SELECT c.id AS conversation_id, CAST(NULL AS uuid) AS orphan_id
FROM window_tasks k
JOIN iclip.conversations c ON c.task_id = k.task_id
UNION ALL
SELECT NULL, g.id
FROM window_tasks k
JOIN iclip.generation_jobs g ON g.task_id = k.task_id
LEFT JOIN iclip.conversations c ON c.id = g.conversation_id
WHERE c.id IS NULL AND {_TAKE} AND {_DELIVERED}
""")


_EXECUTIONS: Final = f"""
WITH executions AS (
    SELECT p.conversation_id, p.title, p.user_name, p.task_id, p.created_at, p.deleted_at,
           {_STARTED_AT} AS started_at
    FROM person p
    WHERE p.created_at >= CAST(:since AS timestamptz)
      AND p.created_at < CAST(:until AS timestamptz)
      -- 跑过（有首条消息）或有出片。
      AND (p.first_prompt_at IS NOT NULL
           OR p.conversation_id IN (SELECT v.conversation_id FROM videos v))
),
-- 没有成功镜的对话不在这里，每镜重试为空、也不标反复重试。
shot_totals AS (
    SELECT s.conversation_id,
           sum(s.attempts)::float8 / count(*)::float8 AS retries,
           max(s.attempts) AS most_attempts
    FROM shots s
    WHERE s.conversation_id IN (SELECT e.conversation_id FROM executions e)
    GROUP BY s.conversation_id
),
token_totals AS (
    SELECT u.conversation_id,
           sum(u.input_tokens + u.cache_read_tokens + u.cache_write_tokens + u.output_tokens)::bigint
               AS tokens
    FROM usage_rows u
    WHERE u.conversation_id IN (SELECT e.conversation_id FROM executions e)
    GROUP BY u.conversation_id
),
stuck_tasks AS (
    SELECT e.task_id
    FROM executions e
    WHERE e.task_id IS NOT NULL
    GROUP BY e.task_id
    HAVING count(*) >= CAST(:task_conversations AS int)
       AND e.task_id NOT IN (
           SELECT v.task_id FROM videos v WHERE v.delivered AND v.task_id IS NOT NULL)
),
judged AS (
    SELECT e.*, y.delivered_at, y.active_seconds::float8 AS cycle_seconds, t.retries,
           COALESCE(k.tokens, 0) AS tokens,
           -- 顺序固定：retry、stuck、spend、task_stuck；门槛为空的比较得 NULL，不标。
           array_remove(ARRAY[
               CASE WHEN t.most_attempts >= CAST(:retry_at_least AS int) THEN 'retry' END,
               CASE WHEN e.conversation_id IN (
                   SELECT v.conversation_id FROM videos v
                   WHERE v.status = 'submitted'
                     AND v.submitted_at < CAST(:stuck_before AS timestamptz)
               ) THEN 'stuck' END,
               CASE WHEN COALESCE(k.tokens, 0) > CAST(:spend_tokens AS float8) THEN 'spend' END,
               CASE WHEN e.task_id IN (SELECT q.task_id FROM stuck_tasks q) THEN 'task_stuck' END
           ], NULL) AS anomalies
    FROM executions e
    LEFT JOIN active_cycles y ON y.conversation_id = e.conversation_id
    LEFT JOIN shot_totals t ON t.conversation_id = e.conversation_id
    LEFT JOIN token_totals k ON k.conversation_id = e.conversation_id
),
scoped AS (
    SELECT j.*, {{key}} AS sort_key
    FROM judged j
    WHERE CAST(:user_name AS text) IS NULL OR j.user_name = CAST(:user_name AS text)
),
totals AS (
    SELECT count(*) AS total, count(*) FILTER (WHERE cardinality(s.anomalies) > 0) AS flagged
    FROM scoped s
)
-- 条数对整个筛选范围算；页挂在它上面 LEFT JOIN，空页也回一行条数、页列全空。
SELECT t.total, t.flagged, page.*
FROM totals t
LEFT JOIN LATERAL (
    SELECT s.*, tk.title AS task_title
    FROM scoped s
    LEFT JOIN iclip.tasks tk ON tk.id = s.task_id
    WHERE CAST(:after_id AS uuid) IS NULL
       OR (CAST(:after_value AS {{kind}}) IS NOT NULL
           AND (s.sort_key {{op}} CAST(:after_value AS {{kind}})
                OR (s.sort_key = CAST(:after_value AS {{kind}})
                    AND s.conversation_id {{op}} CAST(:after_id AS uuid))
                OR s.sort_key IS NULL))
       OR (CAST(:after_value AS {{kind}}) IS NULL
           AND s.sort_key IS NULL
           AND s.conversation_id {{op}} CAST(:after_id AS uuid))
    ORDER BY s.sort_key {{direction}} NULLS LAST, s.conversation_id {{direction}}
    LIMIT :limit
) page ON TRUE
ORDER BY page.sort_key {{direction}} NULLS LAST, page.conversation_id {{direction}}
"""

_SORT_KEYS: Final[Mapping[ExecutionSort, tuple[str, str]]] = {
    "start": ("j.created_at", "timestamptz"),
    "retries": ("j.retries", "float8"),
    "cycle": ("j.cycle_seconds", "float8"),
    "tokens": ("j.tokens", "bigint"),
}
_DIRECTIONS: Final[Mapping[SortOrder, tuple[str, str]]] = {
    "asc": ("ASC", ">"),
    "desc": ("DESC", "<"),
}
_EXECUTIONS_SQL: Final[Mapping[tuple[ExecutionSort, SortOrder], TextClause]] = {
    (sort, order): text(_EXECUTIONS.format(key=key, kind=kind, direction=direction, op=op))
    for sort, (key, kind) in _SORT_KEYS.items()
    for order, (direction, op) in _DIRECTIONS.items()
}

_SHOTS_OF: Final = text("""
SELECT s.conversation_id, s.shot, s.attempts, s.one_take
FROM shots s
WHERE s.conversation_id = ANY(CAST(:ids AS uuid[]))
ORDER BY s.conversation_id, s.shot
""")

_USAGE_OF: Final = text("""
SELECT u.conversation_id, u.model_name,
       sum(u.requests) AS requests,
       sum(u.input_tokens) AS input_tokens,
       sum(u.cache_read_tokens) AS cache_read_tokens,
       sum(u.cache_write_tokens) AS cache_write_tokens,
       sum(u.output_tokens) AS output_tokens
FROM usage_rows u
WHERE u.conversation_id = ANY(CAST(:ids AS uuid[]))
GROUP BY u.conversation_id, u.model_name
ORDER BY u.conversation_id, u.model_name
""")


def _scope_params(scope: Scope) -> dict[str, Any]:
    return {
        "since": scope.since,
        "until": scope.until,
        "user_name": scope.user_name,
        "conversation_ids": None,
        "same_style": scope.same_style,
    }


def _ids(values: Iterable[uuid.UUID | None]) -> set[uuid.UUID]:
    return {value for value in values if value is not None}


def _float(value: Any) -> float | None:
    return None if value is None else float(value)


def _int(value: Any) -> int:
    return 0 if value is None else int(value)


def _total(value: Any) -> float:
    return 0.0 if value is None else float(value)


def _spread_of(row: RowMapping, prefix: str) -> SpreadOut | None:
    avg, median, p90 = (_float(row[f"{prefix}_{name}"]) for name in ("avg", "median", "p90"))
    if avg is None or median is None or p90 is None:
        return None
    return SpreadOut(avg=avg, median=median, p90=p90, count=_int(row[f"{prefix}_count"]))


def _usage_of(row: RowMapping) -> UsageOut:
    return UsageOut(
        requests=_int(row["requests"]),
        input_tokens=_int(row["input_tokens"]),
        cache_read_tokens=_int(row["cache_read_tokens"]),
        cache_write_tokens=_int(row["cache_write_tokens"]),
        output_tokens=_int(row["output_tokens"]),
    )


def _metrics_of(row: RowMapping) -> MetricsOut:
    return MetricsOut(
        completed_videos=_int(row["completed_videos"]),
        downloaded_videos=_int(row["downloaded_videos"]),
        rated_videos=_int(row["rated_videos"]),
        delivered_tasks=_int(row["delivered_tasks"]),
        delivered_orphan_conversations=_int(row["delivered_orphan_conversations"]),
        producers=_int(row["producers"]),
        shots=_int(row["shots"]),
        attempts=_int(row["attempts"]),
        one_take_shots=_int(row["one_take_shots"]),
        runs=_int(row["runs"]),
        active_users=_int(row["active_users"]),
        delivered_conversations=_int(row["delivered_conversations"]),
        cycle_seconds=_spread_of(row, "cycle"),
        active_cycle_seconds=_spread_of(row, "active_cycle"),
        agent_run_seconds=_spread_of(row, "agent_run"),
        upstream_seconds=_spread_of(row, "upstream"),
        length_videos=_int(row["length_videos"]),
        length_seconds=_total(row["length_seconds"]),
        final_length_seconds=_total(row["final_length_seconds"]),
        discarded_length_seconds=_total(row["discarded_length_seconds"]),
        usage=_usage_of(row),
    )


@asynccontextmanager
async def audit_connection(engine: AsyncEngine) -> AsyncGenerator[AsyncConnection]:
    async with engine.connect() as conn:
        await conn.execute(text("SET LOCAL jit = off"))
        yield conn


class PgAuditReports:
    def __init__(self, engine: AsyncEngine, stats: RuntimeStats) -> None:
        self._engine = engine
        self._stats = stats

    @asynccontextmanager
    async def snapshot(
        self,
        span: Scope,
        *,
        include_created: bool = False,
        previous: PreviousPeriod | None = None,
    ) -> AsyncGenerator[PgAuditSnapshot]:
        bounds = {"since": span.since, "until": span.until}
        created: Sequence[uuid.UUID] = ()
        history: Sequence[Row[Any]] = ()
        async with audit_connection(self._engine) as conn:
            delivered = (await conn.execute(_DELIVERED_IN_WINDOW, bounds)).all()
            if include_created:
                created = (await conn.execute(_CREATED_CONVERSATIONS, bounds)).scalars().all()
                history = (await conn.execute(_TASK_HISTORY, bounds)).all()
        facts = await self._stats.facts(
            span.since,
            span.until,
            delivered=_ids(row.conversation_id for row in delivered),
            opened_before=_ids(row.conversation_id for row in delivered if row.opened_before),
            created=created,
        )
        found = (*delivered, *history)
        params = {
            **facts.params(),
            "since": span.since,
            "created": created,
            "conversations": sorted(
                {*created, *facts.session_ids(), *_ids(row.conversation_id for row in found)}
            ),
            "orphans": sorted(_ids(row.orphan_id for row in found)),
        }
        async with audit_connection(self._engine) as conn:
            for statement in _BUILD_TABLES:
                await conn.execute(statement, params)
            if previous is not None:
                cut = {
                    "previous_since": previous.since,
                    "previous_until": previous.until,
                    "previous_as_of": previous.as_of,
                }
                for statement in _BUILD_PREVIOUS_TABLES:
                    await conn.execute(statement, cut)
            yield PgAuditSnapshot(conn, span, previous)


class PgAuditSnapshot:
    def __init__(self, conn: AsyncConnection, span: Scope, previous: PreviousPeriod | None) -> None:
        self._conn = conn
        self._span = span
        self._previous = previous

    def _params(self, scope: Scope) -> dict[str, Any]:
        span = self._span
        if scope.since < span.since or (
            span.until is not None and (scope.until is None or scope.until > span.until)
        ):
            raise ValueError("筛选范围越出了快照的时间窗")
        return _scope_params(scope)

    async def _metrics(self, dimension: str, scope: Scope, **extra: Any) -> Sequence[RowMapping]:
        params = {**self._params(scope), **extra}
        return (await self._conn.execute(_METRICS_SQL[dimension], params)).mappings().all()

    async def overall(self, scope: Scope) -> MetricsOut:
        rows = await self._metrics("overall", scope)
        return _metrics_of(rows[0]) if rows else EMPTY_METRICS

    async def previous_overall(self, *, same_style: bool | None = None) -> MetricsOut:
        if self._previous is None:
            raise ValueError("快照没有取上一期")
        scope = Scope(since=self._previous.since, until=self._previous.until, same_style=same_style)
        rows = (await self._conn.execute(_PREVIOUS_OVERALL, self._params(scope))).mappings().all()
        return _metrics_of(rows[0]) if rows else EMPTY_METRICS

    async def by_user(self, scope: Scope) -> Mapping[str, MetricsOut]:
        rows = await self._metrics("user", scope)
        return {str(row["k"]): _metrics_of(row) for row in rows}

    async def by_period(
        self, scope: Scope, *, bucket: OverviewBucket
    ) -> Sequence[PeriodMetricsOut]:
        rows = await self._metrics("period", scope, bucket=bucket)
        return [PeriodMetricsOut(period_start=row["k"], metrics=_metrics_of(row)) for row in rows]

    async def active_days(self, scope: Scope) -> int:
        return int((await self._conn.execute(_ACTIVE_DAYS, self._params(scope))).scalar_one())

    async def delivery_units(
        self, scope: Scope, *, bucket: OverviewBucket
    ) -> Mapping[datetime, frozenset[str]]:
        params = {**self._params(scope), "bucket": bucket}
        rows = (await self._conn.execute(_DELIVERY_UNITS, params)).mappings().all()
        return {row["k"]: frozenset(row["units"]) for row in rows}

    async def user_deliveries(
        self, scope: Scope, *, bucket: OverviewBucket
    ) -> Mapping[str, Mapping[datetime, int]]:
        params = {**self._params(scope), "bucket": bucket}
        rows = (await self._conn.execute(_USER_DELIVERIES, params)).mappings().all()
        found: dict[str, dict[datetime, int]] = {}
        for row in rows:
            found.setdefault(row["user_name"], {})[row["k"]] = int(row["deliveries"])
        return found

    async def top_shots(self, scope: Scope, *, limit: int) -> Sequence[TopShotOut]:
        params = {**self._params(scope), "limit": limit}
        rows = (await self._conn.execute(_TOP_SHOTS, params)).mappings()
        return [
            TopShotOut(
                conversation_id=row["conversation_id"],
                title=row["title"],
                user_name=row["user_name"],
                shot=int(row["shot"]),
                attempts=int(row["attempts"]),
            )
            for row in rows
        ]

    async def attempt_distribution(self, scope: Scope) -> Sequence[AttemptBucketOut]:
        rows = (await self._conn.execute(_ATTEMPTS, self._params(scope))).mappings().all()
        return [
            AttemptBucketOut(attempts=_int(row["attempts"]), shots=_int(row["shots"]))
            for row in rows
        ]

    async def video_models(self, scope: Scope) -> Sequence[VideoModelShareOut]:
        rows = (await self._conn.execute(_VIDEO_MODELS, self._params(scope))).mappings().all()
        return [
            VideoModelShareOut(
                model=row["model"],
                videos=int(row["videos"]),
                same_style_videos=int(row["same_style_videos"]),
            )
            for row in rows
        ]

    async def executions(
        self,
        scope: Scope,
        *,
        sort: ExecutionSort,
        order: SortOrder,
        limit: int,
        after: ExecutionCursor | None,
        spend_tokens: float | None,
        now: datetime,
    ) -> ExecutionPage:
        params = {
            **self._params(scope),
            "retry_at_least": RETRY_AT_LEAST,
            "task_conversations": TASK_CONVERSATIONS,
            "stuck_before": now - timedelta(hours=STUCK_HOURS),
            "spend_tokens": spend_tokens,
            "after_value": after.value if after else None,
            "after_id": after.conversation_id if after else None,
            "limit": limit,
        }
        rows = (await self._conn.execute(_EXECUTIONS_SQL[(sort, order)], params)).mappings().all()
        heads = [row for row in rows if row["conversation_id"] is not None]
        ids = [head["conversation_id"] for head in heads]
        metrics, shots, usage = await self._details(ids) if ids else ({}, {}, {})

        items = [
            ExecutionOut(
                conversation_id=head["conversation_id"],
                title=head["title"],
                user_name=head["user_name"],
                task_id=head["task_id"],
                task_title=head["task_title"],
                created_at=head["created_at"],
                started_at=head["started_at"],
                delivered_at=head["delivered_at"],
                deleted_at=head["deleted_at"],
                metrics=metrics.get(head["conversation_id"], EMPTY_METRICS),
                shots=shots.get(head["conversation_id"], []),
                usage=usage.get(head["conversation_id"], []),
                anomalies=list(head["anomalies"]),
            )
            for head in heads
        ]
        last = (
            ExecutionCursor(
                sort=sort,
                order=order,
                value=heads[-1]["sort_key"],
                conversation_id=heads[-1]["conversation_id"],
            )
            if heads
            else None
        )
        return ExecutionPage(
            items=items, total=_int(rows[0]["total"]), flagged=_int(rows[0]["flagged"]), last=last
        )

    async def _details(
        self, ids: Sequence[uuid.UUID]
    ) -> tuple[
        dict[uuid.UUID, MetricsOut],
        dict[uuid.UUID, list[ExecutionShotOut]],
        dict[uuid.UUID, list[ModelUsageOut]],
    ]:
        scoped = {
            "since": None,
            "until": None,
            "user_name": None,
            "conversation_ids": list(ids),
            "same_style": None,
        }
        metric_rows = (
            (await self._conn.execute(_METRICS_SQL["conversation"], scoped)).mappings().all()
        )
        shot_rows = (await self._conn.execute(_SHOTS_OF, {"ids": list(ids)})).mappings().all()
        usage_rows = (await self._conn.execute(_USAGE_OF, {"ids": list(ids)})).mappings().all()

        shots: dict[uuid.UUID, list[ExecutionShotOut]] = {}
        for row in shot_rows:
            shots.setdefault(row["conversation_id"], []).append(
                ExecutionShotOut(
                    shot=int(row["shot"]),
                    attempts=int(row["attempts"]),
                    one_take=bool(row["one_take"]),
                )
            )
        usage: dict[uuid.UUID, list[ModelUsageOut]] = {}
        for row in usage_rows:
            usage.setdefault(row["conversation_id"], []).append(
                ModelUsageOut(model_name=row["model_name"], usage=_usage_of(row))
            )
        return {row["k"]: _metrics_of(row) for row in metric_rows}, shots, usage


__all__ = ["PgAuditReports", "PgAuditSnapshot", "audit_connection"]
