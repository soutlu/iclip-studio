from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncGenerator
from typing import Protocol

import httpx
import procrastinate
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.app.bootstrap import build_app
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_SUBMITTING,
    GenerationJob,
)
from iclip.domains.generation.provider import ProviderProgress, ProviderSubmission
from iclip.domains.generation.queue import (
    GenerationQueue,
    GenerationQueueSettings,
    ProviderLane,
    queue_dsn,
    submit_queue,
)
from iclip.platform.db.engine import build_engine
from iclip.platform.media.codec import SOFTWARE
from iclip.platform.queue_workers import STALLED_WORKER_SECONDS
from tests.helpers.fork_lineage import make_user
from tests.helpers.generation import (
    FAKE_IMAGE_PROVIDER,
    FAKE_VIDEO_PROVIDER,
    MEDIA_ENVS,
    MemoryObjectStore,
    ScriptedProvider,
    config_with_media,
    image_request,
    make_job,
    video_request,
)
from tests.helpers.pg import reset_database, truncate_clean

SETTINGS = GenerationQueueSettings(
    poll_interval_seconds=1, error_retry_seconds=2, shutdown_grace_seconds=1
)


class QueueFactory(Protocol):
    async def __call__(
        self, *, video: ScriptedProvider, image: ScriptedProvider
    ) -> GenerationQueue: ...


@pytest.fixture
async def engine(migrated_pg: str) -> AsyncGenerator[AsyncEngine]:
    created = build_engine(migrated_pg)
    async with created.begin() as conn:
        await reset_database(conn)
        await truncate_clean(conn, ("procrastinate_jobs", "procrastinate_workers"), cascade=True)
    try:
        yield created
    finally:
        await created.dispose()


@pytest.fixture
async def queue_factory(engine: AsyncEngine, migrated_pg: str) -> AsyncGenerator[QueueFactory]:
    opened: list[GenerationQueue] = []

    async def make(*, video: ScriptedProvider, image: ScriptedProvider) -> GenerationQueue:
        video.provider_name = FAKE_VIDEO_PROVIDER
        image.provider_name = FAKE_IMAGE_PROVIDER
        queue = GenerationQueue(
            SqlGenerationRepository(engine),
            lanes=(ProviderLane(video, 1), ProviderLane(image, 1)),
            connector=procrastinate.PsycopgConnector(conninfo=queue_dsn(migrated_pg)),
            settings=SETTINGS,
        )
        await queue.app.open_async()
        opened.append(queue)
        return queue

    try:
        yield make
    finally:
        for queue in opened:
            await queue.stop()
            await queue.app.close_async()


async def _submit_task_statuses(engine: AsyncEngine) -> list[str]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT status::text FROM procrastinate_jobs"
                " WHERE task_name = 'generation.submit' ORDER BY id"
            )
        )
    return list(rows.scalars().all())


async def wait_for_status(
    repo: SqlGenerationRepository, job_id: uuid.UUID, expected: str, *, timeout: float = 20.0
) -> None:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    status = ""
    while loop.time() < deadline:
        row = await repo.get(job_id, owner=None)
        status = row.status
        if status == expected:
            return
        await asyncio.sleep(0.1)
    raise AssertionError(f"等 {expected} 超时，现在是 {status}")


