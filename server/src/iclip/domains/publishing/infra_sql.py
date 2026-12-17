from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Final

from sqlalchemy import (
    Boolean,
    Column,
    Date,
    DateTime,
    ForeignKey,
    Index,
    MetaData,
    PrimaryKeyConstraint,
    Select,
    Table,
    Text,
    Uuid,
    and_,
    delete,
    exists,
    or_,
    select,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.engine.row import RowMapping
from sqlalchemy.ext.asyncio import AsyncEngine
from sqlalchemy.sql.elements import ColumnElement

from iclip.domains.publishing.models import (
    LIVE_STATUSES,
    STATUS_PUBLISHED,
    STATUS_PUBLISHING,
    STATUS_SCHEDULED,
    MetricSnapshot,
    Publication,
)

DB_SCHEMA: Final = "iclip"

metadata_obj = MetaData(schema=DB_SCHEMA)

# 交付版本与需求单属另一个模块，不设外键。
publications_table = Table(
    "publications",
    metadata_obj,
    Column("id", Uuid, primary_key=True),
    Column("delivery_id", Uuid, nullable=False, unique=True),
    Column("task_id", Uuid, nullable=False),
    Column("platform", Text, nullable=False),
    Column("account", Text, nullable=False),
    Column("caption", Text, nullable=False),
    Column("ai_generated", Boolean, nullable=False),
    Column("status", Text, nullable=False),
    Column("channel_id", Text, nullable=True),
    Column("provider_post_id", Text, nullable=True),
    Column("external_url", Text, nullable=True),
    Column("published_at", DateTime(timezone=True), nullable=True),
    Column("scheduled_at", DateTime(timezone=True), nullable=True),
    Column("post_requested_at", DateTime(timezone=True), nullable=True),
    Column("error", Text, nullable=True),
    Column("created_by", Uuid, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("updated_at", DateTime(timezone=True), nullable=False),
)

_P = publications_table.c

Index("ix_publications_task", _P.task_id)

publication_daily_metrics_table = Table(
    "publication_daily_metrics",
    metadata_obj,
    Column(
        "publication_id",
        Uuid,
        ForeignKey(f"{DB_SCHEMA}.publications.id", ondelete="cascade"),
        nullable=False,
    ),
    Column("day", Date, nullable=False),
    Column("metrics", JSONB, nullable=False),
    Column("captured_at", DateTime(timezone=True), nullable=False),
    PrimaryKeyConstraint("publication_id", "day"),
)

_M = publication_daily_metrics_table.c


def _publication(row: RowMapping) -> Publication:
    return Publication(
        id=row["id"],
        delivery_id=row["delivery_id"],
        task_id=row["task_id"],
        platform=row["platform"],
        account=row["account"],
        caption=row["caption"],
        ai_generated=row["ai_generated"],
        status=row["status"],
        channel_id=row["channel_id"],
        provider_post_id=row["provider_post_id"],
        external_url=row["external_url"],
        published_at=row["published_at"],
        scheduled_at=row["scheduled_at"],
        post_requested_at=row["post_requested_at"],
        error=row["error"],
        created_by=row["created_by"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def _mutable(publication: Publication) -> dict[str, object]:
    """除 id、交付版本、需求单与创建时间以外的列。"""

    return {
        "platform": publication.platform,
        "account": publication.account,
        "caption": publication.caption,
        "ai_generated": publication.ai_generated,
        "status": publication.status,
        "channel_id": publication.channel_id,
        "provider_post_id": publication.provider_post_id,
        "external_url": publication.external_url,
        "published_at": publication.published_at,
        "scheduled_at": publication.scheduled_at,
        "post_requested_at": publication.post_requested_at,
        "error": publication.error,
        "created_by": publication.created_by,
        "updated_at": publication.updated_at,
    }


def published_delivery_ids() -> Select[tuple[uuid.UUID]]:
    """已发布的交付 id 的查询；由组合根接给需求单的仓储，算需求单是否已发布。"""

    return select(_P.delivery_id).where(_P.status == STATUS_PUBLISHED)


class SqlPublicationRepository:
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    async def insert(self, publication: Publication) -> bool:
        statement = (
            pg_insert(publications_table)
            .values(
                id=publication.id,
                delivery_id=publication.delivery_id,
                task_id=publication.task_id,
                created_at=publication.created_at,
                **_mutable(publication),
            )
            .on_conflict_do_nothing(index_elements=[_P.delivery_id])
            .returning(_P.id)
        )
        async with self._engine.begin() as conn:
            return (await conn.execute(statement)).first() is not None

    async def swap(self, seen: Publication, new: Publication) -> bool:
        statement = (
            update(publications_table)
            .where(
                _P.id == seen.id,
                _P.status == seen.status,
                _P.updated_at == seen.updated_at,
            )
            .values(**_mutable(new))
            .returning(_P.id)
        )
        async with self._engine.begin() as conn:
            return (await conn.execute(statement)).first() is not None

    async def delete_scheduled(self, publication_id: uuid.UUID) -> bool:
        statement = (
            delete(publications_table)
            .where(_P.id == publication_id, _P.status == STATUS_SCHEDULED)
            .returning(_P.id)
        )
        async with self._engine.begin() as conn:
            return (await conn.execute(statement)).first() is not None

    async def _one(self, condition: ColumnElement[bool]) -> Publication | None:
        async with self._engine.connect() as conn:
            row = (
                (await conn.execute(select(publications_table).where(condition)))
                .mappings()
                .one_or_none()
            )
        return None if row is None else _publication(row)

    async def get(self, publication_id: uuid.UUID) -> Publication | None:
        return await self._one(_P.id == publication_id)

    async def get_by_delivery(self, delivery_id: uuid.UUID) -> Publication | None:
        return await self._one(_P.delivery_id == delivery_id)

    async def _list(self, *conditions: object) -> tuple[Publication, ...]:
        statement = (
            select(publications_table).where(*conditions).order_by(_P.created_at, _P.id)  # type: ignore[arg-type]
        )
        async with self._engine.connect() as conn:
            rows = (await conn.execute(statement)).mappings().all()
        return tuple(_publication(row) for row in rows)

    async def list_by_task(self, task_id: uuid.UUID) -> tuple[Publication, ...]:
        return await self._list(_P.task_id == task_id)

    async def list_by_deliveries(
        self, delivery_ids: Sequence[uuid.UUID]
    ) -> tuple[Publication, ...]:
        if not delivery_ids:
            return ()
        return await self._list(_P.delivery_id.in_(list(delivery_ids)))

    async def list_published_since(self, since: datetime) -> tuple[Publication, ...]:
        return await self._list(
            _P.status == STATUS_PUBLISHED,
            _P.provider_post_id.is_not(None),
            _P.published_at >= since,
        )

    async def list_unsettled(self, now: datetime) -> tuple[Publication, ...]:
        # 人工录入的旧记录没有频道，不是经 Buffer 发起的，不跟踪
        return await self._list(
            or_(
                and_(_P.status == STATUS_PUBLISHING, _P.channel_id.is_not(None)),
                and_(_P.status == STATUS_SCHEDULED, _P.scheduled_at <= now),
            )
        )

    async def list_scheduled_after(self, now: datetime) -> tuple[Publication, ...]:
        return await self._list(_P.status == STATUS_SCHEDULED, _P.scheduled_at > now)

    async def any_live(self, delivery_ids: Sequence[uuid.UUID]) -> bool:
        if not delivery_ids:
            return False
        statement = select(
            exists().where(
                _P.delivery_id.in_(list(delivery_ids)),
                _P.status.in_(sorted(LIVE_STATUSES)),
            )
        )
        async with self._engine.connect() as conn:
            return bool((await conn.execute(statement)).scalar_one())

    async def snapshots(
        self, publication_ids: Sequence[uuid.UUID]
    ) -> Mapping[uuid.UUID, tuple[MetricSnapshot, ...]]:
        if not publication_ids:
            return {}
        statement = (
            select(publication_daily_metrics_table)
            .where(_M.publication_id.in_(list(publication_ids)))
            .order_by(_M.publication_id, _M.day)
        )
        async with self._engine.connect() as conn:
            rows = (await conn.execute(statement)).mappings().all()
        grouped: dict[uuid.UUID, list[MetricSnapshot]] = {}
        for row in rows:
            grouped.setdefault(row["publication_id"], []).append(
                MetricSnapshot(
                    day=row["day"], values=row["metrics"], captured_at=row["captured_at"]
                )
            )
        return {key: tuple(value) for key, value in grouped.items()}

    async def put_snapshot(self, publication_id: uuid.UUID, snapshot: MetricSnapshot) -> None:
        statement = pg_insert(publication_daily_metrics_table).values(
            publication_id=publication_id,
            day=snapshot.day,
            metrics=dict(snapshot.values),
            captured_at=snapshot.captured_at,
        )
        statement = statement.on_conflict_do_update(
            index_elements=[_M.publication_id, _M.day],
            set_={
                "metrics": statement.excluded.metrics,
                "captured_at": statement.excluded.captured_at,
            },
        )
        async with self._engine.begin() as conn:
            await conn.execute(statement)


__all__ = [
    "DB_SCHEMA",
    "SqlPublicationRepository",
    "metadata_obj",
    "publication_daily_metrics_table",
    "publications_table",
    "published_delivery_ids",
]
