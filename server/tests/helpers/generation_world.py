from __future__ import annotations

import uuid
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from fastapi import FastAPI
from procrastinate.testing import InMemoryConnector, JobRow
from procrastinate.types import JobToDefer
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from iclip.domains.generation.api import create_generations_router
from iclip.domains.generation.infra_sql import SqlGenerationRepository, SqlVideoModelChoiceStore
from iclip.domains.generation.model_groups import ModelGroups
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    GenerationJob,
    GenerationKind,
    GenerationOutput,
    GenerationStatus,
)
from iclip.domains.generation.nano_banana import NANO_BANANA_PRO
from iclip.domains.generation.provider import (
    ImageModelSpec,
    ProviderProgress,
    ProviderSubmission,
)
from iclip.domains.generation.queue import GenerationQueue, ProviderLane, submit_queue
from iclip.domains.generation.schemas import VideoGenerationIn
from iclip.domains.generation.seedream import SEEDREAM_V5_PRO
from iclip.domains.generation.service import (
    GenerationService,
    ProviderTarget,
    VideoEnhanceSpec,
)
from iclip.domains.generation.video_model_groups import VideoModelGroups
from iclip.domains.identity.acting import ActAs
from iclip.domains.identity.infra_sql import SqlUserRepository
from iclip.domains.identity.models import Principal
from iclip.domains.tracking.infra_sql import SqlTrackingRepository
from iclip.domains.tracking.service import TrackingService
from tests.helpers.app import app_with_principal
from tests.helpers.generation import (
    FAKE_DUBBING_PROVIDER,
    FAKE_IMAGE_PROVIDER,
    FAKE_MUSIC_PROVIDER,
    FAKE_SUBTITLE_PROVIDER,
    FAKE_VIDEO_PROVIDER,
    QUEUE_SETTINGS,
    FakeMediaProbe,
    FakeReferenceAssets,
    FixedLineage,
    ScriptedProvider,
    make_edit,
    make_job,
    public_url,
    video_request,
)
from tests.helpers.model_groups import assign_video_models, default_only

DEFAULT_VIDEO_MODEL = "vendor-a-seedance-2-5"
VIDEO_MODELS = (
    "vendor-a-seedance-2-5-flash",
    "vendor-a-seedance-2-5",
    "happywan",
    "wan3.0-video-prime",
)
IMAGE_MODELS: Mapping[str, ImageModelSpec] = {
    "nano_banana_pro": NANO_BANANA_PRO.spec,
    "seedream_v5_pro": SEEDREAM_V5_PRO.spec,
}
BASE_URL = "https://example.com/base.mp4"
EDITED_URL = "https://example.com/edited.mp4"
OTHER_URL = "https://example.com/other.mp4"
RIGHT_URL = "https://example.com/right.mp4"
DURATIONS_MS = {
    BASE_URL: 6000,
    "https://example.com/source.mp4": 6000,
}


async def ensure_user(
    engine: AsyncEngine, user_id: uuid.UUID, *, username: str | None = None
) -> uuid.UUID:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO iclip.users"
                " (id, email, username, hashed_password, is_active, is_superuser, is_verified,"
                "  display_name, avatar_url, roles, direct_permissions, city, job_title,"
                "  departments)"
                " VALUES (:id, :email, :username, 'x', true, false, true, '', '',"
                " '[\"editor\"]'::jsonb, '[]'::jsonb, '', '', '[]'::jsonb)"
                " ON CONFLICT (id) DO NOTHING"
            ),
            {"id": user_id, "email": f"{user_id}@example.test", "username": username},
        )
    return user_id


async def make_principal(
    engine: AsyncEngine,
    *permissions: str,
    user_id: uuid.UUID | None = None,
    username: str = "tester",
) -> Principal:
    uid = user_id or uuid.uuid4()
    await ensure_user(engine, uid)
    return Principal(
        kind="user",
        user_id=uid,
        permissions=frozenset(permissions),
        audit_label=username,
        username=username,
    )


async def make_api_key(
    engine: AsyncEngine, *permissions: str, user_id: uuid.UUID | None = None
) -> Principal:
    uid = user_id or uuid.uuid4()
    await ensure_user(engine, uid)
    return Principal(
        kind="api_key",
        user_id=uid,
        permissions=frozenset(permissions),
        audit_label="logan#ci",
        api_key_id=uuid.uuid4(),
        username="logan",
        key_name="ci",
    )


