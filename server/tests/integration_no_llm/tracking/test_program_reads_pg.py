from __future__ import annotations

import uuid
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi import FastAPI
from procrastinate.testing import InMemoryConnector
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.app.bootstrap import build_app
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_SUBMITTED,
    GenerationJob,
    GenerationOutput,
)
from iclip.domains.generation.service import VideoEnhanceSpec
from iclip.domains.identity.models import Principal
from iclip.domains.identity.rbac import ACT_AS_PERMISSION, MANAGE_PERMISSION
from iclip.domains.tracking.models import VIDEO_DOWNLOADED
from iclip.platform.media.codec import SOFTWARE
from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor
from tests.helpers.generation import (
    MEDIA_ENVS,
    MemoryObjectStore,
    config_with_media,
    image_request,
    make_enhancement,
    make_job,
    video_request,
)
from tests.helpers.generation_world import (
    GenerationWorld,
    build_world,
    make_api_key,
    make_principal,
    seed_job,
)

READ = "generation:read"
WEB_PAGE = {"Sec-Fetch-Site": "same-origin"}
ENHANCE = VideoEnhanceSpec(models=("video-enhance",), resolutions=("1080p",), fps=30)
NOW = datetime(2026, 11, 20, 9, 0, tzinfo=UTC)

Row = tuple[str, uuid.UUID, uuid.UUID | None, uuid.UUID, uuid.UUID | None]


def finished(owner: uuid.UUID, **fields: Any) -> GenerationJob:
    return make_job(
        video_request(resolution="720p"),
        owner_user_id=owner,
        status=STATUS_COMPLETED,
        finished_at=NOW,
        output=GenerationOutput(
            url=f"https://cdn.test/{uuid.uuid4()}.mp4", watermark_url="https://cdn.test/wm.mp4"
        ),
        **fields,
    )


@dataclass(frozen=True)
class Shelf:
    """属主的四条完成出片，每条只经一个读接口读到；``enhanced`` 的视频超分结果也是属主的。"""

    owner: Principal
    by_id: GenerationJob
    by_task: GenerationJob
    enhanced: GenerationJob
    enhancement: GenerationJob
    by_list: GenerationJob
    list_task: uuid.UUID

    @property
    def takes(self) -> tuple[GenerationJob, ...]:
        return (self.by_id, self.by_task, self.enhanced, self.by_list)


async def shelf_world(engine: AsyncEngine) -> tuple[GenerationWorld, Shelf]:
    owner = await make_principal(engine, READ)
    enhanced = finished(owner.user_id)
    list_task = uuid.uuid4()
    shelf = Shelf(
        owner=owner,
        by_id=finished(owner.user_id),
        by_task=finished(owner.user_id, provider_task_id="up-1"),
        enhanced=enhanced,
        enhancement=make_enhancement(
            enhanced,
            owner_user_id=owner.user_id,
            status=STATUS_COMPLETED,
            finished_at=NOW,
            output=GenerationOutput(url="https://cdn.test/enhanced-1080p.mp4"),
        ),
        by_list=finished(owner.user_id, task_id=list_task),
        list_task=list_task,
    )
    world = await build_world(engine, [*shelf.takes, shelf.enhancement], enhance=ENHANCE)
    return world, shelf


ROUTES: Mapping[str, tuple[str, str]] = {
    "get": ("by_id", "/generations/{id}"),
    "video_task": ("by_task", "/generations/video/{id}"),
    "enhancements": ("enhanced", "/generations/{id}/enhancements"),
    "list": ("by_list", "/generations?taskId={task}"),
}


async def read(
    world: GenerationWorld,
    granted: Principal,
    path: str,
    headers: Mapping[str, str] | None = None,
) -> None:
    async with world.client(granted) as http:
        response = await http.get(path, headers=headers)
    assert response.status_code == 200, response.text


def path_of(route: str, shelf: Shelf) -> str:
    take, template = ROUTES[route]
    return template.format(id=getattr(shelf, take).id, task=shelf.list_task)


async def recorded(engine: AsyncEngine) -> list[Row]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT name, job_id, conversation_id, user_id, api_key_id"
                " FROM iclip.tracking_events"
            )
        )
        return [(row[0], row[1], row[2], row[3], row[4]) for row in rows]


async def downloaded(engine: AsyncEngine, jobs: Collection[uuid.UUID]) -> dict[uuid.UUID, bool]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT job_id, downloaded FROM iclip.video_generation_report"
                " WHERE job_id = ANY(CAST(:ids AS uuid[]))"
            ),
            {"ids": list(jobs)},
        )
        return {row[0]: row[1] for row in rows}


def download(job: GenerationJob, user: uuid.UUID, key: uuid.UUID | None = None) -> Row:
    return (VIDEO_DOWNLOADED, job.id, None, user, key)


