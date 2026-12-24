from __future__ import annotations

import uuid
from collections.abc import Sequence
from typing import Final

from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    MetaData,
    Table,
    Text,
    Uuid,
    func,
    text,
)
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.tracking.models import VIDEO_DOWNLOADED, TrackingEvent
from iclip.platform.db.schema import DB_SCHEMA

metadata_obj = MetaData(schema=DB_SCHEMA)

tracking_events_table = Table(
    "tracking_events",
    metadata_obj,
    Column("id", Uuid, primary_key=True),
    Column("name", Text, nullable=False),
    Column(
        "job_id",
        Uuid,
        ForeignKey(f"{DB_SCHEMA}.generation_jobs.id", name="fk_tracking_events_job"),
        nullable=True,
    ),
    Column("conversation_id", Uuid, nullable=True),
    Column(
        "user_id",
        Uuid,
        ForeignKey(f"{DB_SCHEMA}.users.id", name="fk_tracking_events_user", ondelete="cascade"),
        nullable=False,
    ),
    Column("api_key_id", Uuid, nullable=True),
    Column("occurred_at", DateTime(timezone=True), nullable=False),
    CheckConstraint(
        "job_id IS NOT NULL OR conversation_id IS NOT NULL", name="ck_tracking_events_subject"
    ),
    Index("ix_tracking_events_job", "job_id"),
    Index("ix_tracking_events_conversation", "conversation_id", "occurred_at"),
    Index("ix_tracking_events_name", "name", "occurred_at"),
)

# 记录 g 能算一次下载：成功、有地址的视频或成片。按钮上报与程序取走共用这一条。
_DOWNLOADABLE_JOB: Final = (
    "g.status = 'completed' AND (g.output ->> 'url') IS NOT NULL"
    " AND g.kind IN ('video', 'whole_film')"
)

_DOWNLOADABLE: Final = text(f"""
SELECT EXISTS (
    SELECT 1 FROM iclip.generation_jobs g
    WHERE g.id = :job_id AND {_DOWNLOADABLE_JOB}
)
""")

# 没有唯一约束，真正并发的两次读可能各记一条；报表按条视频去重，不影响统计。
_RECORD_TAKEN: Final = text(f"""
INSERT INTO iclip.tracking_events (id, name, job_id, conversation_id, user_id, api_key_id,
                                   occurred_at)
SELECT t.id, CAST(:name AS text), g.id, NULL, CAST(:user_id AS uuid),
       CAST(:api_key_id AS uuid), now()
FROM unnest(CAST(:job_ids AS uuid[]), CAST(:ids AS uuid[])) AS t(job_id, id)
JOIN iclip.generation_jobs g ON g.id = t.job_id
WHERE (NOT CAST(:own_only AS boolean) OR g.owner_user_id = :user_id) AND {_DOWNLOADABLE_JOB}
  AND NOT EXISTS (
      SELECT 1 FROM iclip.tracking_events e
      WHERE e.name = :name AND e.job_id = g.id AND e.user_id = :user_id
  )
""")


class SqlTrackingRepository:
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    async def downloadable(self, job_id: uuid.UUID) -> bool:
        async with self._engine.connect() as conn:
            return bool((await conn.execute(_DOWNLOADABLE, {"job_id": job_id})).scalar_one())

    async def record(self, event: TrackingEvent) -> None:
        async with self._engine.begin() as conn:
            await conn.execute(
                tracking_events_table.insert().values(
                    id=uuid.uuid4(),
                    name=event.name,
                    job_id=event.job_id,
                    conversation_id=event.conversation_id,
                    user_id=event.user_id,
                    api_key_id=event.api_key_id,
                    occurred_at=func.now(),
                )
            )

    async def record_taken(
        self,
        user_id: uuid.UUID,
        api_key_id: uuid.UUID | None,
        job_ids: Sequence[uuid.UUID],
        *,
        own_only: bool,
    ) -> None:
        # 同一次读里重复的记录只留一条，免得一条语句里自己跟自己重复插入。
        unique = list(dict.fromkeys(job_ids))
        async with self._engine.begin() as conn:
            await conn.execute(
                _RECORD_TAKEN,
                {
                    "name": VIDEO_DOWNLOADED,
                    "user_id": user_id,
                    "api_key_id": api_key_id,
                    "own_only": own_only,
                    "job_ids": unique,
                    "ids": [uuid.uuid4() for _ in unique],
                },
            )


__all__ = ["SqlTrackingRepository", "metadata_obj", "tracking_events_table"]