async def seed_job(engine: AsyncEngine, job: GenerationJob) -> GenerationJob:
    await ensure_user(engine, job.owner_user_id)
    repo = SqlGenerationRepository(engine)
    await repo.create(job)
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE iclip.generation_jobs"
                " SET provider_task_id = :provider_task_id,"
                "     provider_status = :provider_status,"
                "     error_code = :error_code,"
                "     error_message = :error_message,"
                "     created_at = :created_at,"
                "     submitted_at = :submitted_at,"
                "     finished_at = :finished_at"
                " WHERE id = :id"
            ),
            {
                "id": job.id,
                "provider_task_id": job.provider_task_id,
                "provider_status": job.provider_status,
                "error_code": job.error_code,
                "error_message": job.error_message,
                "created_at": job.created_at,
                "submitted_at": job.submitted_at,
                "finished_at": job.finished_at,
            },
        )
    return await repo.get(job.id, owner=None)


async def seed_jobs(engine: AsyncEngine, jobs: Sequence[GenerationJob]) -> None:
    for job in jobs:
        await seed_job(engine, job)


async def seed_take(
    engine: AsyncEngine,
    *,
    owner: uuid.UUID,
    conversation: uuid.UUID | None = None,
    shot_index: int | None = None,
    request: VideoGenerationIn | None = None,
    url: str = BASE_URL,
    watermark_url: str | None = "https://example.com/base-wm.mp4",
    duration_ms: int | None = None,
    provider_task_id: str | None = None,
    status: GenerationStatus = STATUS_COMPLETED,
    created_at: datetime | None = None,
    finished_at: datetime | None = None,
    task_id: uuid.UUID | None = None,
    metadata: dict[str, Any] | None = None,
    model_group: str | None = None,
    upstream_model: str | None = None,
) -> GenerationJob:
    from dataclasses import replace

    take = make_job(
        request or video_request(),
        status=status,
        owner_user_id=owner,
        conversation_id=conversation,
        shot_index=shot_index,
        task_id=task_id,
        metadata=metadata,
        provider_task_id=provider_task_id,
        output=GenerationOutput(url=url, watermark_url=watermark_url, duration_ms=duration_ms)
        if status == STATUS_COMPLETED
        else GenerationOutput(),
        created_at=created_at,
        finished_at=finished_at
        if finished_at is not None
        else (datetime.now(UTC) - timedelta(minutes=10) if status == STATUS_COMPLETED else None),
    )
    if model_group is not None or upstream_model is not None:
        take = replace(take, model_group=model_group, upstream_model=upstream_model)
    return await seed_job(engine, take)


async def seed_edit(
    engine: AsyncEngine,
    base: GenerationJob,
    *,
    status: GenerationStatus = STATUS_COMPLETED,
    range_start_ms: int = 1000,
    range_end_ms: int = 4000,
    url: str = EDITED_URL,
) -> GenerationJob:
    edit = make_edit(
        base,
        status=status,
        owner_user_id=base.owner_user_id,
        conversation_id=base.conversation_id,
        range_start_ms=range_start_ms,
        range_end_ms=range_end_ms,
        output=GenerationOutput(url=url if status == STATUS_COMPLETED else None),
        finished_at=datetime.now(UTC) - timedelta(minutes=5)
        if status == STATUS_COMPLETED
        else None,
    )
    return await seed_job(engine, edit)


class ClearedCompletions:
    def __init__(self) -> None:
        self.calls: list[tuple[uuid.UUID, uuid.UUID]] = []

    async def record(self, conversation_id: uuid.UUID, owner: uuid.UUID) -> None:
        self.calls.append((conversation_id, owner))


class FailingSubmitConnector(InMemoryConnector):
    async def defer_jobs_all(self, jobs: list[JobToDefer]) -> list[JobRow]:
        raise RuntimeError("排队失败")


@dataclass
class GenerationWorld:
    engine: AsyncEngine
    repo: SqlGenerationRepository
    users: SqlUserRepository
    queue: GenerationQueue
    connector: InMemoryConnector
    service: GenerationService
    video_models: VideoModelGroups
    probe: FakeMediaProbe
    cleared: ClearedCompletions
    video: ScriptedProvider
    image: ScriptedProvider
    asr: ScriptedProvider
    music: ScriptedProvider
    dubbing: ScriptedProvider

    async def all_jobs(self) -> list[GenerationJob]:
        return list(await self.repo.list_for_owner(owner=None, limit=500))

    async def job_ids(self) -> set[uuid.UUID]:
        return {job.id for job in await self.all_jobs()}

    async def by_kind(self, kind: GenerationKind) -> list[GenerationJob]:
        return list(await self.repo.list_for_owner(owner=None, limit=500, kind=kind))

    async def new_jobs(self, seeded: Collection[uuid.UUID]) -> list[GenerationJob]:
        known = set(seeded)
        return [job for job in await self.all_jobs() if job.id not in known]

    async def only_new(self, seeded: Collection[uuid.UUID] = ()) -> GenerationJob:
        (job,) = await self.new_jobs(seeded)
        return job

    def tasks(self, name: str, provider: str | None = None) -> list[dict[str, Any]]:
        return [
            dict(row)
            for row in self.connector.jobs.values()
            if row["task_name"] == name
            and (provider is None or row["queue_name"] == submit_queue(provider))
        ]

    def app(self, granted: Principal | None) -> FastAPI:
        app = app_with_principal(granted)
        app.include_router(
            create_generations_router(
                self.service,
                act_as=ActAs(self.users),
                takeaways=TrackingService(SqlTrackingRepository(self.engine)),
                video_models=self.video_models,
            )
        )
        return app

    def client(
        self, granted: Principal | None, *, raise_app_exceptions: bool = True
    ) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(
                app=self.app(granted), raise_app_exceptions=raise_app_exceptions
            ),
            base_url="http://testserver",
        )


