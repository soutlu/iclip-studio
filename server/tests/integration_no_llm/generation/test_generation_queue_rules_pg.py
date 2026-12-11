from __future__ import annotations

import json
import uuid
from collections.abc import Sequence
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from procrastinate.exceptions import ConnectorException
from procrastinate.jobs import Job as QueuedJob
from procrastinate.testing import InMemoryConnector, JobRow
from procrastinate.types import JobToDefer
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from iclip.domains.generation.infra_sql import SqlGenerationRepository, SqlVideoModelChoiceStore
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_SUBMITTED,
    STATUS_SUBMITTING,
    GenerationJob,
    GenerationOutput,
    GenerationStatus,
)
from iclip.domains.generation.module import (
    IMAGE_MODEL_SPECS,
    GenerationModule,
    ImageModelConfig,
    QwenServiceConfig,
    build_generation_module,
)
from iclip.domains.generation.provider import (
    ProviderError,
    ProviderProgress,
    ProviderSubmission,
)
from iclip.domains.generation.queue import (
    QUEUE_POLL,
    GenerationQueue,
    ProviderLane,
    StillRunning,
    submit_queue,
)
from iclip.domains.generation.qwen import QwenEndpoint
from iclip.domains.generation.schemas import SubtitleIn, VideoEnhanceIn
from iclip.domains.generation.service import VideoEnhanceSpec
from iclip.domains.generation.video import VideoProviderSettings
from iclip.domains.identity.acting import ActAs
from iclip.domains.identity.infra_sql import SqlUserRepository
from iclip.platform.media.codec import SOFTWARE
from tests.helpers.fetch_url import as_is
from tests.helpers.generation import (
    FAKE_IMAGE_PROVIDER,
    FAKE_VIDEO_PROVIDER,
    QUEUE_SETTINGS,
    FakeReferenceAssets,
    FixedLineage,
    IgnoredTakeaways,
    MemoryObjectStore,
    ScriptedProvider,
    build_queue,
    image_request,
    make_job,
    video_request,
)
from tests.helpers.generation_world import make_principal, seed_job
from tests.helpers.model_groups import assign_video_models, default_only


class _PollDeferFailsOnce(InMemoryConnector):
    def __init__(self) -> None:
        super().__init__()
        self.poll_failures_left = 1

    async def defer_jobs_all(self, jobs: list[JobToDefer]) -> list[JobRow]:
        if self.poll_failures_left and any(job.task_name == "generation.poll" for job in jobs):
            self.poll_failures_left -= 1
            raise ConnectorException("排轮询时数据库连接断了")
        return await super().defer_jobs_all(jobs)


def _polls(connector: InMemoryConnector) -> list[JobRow]:
    return [row for row in connector.jobs.values() if row["task_name"] == "generation.poll"]


_ANY_JOB = QueuedJob(
    id=1, queue=QUEUE_POLL, lock=None, queueing_lock=None, task_name="generation.poll"
)


def _retry_seconds(
    queue: GenerationQueue, exception: Exception, *, task: str = "generation.poll"
) -> int:
    strategy = queue.app.tasks[task].retry_strategy
    assert strategy is not None
    decision = strategy.get_retry_decision(exception=exception, job=_ANY_JOB)
    assert decision is not None and decision.retry_at is not None
    return round((decision.retry_at - datetime.now(UTC)).total_seconds())


