from __future__ import annotations

import json
import subprocess
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import httpx
import pytest
from PIL import Image, ImageStat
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
from iclip.domains.generation.schemas import (
    ComposeSegmentIn,
    TransitionMode,
    VideoComposeIn,
    VideoTransitionIn,
    VideoTransitionRequest,
)
from iclip.domains.generation.video import VideoProviderSettings
from iclip.domains.identity.acting import ActAs
from iclip.domains.identity.infra_sql import SqlUserRepository
from iclip.domains.identity.models import Principal
from iclip.platform.media.codec import SOFTWARE
from iclip.platform.media.probe import VideoProfile, probe_video
from iclip.platform.media.process import ffmpeg_available
from iclip.platform.object_store.layout import MEDIA_PATHS
from iclip.platform.object_store.store import ObjectStoreUnavailable
from tests.helpers.fetch_url import as_is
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
_LUMA_STEP = 6 * 255 / 219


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


async def _module(
    engine: AsyncEngine, sent: list[dict[str, Any]], *, store: MemoryObjectStore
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
        fetch_url=as_is,
        model_groups=default_only(),
        video_transport=httpx.MockTransport(upstream),
    )


def _numbered_frames(seconds: int) -> bytes:
    with TemporaryDirectory(prefix="transition-fixture-") as tmp:
        path = Path(tmp) / "numbered.mp4"
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y", "-f", "lavfi",
                "-i", f"color=c=black:s=64x64:r=10:d={seconds},format=yuv420p,"
                "geq=lum='16+N*6':cb=128:cr=128",
                "-c:v", "libx264", "-qp", "0", "-pix_fmt", "yuv420p", str(path),
            ],
            check=True,
            capture_output=True,
        )  # fmt: skip
        return path.read_bytes()


@pytest.fixture(scope="module")
def numbered_3() -> bytes:
    return _numbered_frames(3)


@pytest.fixture(scope="module")
def numbered_6() -> bytes:
    return _numbered_frames(6)


@pytest.fixture(scope="module")
def plain_videos() -> dict[str, bytes]:
    with TemporaryDirectory(prefix="transition-fixture-") as tmp:
        root = Path(tmp)
        return {
            "a.mp4": synthesize_video(root / "a.mp4", size="320x240", seconds=6, audio=True),
            "b.mp4": synthesize_video(root / "b.mp4", size="640x360", seconds=6, audio=False),
        }


def _frame_index(jpeg: bytes) -> float:
    with Image.open(BytesIO(jpeg)) as image:
        return ImageStat.Stat(image.convert("L")).mean[0] / _LUMA_STEP


async def _profile_of(content: bytes) -> VideoProfile:
    with TemporaryDirectory(prefix="transition-probe-") as tmp:
        path = Path(tmp) / "out.mp4"
        path.write_bytes(content)
        return await probe_video(path)


async def _plant_take(
    repo: SqlGenerationRepository,
    owner: uuid.UUID,
    url: str,
    *,
    duration_ms: int | None = None,
) -> GenerationJob:
    return await repo.create(
        make_job(
            video_request(resolution="720p"),
            status=STATUS_COMPLETED,
            owner_user_id=owner,
            output=GenerationOutput(url=url, duration_ms=duration_ms),
            finished_at=datetime.now(UTC),
        )
    )


def _transition_in(
    left: GenerationJob,
    right: GenerationJob,
    *,
    mode: TransitionMode,
    left_end_ms: int,
    right_start_ms: int,
    **fields: Any,
) -> VideoTransitionIn:
    return VideoTransitionIn(
        left_job_id=left.id,
        left_end_ms=left_end_ms,
        right_job_id=right.id,
        right_start_ms=right_start_ms,
        mode=mode,
        model=MODEL,
        prompt="人物从门口走到窗边",
        user_name="tester",
        seconds=5 if mode == "first_last_frame" else None,
        **fields,
    )


async def test_first_last_frame_extraction_cut_points_and_output_settings(
    engine: AsyncEngine, numbered_3: bytes
) -> None:
    owner = await make_user(engine)
    repo = SqlGenerationRepository(engine)
    async with serving({"a.mp4": numbered_3, "b.mp4": numbered_3}) as server:
        left = await _plant_take(repo, owner, server.url("a.mp4"))
        right = await _plant_take(repo, owner, server.url("b.mp4"))

        for left_end_ms, right_start_ms, left_frame, right_frame in (
            (1500, 1500, 14, 15),
            (1550, 1550, 15, 16),
            (3040, 0, 29, 0),
        ):
            store = MemoryObjectStore()
            sent: list[dict[str, Any]] = []
            module = await _module(engine, sent, store=store)
            job = await module.service.submit_video_transition(
                _principal(owner),
                _transition_in(
                    left,
                    right,
                    mode="first_last_frame",
                    left_end_ms=left_end_ms,
                    right_start_ms=right_start_ms,
                ),
            )
            first_key = MEDIA_PATHS.transition_first_frame(job_id=job.id)
            last_key = MEDIA_PATHS.transition_last_frame(job_id=job.id)
            frame_urls = [store.public_url(first_key), store.public_url(last_key)]
            req = stored_request(job)
            assert (
                isinstance(req, VideoTransitionRequest) and req.reference_image_urls == frame_urls
            )
            assert store.objects == {}
            await module.queue.run_submit(str(job.id))

            assert (await repo.get(job.id, owner=owner)).status == STATUS_SUBMITTED
            (first, first_type), (last, last_type) = (
                store.objects[first_key],
                store.objects[last_key],
            )
            assert (first_type, last_type) == ("image/jpeg", "image/jpeg")
            assert _frame_index(first) == pytest.approx(left_frame, abs=0.3)
            assert _frame_index(last) == pytest.approx(right_frame, abs=0.3)
            (body,) = sent
            assert body["reference_image_urls"] == frame_urls and body["reference_video_urls"] == []
            assert (body["seconds"], body["prompt"], body["resolution"]) == (
                5,
                "人物从门口走到窗边",
                "720p",
            )
            assert {"aspect_ratio", "generate_audio", "provider_options"}.isdisjoint(body)
            assert {
                "mode",
                "left_job_id",
                "left_end_ms",
                "right_job_id",
                "right_start_ms",
            }.isdisjoint(body)

        # Explicit output settings forwarded upstream
        custom_sent: list[dict[str, Any]] = []
        custom_mod = await _module(engine, custom_sent, store=MemoryObjectStore())
        custom_job = await custom_mod.service.submit_video_transition(
            _principal(owner),
            _transition_in(
                left,
                right,
                mode="first_last_frame",
                left_end_ms=2000,
                right_start_ms=1000,
                resolution="1080p",
                aspect_ratio="adaptive",
                generate_audio=True,
            ),
        )
        await custom_mod.queue.run_submit(str(custom_job.id))
        assert (await repo.get(custom_job.id, owner=owner)).status == STATUS_SUBMITTED
        assert (
            custom_sent[0]["resolution"],
            custom_sent[0]["aspect_ratio"],
            custom_sent[0]["generate_audio"],
        ) == ("1080p", "adaptive", True)