async def test_sync_and_async_generations_run_end_to_end_and_dsn_normalizes(
    engine: AsyncEngine, queue_factory: QueueFactory
) -> None:
    assert queue_dsn("postgresql+asyncpg://u:p@h:5432/db") == "postgresql://u:p@h:5432/db"
    assert queue_dsn("postgresql://u:p@h:5432/db") == "postgresql://u:p@h:5432/db"

    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    img_job = await repo.create(make_job(image_request(), owner_user_id=owner))
    vid_job = await repo.create(make_job(video_request(), owner_user_id=owner))
    image = ScriptedProvider(
        submission=ProviderSubmission(
            provider_task_id="img-1",
            provider_status="succeeded",
            output_url="https://cdn.test/out.png",
        )
    )
    video = ScriptedProvider(
        submission=ProviderSubmission(provider_task_id="v-1", provider_status="queued"),
        progress=ProviderProgress(
            outcome="succeeded",
            provider_status="succeeded",
            output_url="https://cdn.test/v.mp4",
        ),
    )
    queue = await queue_factory(video=video, image=image)

    await queue.enqueue_submit(img_job)
    await queue.enqueue_submit(vid_job)
    queue.start()
    await wait_for_status(repo, img_job.id, STATUS_COMPLETED)
    await wait_for_status(repo, vid_job.id, STATUS_COMPLETED)

    stored_img = await repo.get(img_job.id, owner=None)
    assert (stored_img.output.url, stored_img.provider_task_id) == (
        "https://cdn.test/out.png",
        "img-1",
    )
    assert stored_img.submitted_at is not None and stored_img.finished_at is not None
    assert (video.submit_calls, video.poll_calls) == ([vid_job.id], [vid_job.id])
    assert (await repo.get(vid_job.id, owner=None)).output.url == "https://cdn.test/v.mp4"


async def test_a_restart_mid_submit_fails_the_row_honestly(
    engine: AsyncEngine, queue_factory: QueueFactory
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    job = await repo.create(make_job(image_request(), owner_user_id=owner))

    entered = asyncio.Event()

    class Hanging(ScriptedProvider):
        async def submit(self, job: GenerationJob) -> ProviderSubmission:
            self.submit_calls.append(job.id)
            entered.set()
            await asyncio.sleep(3600)
            raise AssertionError("不该走到这里")

    image = Hanging()
    queue = await queue_factory(video=ScriptedProvider(), image=image)
    await queue.enqueue_submit(job)
    queue.start()

    await asyncio.wait_for(entered.wait(), timeout=20)
    assert (await repo.get(job.id, owner=None)).status == STATUS_SUBMITTING
    await queue.stop()
    assert (await repo.get(job.id, owner=None)).status == STATUS_SUBMITTING

    queue.start()
    await wait_for_status(repo, job.id, STATUS_FAILED, timeout=60)
    stored = await repo.get(job.id, owner=None)
    assert stored.error_code == "SUBMIT_INTERRUPTED"
    assert image.submit_calls == [job.id]


async def test_a_hard_killed_worker_is_found_by_heartbeat(
    engine: AsyncEngine, queue_factory: QueueFactory
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    job = await repo.create(make_job(image_request(), owner_user_id=owner))

    queue = await queue_factory(video=ScriptedProvider(), image=ScriptedProvider())
    await queue.enqueue_submit(job)

    worker_id = await queue.app.job_manager.register_worker()
    queued = await queue.app.job_manager.fetch_job(
        queues=[submit_queue(FAKE_IMAGE_PROVIDER)], worker_id=worker_id
    )
    assert queued is not None and queued.id is not None
    assert await _submit_task_statuses(engine) == ["doing"]
    assert await queue.heal_stalled() == 0

    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE procrastinate_workers"
                " SET last_heartbeat = NOW() - make_interval(secs => :seconds)"
            ),
            {"seconds": STALLED_WORKER_SECONDS + 15},
        )
    assert await queue.heal_stalled() == 1
    assert await _submit_task_statuses(engine) == ["todo"]


async def test_app_with_generation_starts_and_stops_cleanly(
    base_env: None, migrated_pg: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in MEDIA_ENVS.items():
        monkeypatch.setenv(name, value)
    app = build_app(config_with_media(), object_store=MemoryObjectStore(), media_codec=SOFTWARE)
    lifespan = app.router.lifespan_context(app)
    await lifespan.__aenter__()
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            assert (await client.get("/healthz")).status_code == 200
            assert (await client.get("/generations")).status_code == 401
    finally:
        await lifespan.__aexit__(None, None, None)
