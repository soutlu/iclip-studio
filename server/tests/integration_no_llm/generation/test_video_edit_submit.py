from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import Callable, Mapping
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import httpx
import pytest
from procrastinate.testing import InMemoryConnector
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from iclip.domains.generation.infra_sql import SqlGenerationRepository, SqlVideoModelChoiceStore
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_SUBMITTED,
    GenerationJob,
    GenerationOutput,
)
from iclip.domains.generation.module import (
    GenerationModule,
    ImageModelConfig,
    build_generation_module,
)
from iclip.domains.generation.queue import GenerationQueueSettings
from iclip.domains.generation.schemas import (
    ComposeSegmentIn,
    VideoComposeIn,
    VideoEditIn,
    VideoEditRequest,
)
from iclip.domains.generation.video import VideoProviderSettings
from iclip.domains.identity.acting import ActAs
from iclip.domains.identity.infra_sql import SqlUserRepository
from iclip.domains.identity.models import Principal
from iclip.platform.media.codec import SOFTWARE
from iclip.platform.media.process import ffmpeg_available
from iclip.platform.object_store.layout import MEDIA_PATHS
from iclip.platform.object_store.store import ObjectStoreUnavailable
from tests.helpers.fetch_url import as_is, rewriting
from tests.helpers.fork_lineage import make_user
from tests.helpers.generation import (
    FakeReferenceAssets,
    FixedLineage,
    IgnoredTakeaways,
    MemoryObjectStore,
    make_job,
    stored_request,
    video_request,
)
from tests.helpers.media import duration_ms_of, synthesize_video
from tests.helpers.media_server import serving
from tests.helpers.model_groups import assign_video_models, default_only

pytestmark = pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe")

MODEL = "vendor-a-seedance-2-5"
FRAME_MS = 100


@pytest.fixture(scope="module")
def base_video() -> bytes:
    with TemporaryDirectory(prefix="edit-fixture-") as tmp:
        return synthesize_video(Path(tmp) / "base.mp4", size="320x240", seconds=6, audio=True)


async def _keep_completion(_conversation_id: uuid.UUID, _owner: uuid.UUID) -> None:
    return None


def _principal(user_id: uuid.UUID) -> Principal:
    return Principal(
        kind="user",
        user_id=user_id,
        permissions=frozenset({"generation:submit"}),
        audit_label="tester",
        username="tester",
    )