async def test_video_edit_reference_joins_a_tail_and_b_head_and_feeds_compose(
    engine: AsyncEngine, plain_videos: dict[str, bytes]
) -> None:
    owner = await make_user(engine)
    principal = _principal(owner)
    repo = SqlGenerationRepository(engine)
    async with serving(plain_videos) as server:
        left = await _plant_take(repo, owner, server.url("a.mp4"))
        right = await _plant_take(repo, owner, server.url("b.mp4"))
        for left_end_ms, right_start_ms, clip_ms in (
            (4000, 2500, 4500),
            (6000, 4000, 4000),
            (1000, 0, 5000),
        ):
            store = MemoryObjectStore()
            sent: list[dict[str, Any]] = []
            module = await _module(engine, sent, store=store)
            job = await module.service.submit_video_transition(
                principal,
                _transition_in(
                    left,
                    right,
                    mode="video_edit",
                    left_end_ms=left_end_ms,
                    right_start_ms=right_start_ms,
                ),
            )
            clip_key = MEDIA_PATHS.transition_clip(job_id=job.id)
            clip_url = store.public_url(clip_key)
            req = stored_request(job)
            assert isinstance(req, VideoTransitionRequest) and req.reference_video_urls == [
                clip_url
            ]
            await module.queue.run_submit(str(job.id))
            assert (await repo.get(job.id, owner=owner)).status == STATUS_SUBMITTED
            content, content_type = store.objects[clip_key]
            assert content_type == "video/mp4"
            assert abs(await duration_ms_of(content) - clip_ms) <= FRAME_MS
            profile = await _profile_of(content)
            assert (profile.width, profile.height) == (320, 240)
            (body,) = sent
            assert body["reference_video_urls"] == [clip_url]
            assert (body["seconds"], body["provider_options"]) == (
                -1,
                {"omni_reference_task_type": "edit"},
            )

            await repo.mark_completed(
                job.id,
                output=GenerationOutput(url=server.url("t.mp4"), duration_ms=5000),
                provider_status="succeeded",
            )
            composite = await module.service.submit_video_compose(
                principal,
                VideoComposeIn(
                    base_job_id=left.id,
                    segments=[
                        ComposeSegmentIn(source_job_id=left.id, start=0, end=left_end_ms / 1000),
                        ComposeSegmentIn(source_job_id=job.id, start=0),
                        ComposeSegmentIn(source_job_id=right.id, start=right_start_ms / 1000),
                    ],
                    user_name="tester",
                ),
            )
            assert (composite.operation, composite.source_job_id) == ("compose", left.id)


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


async def test_failed_preparation_fails_both_modes_without_going_upstream(
    engine: AsyncEngine, numbered_6: bytes
) -> None:
    owner = await make_user(engine)
    repo = SqlGenerationRepository(engine)
    valid_fixtures = {"a.mp4": numbered_6, "b.mp4": numbered_6}
    cases: tuple[tuple[dict[str, bytes] | None, type[MemoryObjectStore], str], ...] = (
        ({}, MemoryObjectStore, "MEDIA_SOURCE_UNREACHABLE"),
        (
            {"a.mp4": b"not a video", "b.mp4": b"not a video"},
            MemoryObjectStore,
            "MEDIA_PROCESS_FAILED",
        ),
        (None, _UnavailableStore, "OUTPUT_STORE_FAILED"),
    )
    for served, store_cls, code in cases:
        async with serving(valid_fixtures if served is None else served) as server:
            left = await _plant_take(repo, owner, server.url("a.mp4"), duration_ms=6000)
            right = await _plant_take(repo, owner, server.url("b.mp4"), duration_ms=6000)
            for mode in ("first_last_frame", "video_edit"):
                sent: list[dict[str, Any]] = []
                module = await _module(engine, sent, store=store_cls())
                job = await module.service.submit_video_transition(
                    _principal(owner),
                    _transition_in(left, right, mode=mode, left_end_ms=3000, right_start_ms=2000),
                )
                await module.queue.run_submit(str(job.id))
                transition = await repo.get(job.id, owner=owner)
                assert (transition.status, transition.error_code) == (STATUS_FAILED, code)
                assert sent == []