@pytest.mark.parametrize("route", list(ROUTES))
async def test_program_reading_own_finished_video_counts_as_download(
    engine: AsyncEngine, route: str
) -> None:
    world, shelf = await shelf_world(engine)
    take = getattr(shelf, ROUTES[route][0])

    await read(world, shelf.owner, path_of(route, shelf))

    taken = shelf.enhancement if route == "enhancements" else take
    assert await recorded(engine) == [download(taken, shelf.owner.user_id)]
    assert await downloaded(engine, [t.id for t in shelf.takes]) == {
        t.id: t.id == take.id for t in shelf.takes
    }


@pytest.mark.parametrize("route", list(ROUTES))
async def test_web_page_reading_records_nothing(engine: AsyncEngine, route: str) -> None:
    world, shelf = await shelf_world(engine)

    await read(world, shelf.owner, path_of(route, shelf), headers=WEB_PAGE)

    assert await recorded(engine) == []
    assert not any((await downloaded(engine, [t.id for t in shelf.takes])).values())


@pytest.mark.parametrize("route", list(ROUTES))
async def test_api_key_reading_someone_elses_finished_video_counts_as_download(
    engine: AsyncEngine, route: str
) -> None:
    world, shelf = await shelf_world(engine)
    take = getattr(shelf, ROUTES[route][0])
    collector = await make_api_key(engine, READ, ACT_AS_PERMISSION)

    await read(world, collector, path_of(route, shelf))

    taken = shelf.enhancement if route == "enhancements" else take
    assert await recorded(engine) == [
        download(taken, collector.user_id, collector.api_key_id),
    ]


async def test_someone_elses_videos_are_not_recorded_for_open_lists_or_cookie_reads(
    engine: AsyncEngine,
) -> None:
    world, shelf = await shelf_world(engine)
    collector = await make_api_key(engine, READ, ACT_AS_PERMISSION)
    governor = await make_principal(engine, READ, MANAGE_PERMISSION, username="gov")

    await read(world, collector, "/generations")
    for route in ROUTES:
        await read(world, governor, path_of(route, shelf))

    assert await recorded(engine) == []


async def test_program_reads_of_unfinished_failed_or_non_video_records_record_nothing(
    engine: AsyncEngine,
) -> None:
    owner = await make_principal(engine, READ)
    running = make_job(
        video_request(),
        owner_user_id=owner.user_id,
        status=STATUS_SUBMITTED,
        provider_task_id="up-running",
    )
    failed = make_job(
        video_request(),
        owner_user_id=owner.user_id,
        status=STATUS_FAILED,
        finished_at=NOW,
        provider_task_id="up-failed",
        error_code="UPSTREAM_FAILED",
        error_message="上游生成失败",
    )
    picture = make_job(
        image_request(),
        owner_user_id=owner.user_id,
        status=STATUS_COMPLETED,
        finished_at=NOW,
        output=GenerationOutput(url="https://cdn.test/still.png"),
    )
    world = await build_world(engine, [running, failed, picture])

    await read(world, owner, "/generations")
    for job in (running, failed, picture):
        await read(world, owner, f"/generations/{job.id}")
    for job in (running, failed):
        await read(world, owner, f"/generations/video/{job.id}")

    assert await recorded(engine) == []


async def test_reading_the_same_video_again_keeps_one_download_per_person(
    engine: AsyncEngine,
) -> None:
    world, shelf = await shelf_world(engine)
    key = await make_api_key(engine, READ, user_id=shelf.owner.user_id)

    for _ in range(2):
        await read(world, key, path_of("get", shelf))
        await read(world, shelf.owner, path_of("get", shelf))
        await read(world, shelf.owner, "/generations")

    assert sorted(await recorded(engine), key=lambda row: row[1]) == sorted(
        [
            download(shelf.by_id, shelf.owner.user_id, key.api_key_id),
            *(
                download(job, shelf.owner.user_id)
                for job in (shelf.by_task, shelf.enhanced, shelf.enhancement, shelf.by_list)
            ),
        ],
        key=lambda row: row[1],
    )


async def test_session_cookie_program_read_marks_video_downloaded_through_the_app(
    base_env: None, engine: AsyncEngine, pg_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in MEDIA_ENVS.items():
        monkeypatch.setenv(name, value)
    app: FastAPI = build_app(
        config_with_media(),
        engine=engine,
        object_store=MemoryObjectStore(),
        queue_connector=InMemoryConnector(),
        media_codec=SOFTWARE,
    )
    async with make_client(app) as http:
        owner = uuid.UUID(await login_as_editor(http, pg_url))
        program, page = finished(owner), finished(owner)
        for job in (program, page):
            await seed_job(engine, job)

        assert (await http.get(f"/generations/{program.id}")).status_code == 200
        assert (await http.get(f"/generations/{page.id}", headers=WEB_PAGE)).status_code == 200

    assert await downloaded(engine, [program.id, page.id]) == {program.id: True, page.id: False}