async def test_lost_first_poll_is_scheduled_on_submit_replay(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    job = await seed_job(engine, make_job(video_request()))
    video = ScriptedProvider(
        submission=ProviderSubmission(provider_task_id="t-1", provider_status="queued"),
        progress=ProviderProgress(
            outcome="succeeded",
            provider_status="succeeded",
            output_url="https://cdn.test/v.mp4",
        ),
    )
    connector = _PollDeferFailsOnce()
    queue, _ = build_queue(repo, video=video, connector=connector)

    with pytest.raises(ConnectorException):
        await queue.run_submit(str(job.id))
    assert (await repo.get(job.id, owner=None)).status == STATUS_SUBMITTED
    assert _polls(connector) == []
    assert (
        _retry_seconds(queue, ConnectorException("x"), task="generation.submit")
        == QUEUE_SETTINGS.error_retry_seconds
    )

    await queue.run_submit(str(job.id))
    assert video.submit_calls == [job.id], "补排轮询不能再提交一次"
    assert len(_polls(connector)) == 1

    await queue.run_poll(str(job.id))
    assert (await repo.get(job.id, owner=None)).status == STATUS_COMPLETED


async def test_submit_failure_and_already_terminal_rules(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    pending = await seed_job(engine, make_job(video_request()))
    failing = ScriptedProvider(
        submission=ProviderError("超时了", code="PROVIDER_UNREACHABLE", retryable=True)
    )
    queue, _ = build_queue(repo, video=failing)
    await queue.run_submit(str(pending.id))
    stored_failed = await repo.get(pending.id, owner=None)
    assert (stored_failed.status, stored_failed.error_code) == (
        STATUS_FAILED,
        "PROVIDER_UNREACHABLE",
    )

    done = await seed_job(engine, make_job(video_request(), status=STATUS_COMPLETED))
    video = ScriptedProvider(
        submission=ProviderSubmission(provider_task_id="t-1", provider_status="queued")
    )
    queue, _ = build_queue(repo, video=video)
    await queue.run_submit(str(done.id))
    assert video.submit_calls == []
    assert (await repo.get(done.id, owner=None)).status == STATUS_COMPLETED


async def test_poll_outcomes_duration_running_and_error_retries(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)

    succeeded = await seed_job(
        engine, make_job(video_request(), status=STATUS_SUBMITTED, provider_task_id="t-1")
    )
    q_ok, _ = build_queue(
        repo,
        video=ScriptedProvider(
            progress=ProviderProgress(
                outcome="succeeded",
                provider_status="succeeded",
                output_url="https://cdn.test/v.mp4",
                duration_ms=10042,
            )
        ),
    )
    await q_ok.run_poll(str(succeeded.id))
    done = await repo.get(succeeded.id, owner=None)
    assert (done.status, done.output.duration_ms) == (STATUS_COMPLETED, 10042)

    counted = await seed_job(
        engine, make_job(video_request(), status=STATUS_SUBMITTED, provider_task_id="t-6")
    )
    q_counted, _ = build_queue(
        repo,
        video=ScriptedProvider(
            progress=ProviderProgress(
                outcome="succeeded",
                provider_status="succeeded",
                output_url="https://cdn.test/v.mp4",
                input_tokens=0,
                output_tokens=85000,
            )
        ),
    )
    await q_counted.run_poll(str(counted.id))
    async with engine.connect() as conn:
        rows = await conn.execute(
            text("SELECT id, output FROM iclip.generation_jobs WHERE id IN (:done, :counted)"),
            {"done": succeeded.id, "counted": counted.id},
        )
        stored: dict[uuid.UUID, dict[str, Any]] = {row.id: row.output for row in rows}
    assert (stored[counted.id]["input_tokens"], stored[counted.id]["output_tokens"]) == (0, 85000)
    assert {"input_tokens", "output_tokens"}.isdisjoint(stored[succeeded.id])

    failed = await seed_job(
        engine, make_job(video_request(), status=STATUS_SUBMITTED, provider_task_id="t-2")
    )
    q_fail, _ = build_queue(
        repo,
        video=ScriptedProvider(
            progress=ProviderProgress(
                outcome="failed",
                provider_status="failed",
                error_code="NSFW",
                error_message="被拦了",
            )
        ),
    )
    await q_fail.run_poll(str(failed.id))
    assert (await repo.get(failed.id, owner=None)).error_code == "NSFW"

    running = await seed_job(
        engine, make_job(video_request(), status=STATUS_SUBMITTED, provider_task_id="t-3")
    )
    q_run, _ = build_queue(
        repo,
        video=ScriptedProvider(
            progress=ProviderProgress(outcome="running", provider_status="running")
        ),
    )
    with pytest.raises(StillRunning):
        await q_run.run_poll(str(running.id))
    stored_run = await repo.get(running.id, owner=None)
    assert (stored_run.status, stored_run.provider_status) == (STATUS_SUBMITTED, "running")
    assert _retry_seconds(q_run, StillRunning("还在跑")) == QUEUE_SETTINGS.poll_interval_seconds

    retryable = await seed_job(
        engine, make_job(video_request(), status=STATUS_SUBMITTED, provider_task_id="t-4")
    )
    q_net, _ = build_queue(
        repo,
        video=ScriptedProvider(
            progress=ProviderError("网络抖了", code="PROVIDER_UNREACHABLE", retryable=True)
        ),
    )
    with pytest.raises(ProviderError):
        await q_net.run_poll(str(retryable.id))
    assert (await repo.get(retryable.id, owner=None)).status == STATUS_SUBMITTED
    waited = _retry_seconds(q_net, ProviderError("x", code="Y", retryable=True))
    assert waited == QUEUE_SETTINGS.error_retry_seconds > QUEUE_SETTINGS.poll_interval_seconds

    terminal_err = await seed_job(
        engine, make_job(video_request(), status=STATUS_SUBMITTED, provider_task_id="t-5")
    )
    q_bad, _ = build_queue(
        repo,
        video=ScriptedProvider(
            progress=ProviderError("没见过的状态", code="PROVIDER_BAD_STATUS", retryable=False)
        ),
    )
    await q_bad.run_poll(str(terminal_err.id))
    bad = await repo.get(terminal_err.id, owner=None)
    assert (bad.status, bad.error_code) == (STATUS_FAILED, "PROVIDER_BAD_STATUS")


async def test_default_and_custom_lane_timeouts(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    default = QUEUE_SETTINGS.job_timeout_seconds
    stale = datetime.now(UTC) - timedelta(seconds=default * 2)
    slow_job = await seed_job(
        engine,
        make_job(
            video_request(), status=STATUS_SUBMITTED, provider_task_id="t-1", submitted_at=stale
        ),
    )
    usual_job = await seed_job(
        engine,
        make_job(
            image_request(), status=STATUS_SUBMITTED, provider_task_id="t-2", submitted_at=stale
        ),
    )
    running = ProviderProgress(outcome="running", provider_status="queued")
    slow = ScriptedProvider(name=FAKE_VIDEO_PROVIDER, progress=running)
    usual = ScriptedProvider(name=FAKE_IMAGE_PROVIDER, progress=running)
    queue, _ = build_queue(
        repo,
        lanes=(ProviderLane(slow, 1, timeout_seconds=default * 3), ProviderLane(usual, 1)),
    )

    with pytest.raises(StillRunning):
        await queue.run_poll(str(slow_job.id))
    await queue.run_poll(str(usual_job.id))

    assert (await repo.get(slow_job.id, owner=None)).status == STATUS_SUBMITTED
    assert slow.poll_calls == [slow_job.id]
    assert usual.poll_calls == [], "超时先判掉，不再多问一次"
    timed_out = await repo.get(usual_job.id, owner=None)
    assert (timed_out.status, timed_out.error_code) == (STATUS_FAILED, "PROVIDER_TIMEOUT")
    assert timed_out.error_message is not None and str(default) in timed_out.error_message

    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE iclip.generation_jobs SET submitted_at = :at WHERE id = :id"),
            {
                "id": slow_job.id,
                "at": datetime.now(UTC) - timedelta(seconds=default * 3 + 60),
            },
        )
    await queue.run_poll(str(slow_job.id))
    late = await repo.get(slow_job.id, owner=None)
    assert (late.status, late.error_code) == (STATUS_FAILED, "PROVIDER_TIMEOUT")
    assert late.error_message is not None and str(default * 3) in late.error_message


async def test_concurrent_settlement_and_cleanup_guards(engine: AsyncEngine) -> None:
    cancelled_job = await seed_job(engine, make_job(video_request()))

    class CancelledMeanwhile(SqlGenerationRepository):
        async def get(self, *args: Any, **kwargs: Any) -> GenerationJob:
            read = await super().get(*args, **kwargs)
            await self.mark_failed(
                cancelled_job.id, error_code="CANCELLED", error_message="导出已取消"
            )
            return read

    video = ScriptedProvider(
        submission=ProviderSubmission(provider_task_id="t-1", provider_status="queued")
    )
    cancel_repo = CancelledMeanwhile(engine)
    queue, _ = build_queue(cancel_repo, video=video)
    await queue.run_submit(str(cancelled_job.id))
    stored_cancel = await cancel_repo.get(cancelled_job.id, owner=None)
    assert (stored_cancel.status, stored_cancel.error_code) == (STATUS_FAILED, "CANCELLED")
    assert video.submit_calls == []

    class CompletedDuringCleanup(SqlGenerationRepository):
        async def mark_failed(
            self,
            job_id: uuid.UUID,
            *,
            error_code: str,
            error_message: str,
            provider_status: str | None = None,
            only_if_status: GenerationStatus | None = None,
        ) -> GenerationJob | None:
            await self.mark_completed(
                job_id,
                output=GenerationOutput(url="https://cdn.test/out.png"),
                provider_status="succeeded",
            )
            return await super().mark_failed(
                job_id,
                error_code=error_code,
                error_message=error_message,
                provider_status=provider_status,
                only_if_status=only_if_status,
            )

    stranded = await seed_job(engine, make_job(image_request(), status=STATUS_SUBMITTING))
    cleanup_repo = CompletedDuringCleanup(engine)
    q_clean, _ = build_queue(cleanup_repo)
    await q_clean.run_submit(str(stranded.id))
    stored_clean = await cleanup_repo.get(stranded.id, owner=None)
    assert (stored_clean.status, stored_clean.output.url, stored_clean.error_code) == (
        STATUS_COMPLETED,
        "https://cdn.test/out.png",
        None,
    )


async def test_unconfigured_provider_fails_loudly_and_lanes_route_separately(
    engine: AsyncEngine,
) -> None:
    marked_submitting: list[uuid.UUID] = []

    class Recording(SqlGenerationRepository):
        async def mark_submitting(self, job_id: uuid.UUID) -> GenerationJob | None:
            marked_submitting.append(job_id)
            return await super().mark_submitting(job_id)

    missing_submit = await seed_job(engine, make_job(image_request(), provider="没配过的一家"))
    rec_repo = Recording(engine)
    image = ScriptedProvider(
        submission=ProviderSubmission(provider_task_id="t-1", provider_status="succeeded")
    )
    queue, _ = build_queue(rec_repo, image=image)
    await queue.run_submit(str(missing_submit.id))
    sub_stored = await rec_repo.get(missing_submit.id, owner=None)
    assert (sub_stored.status, sub_stored.error_code) == (STATUS_FAILED, "PROVIDER_NOT_CONFIGURED")
    assert marked_submitting == []
    assert image.submit_calls == []

    missing_poll = await seed_job(
        engine,
        make_job(
            video_request(),
            status=STATUS_SUBMITTED,
            provider="没配过的一家",
            provider_task_id="t-1",
        ),
    )
    video = ScriptedProvider(
        progress=ProviderProgress(outcome="running", provider_status="running")
    )
    q_poll, _ = build_queue(SqlGenerationRepository(engine), video=video)
    await q_poll.run_poll(str(missing_poll.id))
    poll_stored = await SqlGenerationRepository(engine).get(missing_poll.id, owner=None)
    assert (poll_stored.status, poll_stored.error_code) == (
        STATUS_FAILED,
        "PROVIDER_NOT_CONFIGURED",
    )
    assert video.poll_calls == []

    v_job = await seed_job(engine, make_job(video_request()))
    i_job = await seed_job(engine, make_job(image_request()))
    q_route, connector = build_queue(SqlGenerationRepository(engine))
    await q_route.enqueue_submit(v_job)
    await q_route.enqueue_submit(i_job)
    assert {row["queue_name"] for row in connector.jobs.values()} == {
        submit_queue(FAKE_VIDEO_PROVIDER),
        submit_queue(FAKE_IMAGE_PROVIDER),
    }


GATEWAY = "https://image.test"
COMMON_KEYS = {"data_id", "user_name", "prompt", "task_source", "env"}
OWN_KEYS = {
    "nano_banana_pro": {"aspect_ratio", "resolution", "channel"},
    "seedream_v5_pro": {"size", "output_format"},
    "gpt-image-2.5": {"size", "quality"},
}
VIDEO = VideoProviderSettings(
    submit_url="https://video.test/generate",
    status_base_url="https://video.test/tasks",
    api_key="vk-test",
)
GROUPS = default_only(subtitle_api_key="sk-test")
ENHANCE_URL = "https://video.test/videos/enhance/async"
ENHANCE = VideoEnhanceSpec(models=("video-enhance",), resolutions=("1080p", "720p"), fps=30)
SUBTITLES = QwenServiceConfig(
    endpoint=QwenEndpoint(url="https://asr.test/generation", timeout_seconds=30),
    concurrency=1,
)


async def _keep_completion(_conversation_id: uuid.UUID, _owner: uuid.UUID) -> None:
    return None


def _build_module(
    engine: AsyncEngine,
    *,
    names: Sequence[str],
    transport: httpx.AsyncBaseTransport | None = None,
    video: VideoProviderSettings = VIDEO,
    video_enhance: VideoEnhanceSpec | None = None,
    video_transport: httpx.AsyncBaseTransport | None = None,
    subtitles: QwenServiceConfig | None = None,
    image_configs: Sequence[ImageModelConfig] | None = None,
    text_to_image_task: str = "text-to-image",
    image_edit_task: str = "image-edit",
) -> GenerationModule:
    store = MemoryObjectStore()
    return build_generation_module(
        SqlGenerationRepository(engine),
        act_as=ActAs(SqlUserRepository(async_sessionmaker(engine, expire_on_commit=False))),
        clear_completion=_keep_completion,
        takeaways=IgnoredTakeaways(),
        lineage=FixedLineage(),
        references=FakeReferenceAssets(),
        video=video,
        video_enhance=video_enhance,
        video_transport=video_transport,
        subtitles=subtitles,
        video_models=("vendor-a-seedance-2-5",),
        video_model_choices=SqlVideoModelChoiceStore(engine),
        image_models=list(image_configs)
        if image_configs is not None
        else [
            ImageModelConfig(name=name, api_base=f"{GATEWAY}/{name}", concurrency=1)
            for name in names
        ],
        image_default_model=names[0],
        image_env="test",
        image_text_to_image_task=text_to_image_task,
        image_edit_task=image_edit_task,
        object_store=store,
        public_url=store.public_url,
        queue_connector=InMemoryConnector(),
        media_codec=SOFTWARE,
        fetch_url=as_is,
        image_transport=transport,
        model_groups=GROUPS,
    )


async def test_registered_image_models_and_custom_task_routes(engine: AsyncEngine) -> None:
    principal = await make_principal(engine, "generation:submit")
    repo = SqlGenerationRepository(engine)
    sent: dict[str, dict[str, object]] = {}

    def payload_handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            sent[request.url.path.split("/")[1]] = json.loads(request.content)
            return httpx.Response(200, json={"success": True, "output_str": f"{GATEWAY}/o.png"})
        return httpx.Response(200, content=b"PNG", headers={"content-type": "image/png"})

    module = _build_module(
        engine, names=list(IMAGE_MODEL_SPECS), transport=httpx.MockTransport(payload_handler)
    )
    _, declared = module.service.image_models()
    assert dict(declared) == IMAGE_MODEL_SPECS
    for name, spec in IMAGE_MODEL_SPECS.items():
        job = await module.service.submit_image(
            principal,
            image_request(
                model=name, aspect_ratio=spec.aspect_ratios[0], resolution=spec.resolutions[0]
            ),
        )
        assert job.provider == name
        await module.queue.run_submit(str(job.id))
        assert (await repo.get(job.id, owner=None)).status == STATUS_COMPLETED

    assert {name: set(payload) - COMMON_KEYS for name, payload in sent.items()} == OWN_KEYS
    assert all(set(payload) >= COMMON_KEYS for payload in sent.values())

    hit: list[str] = []

    def route_handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            hit.append(str(request.url))
            return httpx.Response(200, json={"success": True, "output_str": f"{GATEWAY}/o.png"})
        return httpx.Response(200, content=b"PNG", headers={"content-type": "image/png"})

    custom = _build_module(
        engine,
        names=["nano_banana_pro", "gpt-image-2.5"],
        transport=httpx.MockTransport(route_handler),
        image_configs=[
            ImageModelConfig(name="nano_banana_pro", api_base=f"{GATEWAY}/nano", concurrency=1),
            ImageModelConfig(
                name="gpt-image-2.5",
                api_base=f"{GATEWAY}/openai/gpt-image",
                concurrency=1,
                text_to_image_task="text-to-image",
                image_edit_task="edit",
            ),
        ],
        text_to_image_task="text-to-image_shared",
        image_edit_task="image-edit_shared",
    )
    for model, references in (
        ("gpt-image-2.5", []),
        ("gpt-image-2.5", [f"{GATEWAY}/ref.png"]),
        ("nano_banana_pro", []),
    ):
        spec = IMAGE_MODEL_SPECS[model]
        job = await custom.service.submit_image(
            principal,
            image_request(
                model=model,
                aspect_ratio=spec.aspect_ratios[0],
                resolution=spec.resolutions[0],
                reference_image_urls=references,
            ),
        )
        await custom.queue.run_submit(str(job.id))

    assert hit == [
        f"{GATEWAY}/openai/gpt-image/text-to-image",
        f"{GATEWAY}/openai/gpt-image/edit",
        f"{GATEWAY}/nano/text-to-image_shared",
    ]


async def test_enhance_wiring_and_manual_only_subtitles(engine: AsyncEngine) -> None:
    principal = await make_principal(engine, "generation:submit")
    repo = SqlGenerationRepository(engine)
    calls: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.method, str(request.url)))
        if request.method == "POST":
            return httpx.Response(200, json={"task_id": "e-1"})
        return httpx.Response(
            200,
            json={
                "status": "succeeded",
                "result": {
                    "output_url": "https://cdn.test/hd.mp4",
                    "watermark_output_url": "https://cdn.test/hd-wm.mp4",
                },
            },
        )

    take = await seed_job(
        engine,
        make_job(
            video_request(resolution="720p"),
            owner_user_id=principal.user_id,
            status=STATUS_COMPLETED,
            output=GenerationOutput(
                url="https://cdn.test/take.mp4", watermark_url="https://cdn.test/take-wm.mp4"
            ),
        ),
    )
    module = _build_module(
        engine,
        names=["nano_banana_pro"],
        video=replace(VIDEO, enhance_submit_url=ENHANCE_URL),
        video_enhance=ENHANCE,
        video_transport=httpx.MockTransport(handler),
        subtitles=SUBTITLES,
    )
    await assign_video_models(engine, ["vendor-a-seedance-2-5"], enhance="video-enhance")

    enhanced = await module.service.submit_video_enhance(
        principal, VideoEnhanceIn(source_job_id=take.id, resolution="1080p", user_name="tester")
    )
    await module.queue.run_submit(str(enhanced.id))
    await module.queue.run_poll(str(enhanced.id))
    done = await repo.get(enhanced.id, owner=None)
    assert (done.status, done.output.url, done.output.watermark_url) == (
        STATUS_COMPLETED,
        "https://cdn.test/hd.mp4",
        "https://cdn.test/hd-wm.mp4",
    )
    assert calls == [
        ("POST", ENHANCE_URL),
        ("GET", "https://video.test/tasks/e-1?user_name=tester"),
    ]

    generated = await module.service.submit_video(principal, video_request())
    await module.queue.run_submit(str(generated.id))
    await module.queue.run_poll(str(generated.id))
    assert (await repo.get(generated.id, owner=None)).status == STATUS_COMPLETED
    assert await repo.list_for_owner(owner=None, limit=50, kind="subtitle") == ()

    manual = await module.service.submit_subtitle(principal, SubtitleIn(source_job_id=generated.id))
    subtitles = await repo.list_for_owner(owner=None, limit=50, kind="subtitle")
    assert [job.id for job in subtitles] == [manual.id]


async def test_module_assembly_rejects_unknown_adapter_and_half_wired_enhance(
    engine: AsyncEngine,
) -> None:
    with pytest.raises(RuntimeError, match="没有 flux 这家图片模型的适配器"):
        _build_module(engine, names=["flux"])

    for video, enhance in (
        (replace(VIDEO, enhance_submit_url=ENHANCE_URL), None),
        (VIDEO, ENHANCE),
    ):
        with pytest.raises(RuntimeError, match="视频超分的提交地址与模型规格须同时配置"):
            _build_module(engine, names=["nano_banana_pro"], video=video, video_enhance=enhance)
