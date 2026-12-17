from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Protocol

from iclip.domains.publishing.models import MetricSnapshot, Publication


class PublicationRepository(Protocol):
    async def insert(self, publication: Publication) -> bool:
        """写入一条发布记录；该交付版本已有记录时不写，返回 False。"""
        ...

    async def get(self, publication_id: uuid.UUID) -> Publication | None: ...

    async def list_by_task(self, task_id: uuid.UUID) -> tuple[Publication, ...]:
        """按创建时间排。"""
        ...

    async def list_by_deliveries(
        self, delivery_ids: Sequence[uuid.UUID]
    ) -> tuple[Publication, ...]:
        """按创建时间排。"""
        ...

    async def list_published_since(self, since: datetime) -> tuple[Publication, ...]:
        """已发布、有帖子 id、发布时刻不早于 ``since`` 的记录，按创建时间排。"""
        ...

    async def any_live(self, delivery_ids: Sequence[uuid.UUID]) -> bool:
        """这些交付版本里有没有状态为正在发布或已发布的记录。"""
        ...

    async def snapshots(
        self, publication_ids: Sequence[uuid.UUID]
    ) -> Mapping[uuid.UUID, tuple[MetricSnapshot, ...]]:
        """各发布记录的快照，按日期升序；没有快照的不在答复里。"""
        ...

    async def put_snapshot(self, publication_id: uuid.UUID, snapshot: MetricSnapshot) -> None:
        """写入一天的快照，同一天已有则覆盖。"""
        ...


__all__ = ["PublicationRepository"]
