from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from iclip.domains.library.api import create_library_router
from iclip.domains.library.repository import LibraryReports
from iclip.domains.library.service import HasProductionFiles, LibraryService, ProgramTook


@dataclass(frozen=True)
class LibraryModule:
    routers: tuple[Any, ...]

    service: LibraryService


def build_library_module(
    reports: LibraryReports,
    *,
    has_production_files: HasProductionFiles,
    program_took: ProgramTook,
) -> LibraryModule:
    service = LibraryService(reports, has_production_files=has_production_files)
    return LibraryModule(
        routers=(create_library_router(service, program_took=program_took),), service=service
    )


__all__ = ["LibraryModule", "build_library_module"]
