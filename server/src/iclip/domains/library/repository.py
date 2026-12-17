from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

from iclip.domains.library.models import (
    HitCaseScope,
    MaterialSource,
    Scope,
    VideoCursor,
    WholeFilmScope,
)
from iclip.domains.library.schemas import (
    DeliveryFilmCardOut,
    ExportFilmCardOut,
    HitCaseEntryOut,
    HitCaseOut,
    LibraryAuthorOut,
    LibraryVideoOut,
    ShotGroupOut,
)


@dataclass(frozen=True, slots=True)
class CardRow:
    video: LibraryVideoOut
    conversation_owner: uuid.UUID | None
    conversation_deleted: bool


@dataclass(frozen=True, slots=True)
class ExportFilmCardRow:
    card: ExportFilmCardOut
    conversation_owner: uuid.UUID
    conversation_deleted: bool


# 交付卡不挂对话，没有按读者改的字段，原样就是接口里的卡
WholeFilmCardRow = ExportFilmCardRow | DeliveryFilmCardOut


class LibraryReports(Protocol):
    async def videos(
        self, scope: Scope, *, limit: int, after: VideoCursor | None
    ) -> Sequence[CardRow]: ...

    async def count(self, scope: Scope) -> int: ...

    async def card_of(self, card_id: uuid.UUID) -> CardRow | None: ...

    async def groups_of(self, card_id: uuid.UUID) -> Sequence[ShotGroupOut]: ...

    async def authors(self) -> Sequence[LibraryAuthorOut]: ...

    async def whole_films(
        self, scope: WholeFilmScope, *, limit: int, after: VideoCursor | None
    ) -> Sequence[WholeFilmCardRow]: ...

    async def count_whole_films(self, scope: WholeFilmScope) -> int: ...

    async def whole_film_authors(self) -> Sequence[LibraryAuthorOut]: ...

    async def material_of(self, job_id: uuid.UUID) -> MaterialSource | None: ...

    async def hit_case_entry(self, job_id: uuid.UUID) -> HitCaseEntryOut | None: ...

    async def hit_cases(
        self,
        scope: HitCaseScope,
        *,
        limit: int,
        after: VideoCursor | None,
    ) -> Sequence[HitCaseOut]: ...

    async def count_hit_cases(self, scope: HitCaseScope) -> int: ...

    async def hit_case_authors(self) -> Sequence[LibraryAuthorOut]: ...


__all__ = ["CardRow", "ExportFilmCardRow", "LibraryReports", "WholeFilmCardRow"]
