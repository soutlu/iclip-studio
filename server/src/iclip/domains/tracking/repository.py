from __future__ import annotations

import uuid
from collections.abc import Sequence
from typing import Protocol

from iclip.domains.tracking.models import TrackingEvent


class TrackingRepository(Protocol):
    async def downloadable(self, job_id: uuid.UUID) -> bool: ...

    async def record(self, event: TrackingEvent) -> None: ...

    async def record_taken(
        self, user_id: uuid.UUID, api_key_id: uuid.UUID | None, job_ids: Sequence[uuid.UUID]
    ) -> None:
        """``job_ids`` 里属于 ``user_id``、能算下载的记录，这人还没记过下载的各记一条。"""
        ...


__all__ = ["TrackingRepository"]