async def build_world(
    engine: AsyncEngine,
    jobs: Sequence[GenerationJob] = (),
    *,
    video_provider_name: str = FAKE_VIDEO_PROVIDER,
    video_models: tuple[str, ...] = VIDEO_MODELS,
    image_models: Mapping[str, ImageModelSpec] | None = None,
    lineage: FixedLineage | None = None,
    references: FakeReferenceAssets | None = None,
    listed: Collection[uuid.UUID] = (),
    durations: Mapping[str, int] = DURATIONS_MS,
    subtitles: ProviderTarget | None = None,
    music: ProviderTarget | None = None,
    dubbing: str | None = None,
    enhance: VideoEnhanceSpec | None = None,
    model_groups: ModelGroups | None = None,
    drafts: bool = False,
    broken_queue: bool = False,
    video_submission: ProviderSubmission | Exception | None = None,
    video_progress: ProviderProgress | Exception | None = None,
    asr_submission: ProviderSubmission | Exception | None = None,
    music_submission: ProviderSubmission | Exception | None = None,
    dubbing_submission: ProviderSubmission | Exception | None = None,
) -> GenerationWorld:
    repo = SqlGenerationRepository(engine)
    users = SqlUserRepository(async_sessionmaker(engine, expire_on_commit=False))
    await seed_jobs(engine, jobs)

    video = ScriptedProvider(
        name=video_provider_name, submission=video_submission, progress=video_progress
    )
    compose = ScriptedProvider(name="ffmpeg")
    image = ScriptedProvider(name=FAKE_IMAGE_PROVIDER)
    asr = ScriptedProvider(name=FAKE_SUBTITLE_PROVIDER, submission=asr_submission)
    composer = ScriptedProvider(name=FAKE_MUSIC_PROVIDER, submission=music_submission)
    dubber = ScriptedProvider(name=FAKE_DUBBING_PROVIDER, submission=dubbing_submission)

    connector: InMemoryConnector = FailingSubmitConnector() if broken_queue else InMemoryConnector()
    cleared = ClearedCompletions()
    probe = FakeMediaProbe(durations)
    lanes = tuple(
        ProviderLane(provider, 1) for provider in (video, compose, image, asr, composer, dubber)
    )
    queue = GenerationQueue(repo, lanes=lanes, connector=connector, settings=QUEUE_SETTINGS)

    groups = model_groups or default_only()
    enhance_models = () if enhance is None else enhance.models
    assignments = VideoModelGroups(
        SqlVideoModelChoiceStore(engine),
        models=video_models,
        enhance_models=enhance_models,
        named_groups=groups.names,
    )
    await assign_video_models(
        engine,
        video_models,
        default=DEFAULT_VIDEO_MODEL if DEFAULT_VIDEO_MODEL in video_models else None,
        enhance=enhance_models[0] if enhance_models else None,
    )
    resolved_image_models = IMAGE_MODELS if image_models is None else image_models
    service = GenerationService(
        repo,
        queue,
        video_provider_name=video_provider_name,
        compose_provider_name="ffmpeg",
        video_models=assignments,
        image_models=resolved_image_models,
        image_default_model="nano_banana_pro",
        clear_completion=cleared.record,
        lineage=lineage or FixedLineage(),
        media_probe=probe,
        public_url=public_url,
        references=references or FakeReferenceAssets(listed=listed),
        subtitles=subtitles,
        music=music,
        dubbing_provider=dubbing,
        enhance=enhance,
        drafts=drafts,
        model_groups=groups,
    )
    return GenerationWorld(
        engine=engine,
        repo=repo,
        users=users,
        queue=queue,
        connector=connector,
        service=service,
        video_models=assignments,
        probe=probe,
        cleared=cleared,
        video=video,
        image=image,
        asr=asr,
        music=composer,
        dubbing=dubber,
    )
