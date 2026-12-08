from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Final

from iclip_video.iclip_studio.film.film import FILM_PATH, RUN_PATH
from iclip_video.iclip_studio.film.migrate import FilmMigrationError, migrate_project
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.app.conversation_same_style import OLD_FILM_PATH
from iclip.app.runtime_workspace import WorkspaceFiles
from iclip.common.errors import Conflict
from iclip.domains.conversations.infra_sql import conversations_table
from iclip.platform.runtime_api.file_store.namespace import namespace_for

MIGRATED_FILM_PATHS: Final[tuple[str, ...]] = (FILM_PATH, OLD_FILM_PATH)


@dataclass(frozen=True, slots=True)
class FilmMigrationSkip:
    namespace: str
    path: str
    reason: str


@dataclass(frozen=True, slots=True)
class FilmMigrationReport:
    scanned_conversations: int
    current: int
    migrated: int
    skipped: tuple[FilmMigrationSkip, ...]
    conflicts: tuple[str, ...]


async def list_conversation_namespaces(engine: AsyncEngine) -> list[str]:
    """列出库内全部对话的工作区命名空间（含已软删除会话）。"""
    rows = conversations_table.c
    stmt = select(rows.owner_user_id, rows.id).order_by(rows.created_at, rows.id)
    async with engine.connect() as conn:
        result = await conn.execute(stmt)
        return [
            namespace_for(owner, str(conversation_id)) for owner, conversation_id in result.all()
        ]


async def migrate_workspace_films(
    namespaces: Sequence[str],
    store: WorkspaceFiles,
    *,
    dry_run: bool = False,
) -> FilmMigrationReport:
    """批量将各会话工作区中的 v1 工程文件无损升到 v2 格式。"""
    current = 0
    migrated = 0
    skipped: list[FilmMigrationSkip] = []
    conflicts: list[str] = []

    for namespace in namespaces:
        entries = await store.entries(namespace)
        present = {entry.path for entry in entries}
        targets = [path for path in MIGRATED_FILM_PATHS if path in present]
        if not targets:
            continue
        run_file = (
            await store.read(namespace, RUN_PATH)
            if FILM_PATH in targets and RUN_PATH in present
            else None
        )
        for path in targets:
            stored = await store.read(namespace, path)
            if stored is None:
                continue
            run_source = run_file.content if (path == FILM_PATH and run_file is not None) else None
            try:
                updated = migrate_project(stored.content, run_source)
            except FilmMigrationError as exc:
                skipped.append(FilmMigrationSkip(namespace=namespace, path=path, reason=str(exc)))
                continue
            if updated is None:
                current += 1
                continue
            if not dry_run:
                try:
                    await store.write(
                        namespace,
                        path,
                        updated,
                        expected_version=stored.version,
                    )
                except Conflict:
                    conflicts.append(f"{namespace}/{path}")
                    continue
            migrated += 1

    return FilmMigrationReport(
        scanned_conversations=len(namespaces),
        current=current,
        migrated=migrated,
        skipped=tuple(skipped),
        conflicts=tuple(conflicts),
    )


__all__ = [
    "MIGRATED_FILM_PATHS",
    "FilmMigrationReport",
    "FilmMigrationSkip",
    "list_conversation_namespaces",
    "migrate_workspace_films",
]