async def _edit_module(
    engine: AsyncEngine,
    sent: list[dict[str, Any]],
    *,
    store: MemoryObjectStore,
    fetch_url: Callable[[str], str] = as_is,
    queue_settings: GenerationQueueSettings | None = None,
) -> GenerationModule:
    def upstream(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return httpx.Response(200, json={"task_id": "upstream-1"})

    await assign_video_models(engine, [MODEL])
    return build_generation_module(
        SqlGenerationRepository(engine),
        act_as=ActAs(SqlUserRepository(async_sessionmaker(engine, expire_on_commit=False))),
        clear_completion=_keep_completion,
        takeaways=IgnoredTakeaways(),
        lineage=FixedLineage(),
        references=FakeReferenceAssets(),
        video=VideoProviderSettings(
            submit_url="https://video.test/generate",
            status_base_url="https://video.test/tasks",
            api_key="vk-test",
        ),
        video_models=(MODEL,),
        video_model_choices=SqlVideoModelChoiceStore(engine),
        image_models=[
            ImageModelConfig(name="nano_banana_pro", api_base="https://image.test", concurrency=1)
        ],
        image_default_model="nano_banana_pro",
        image_env="test",
        image_text_to_image_task="text-to-image",
        image_edit_task="image-edit",
        object_store=store,
        public_url=store.public_url,
        queue_connector=InMemoryConnector(),
        media_codec=SOFTWARE,
        fetch_url=fetch_url,
        queue_settings=queue_settings,
        model_groups=default_only(),
        video_transport=httpx.MockTransport(upstream),
    )


def _edit_in(source_job_id: uuid.UUID, *, start_ms: int, end_ms: int) -> VideoEditIn:
    return VideoEditIn(
        mode="edit",
        source_job_id=source_job_id,
        range_start_ms=start_ms,
        range_end_ms=end_ms,
        model=MODEL,
        prompt="换一双鞋",
        user_name="tester",
    )


async def _plant_take(
    repo: SqlGenerationRepository,
    owner: uuid.UUID,
    url: str,
    *,
    duration_ms: int | None = None,
    shot_index: int | None = None,
) -> GenerationJob:
    return await repo.create(
        make_job(
            video_request(),
            status=STATUS_COMPLETED,
            owner_user_id=owner,
            output=GenerationOutput(url=url, duration_ms=duration_ms),
            shot_index=shot_index,
        )
    )


class _UnavailableStore(MemoryObjectStore):
    async def put_public_object(
        self,
        *,
        object_key: str,
        content: bytes,
        content_type: str,
        metadata: Mapping[str, str] | None = None,
    ) -> str:
        raise ObjectStoreUnavailable("桶暂时连不上")


class _HeldStore(MemoryObjectStore):
    def __init__(self) -> None:
        super().__init__()
        self.release = asyncio.Event()
        self.holding = 0

    async def put_public_object(
        self,
        *,
        object_key: str,
        content: bytes,
        content_type: str,
        metadata: Mapping[str, str] | None = None,
    ) -> str:
        self.holding += 1
        await self.release.wait()
        return await super().put_public_object(
            object_key=object_key, content=content, content_type=content_type, metadata=metadata
        )


async def test_edit_cuts_reference_rewrites_fetch_url_and_routes_image_clips(
    engine: AsyncEngine, base_video: bytes
) -> None:
    owner = await make_user(engine)
    repo = SqlGenerationRepository(engine)
    public = "https://cdn.test"
    async with serving({"iclip/agent/base.mp4": base_video}) as server:
        take = await _plant_take(repo, owner, server.url("iclip/agent/base.mp4"))
        for start_ms, end_ms, clip_ms in ((1000, 5000, 4000), (2000, 6040, 4000)):
            store = MemoryObjectStore()
            sent: list[dict[str, Any]] = []
            module = await _edit_module(engine, sent, store=store)
            job = await module.service.submit_video_edit(
                _principal(owner), _edit_in(take.id, start_ms=start_ms, end_ms=end_ms)
            )
            clip_key = MEDIA_PATHS.edit_reference(job_id=job.id)
            clip_url = store.public_url(clip_key)
            req = stored_request(job)
            assert isinstance(req, VideoEditRequest) and req.reference_video_urls == [clip_url]
            assert store.objects == {}
            await module.queue.run_submit(str(job.id))
            edit = await repo.get(job.id, owner=owner)
            assert edit.status == STATUS_SUBMITTED, edit.error_message
            content, content_type = store.objects[clip_key]
            assert content_type == "video/mp4"
            assert abs(await duration_ms_of(content) - clip_ms) <= FRAME_MS
            (body,) = sent
            assert body["reference_video_urls"] == [clip_url]
            assert (body["seconds"], body["user_name"], body["prompt"]) == (
                -1,
                "tester",
                "换一双鞋",
            )
            assert "mode" not in body
            stored_req = stored_request(edit)
            assert isinstance(stored_req, VideoEditRequest)
            assert (stored_req.range_start_ms, stored_req.range_end_ms) == (start_ms, end_ms)

        # Rewritten internal address download
        server.deliveries.clear()
        rw_store = MemoryObjectStore()
        rw_sent: list[dict[str, Any]] = []
        rw_mod = await _edit_module(
            engine, rw_sent, store=rw_store, fetch_url=rewriting(public, server.base_url)
        )
        rw_take = await _plant_take(repo, owner, f"{public}/iclip/agent/base.mp4")
        rw_job = await rw_mod.service.submit_video_edit(
            _principal(owner), _edit_in(rw_take.id, start_ms=1000, end_ms=5000)
        )
        await rw_mod.queue.run_submit(str(rw_job.id))
        assert (await repo.get(rw_job.id, owner=owner)).status == STATUS_SUBMITTED
        assert {d.target for d in server.deliveries} == {"iclip/agent/base.mp4"}
        assert rw_sent[0]["reference_video_urls"] == [
            rw_store.public_url(MEDIA_PATHS.edit_reference(job_id=rw_job.id))
        ]

    # Image clip submits directly without cutting reference video
    img_take = await _plant_take(
        repo, owner, "https://cdn.test/base.mp4", duration_ms=6000, shot_index=2
    )
    img_sent: list[dict[str, Any]] = []
    img_store = MemoryObjectStore()
    img_mod = await _edit_module(engine, img_sent, store=img_store)
    img_job = await img_mod.service.submit_video_edit(
        _principal(owner),
        VideoEditIn(
            mode="image",
            source_job_id=img_take.id,
            range_start_ms=1000,
            range_end_ms=2000,
            model=MODEL,
            prompt="参考 @Image1，人物转身",
            user_name="tester",
            seconds=5,
            reference_image_urls=["https://cdn.test/outfit.png"],
        ),
    )
    await img_mod.queue.run_submit(str(img_job.id))
    img_edit = await repo.get(img_job.id, owner=owner)
    assert img_edit.status == STATUS_SUBMITTED
    assert (img_edit.source_job_id, img_edit.root_job_id, img_edit.shot_index) == (
        img_take.id,
        img_take.id,
        2,
    )
    assert img_store.objects == {}
    assert img_sent[0]["reference_video_urls"] == []
    assert img_sent[0]["reference_image_urls"] == ["https://cdn.test/outfit.png"]
    assert img_sent[0]["seconds"] == 5
    assert "provider_options" not in img_sent[0] and "aspect_ratio" not in img_sent[0]


async def test_failed_cut_fails_edit_without_going_upstream(
    engine: AsyncEngine, base_video: bytes
) -> None:
    owner = await make_user(engine)
    repo = SqlGenerationRepository(engine)
    cases: tuple[tuple[dict[str, bytes] | None, type[MemoryObjectStore], str], ...] = (
        ({}, MemoryObjectStore, "MEDIA_SOURCE_UNREACHABLE"),
        ({"base.mp4": b"not a video"}, MemoryObjectStore, "MEDIA_PROCESS_FAILED"),
        (None, _UnavailableStore, "OUTPUT_STORE_FAILED"),
    )
    for served, store_cls, code in cases:
        sent: list[dict[str, Any]] = []
        async with serving({"base.mp4": base_video} if served is None else served) as server:
            module = await _edit_module(engine, sent, store=store_cls())
            take = await _plant_take(repo, owner, server.url("base.mp4"), duration_ms=6000)
            job = await module.service.submit_video_edit(
                _principal(owner), _edit_in(take.id, start_ms=1000, end_ms=5000)
            )
            await module.queue.run_submit(str(job.id))
        edit = await repo.get(job.id, owner=owner)
        assert (edit.status, edit.error_code) == (STATUS_FAILED, code) and sent == []


async def test_composites_and_edit_cuts_share_one_local_processing_limit(
    engine: AsyncEngine, base_video: bytes
) -> None:
    limit = 2
    owner = await make_user(engine)
    principal = _principal(owner)
    repo = SqlGenerationRepository(engine)
    store = _HeldStore()
    sent: list[dict[str, Any]] = []
    async with serving({"base.mp4": base_video}) as server:
        module = await _edit_module(
            engine,
            sent,
            store=store,
            queue_settings=GenerationQueueSettings(compose_concurrency=limit),
        )
        take = await _plant_take(repo, owner, server.url("base.mp4"), duration_ms=6000)
        jobs = [
            await module.service.submit_video_edit(
                principal, _edit_in(take.id, start_ms=1000, end_ms=5000)
            )
            for _ in range(3)
        ] + [
            await module.service.submit_video_compose(
                principal,
                VideoComposeIn(
                    base_job_id=take.id,
                    segments=[ComposeSegmentIn(source_job_id=take.id, start=0, end=1)],
                    user_name="tester",
                ),
            )
            for _ in range(3)
        ]
        runs = [asyncio.create_task(module.queue.run_submit(str(job.id))) for job in jobs]
        async with asyncio.timeout(60):
            while store.holding < limit:
                await asyncio.sleep(0.01)
        await asyncio.sleep(0.3)

        assert store.holding == limit and len(server.deliveries) == limit
        store.release.set()
        await asyncio.gather(*runs)

    assert store.holding == len(jobs) and len(server.deliveries) == len(jobs)
    assert {(await repo.get(j.id, owner=owner)).status for j in jobs[:3]} == {STATUS_SUBMITTED}
    assert {(await repo.get(j.id, owner=owner)).status for j in jobs[3:]} == {STATUS_COMPLETED}
    assert len(sent) == 3
