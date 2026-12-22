from __future__ import annotations

import uuid
from dataclasses import replace

from sqlalchemy import (
    Column,
    DateTime,
    Index,
    Integer,
    MetaData,
    Table,
    Text,
    Uuid,
    select,
    text,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.engine.row import RowMapping
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.feedback.models import Feedback, FeedbackContent, should_notify
from iclip.platform.db.schema import DB_SCHEMA

metadata_obj = MetaData(schema=DB_SCHEMA)

# 对话与用户属另一个模块，不设外键。
conversation_feedback_table = Table(
    "conversation_feedback",
    metadata_obj,
    Column("id", Uuid, primary_key=True),
    Column("conversation_id", Uuid, nullable=False),
    Column("prompt_id", Text, nullable=False),
    Column("turn", Integer, nullable=False),
    Column("user_id", Uuid, nullable=False),
    Column("tags", JSONB, nullable=False),
    Column("comment", Text, nullable=True),
    Column("images", JSONB, nullable=False, server_default=text("'[]'::jsonb")),
    Column("error", Text, nullable=True),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("updated_at", DateTime(timezone=True), nullable=False),
)

_F = conversation_feedback_table.c

Index("ix_conversation_feedback_prompt", _F.conversation_id, _F.prompt_id, unique=True)


def _feedback(row: RowMapping) -> Feedback:
    return Feedback(
        id=row["id"],
        conversation_id=row["conversation_id"],
        prompt_id=row["prompt_id"],
        turn=row["turn"],
        user_id=row["user_id"],
        content=FeedbackContent(
            tags=tuple(row["tags"]), comment=row["comment"], images=tuple(row["images"])
        ),
        error=row["error"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def _same(before: Feedback, after: Feedback) -> bool:
    return (before.turn, before.content, before.error) == (after.turn, after.content, after.error)


class SqlFeedbackRepository:
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    async def put(self, feedback: Feedback) -> tuple[Feedback, bool]:
        content = feedback.content
        insert = (
            pg_insert(conversation_feedback_table)
            .values(
                id=feedback.id,
                conversation_id=feedback.conversation_id,
                prompt_id=feedback.prompt_id,
                turn=feedback.turn,
                user_id=feedback.user_id,
                tags=list(content.tags),
                comment=content.comment,
                images=list(content.images),
                error=feedback.error,
                created_at=feedback.created_at,
                updated_at=feedback.updated_at,
            )
            .on_conflict_do_nothing(index_elements=[_F.conversation_id, _F.prompt_id])
            .returning(_F.id)
        )
        async with self._engine.begin() as conn:
            if (await conn.execute(insert)).first() is not None:
                return feedback, should_notify(None, content)
            # 插入撞上唯一索引时会等先插入的事务提交，这里再读就能锁住那一行。
            row = (
                (
                    await conn.execute(
                        select(conversation_feedback_table)
                        .where(
                            _F.conversation_id == feedback.conversation_id,
                            _F.prompt_id == feedback.prompt_id,
                        )
                        .with_for_update()
                    )
                )
                .mappings()
                .one()
            )
            before = _feedback(row)
            after = replace(
                feedback, id=before.id, user_id=before.user_id, created_at=before.created_at
            )
            notify = should_notify(before.content, content)
            if _same(before, after):
                return before, notify
            await conn.execute(
                update(conversation_feedback_table)
                .where(_F.id == before.id)
                .values(
                    turn=after.turn,
                    tags=list(content.tags),
                    comment=content.comment,
                    images=list(content.images),
                    error=after.error,
                    updated_at=after.updated_at,
                )
            )
        return after, notify

    async def get(self, feedback_id: uuid.UUID) -> Feedback | None:
        async with self._engine.connect() as conn:
            row = (
                (
                    await conn.execute(
                        select(conversation_feedback_table).where(_F.id == feedback_id)
                    )
                )
                .mappings()
                .one_or_none()
            )
        return None if row is None else _feedback(row)


__all__ = ["SqlFeedbackRepository", "conversation_feedback_table", "metadata_obj"]
