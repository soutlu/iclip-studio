from __future__ import annotations

import hashlib
import uuid
from collections.abc import Collection, Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

from procrastinate.testing import InMemoryConnector
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from iclip.config import (
    ImageGenerationSection,
    ImageModelSection,
    MediaGenerationSection,
    RuntimeConfig,
    VideoGenerationSection,
)
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_PENDING,
    GenerationJob,
    GenerationKind,
    GenerationOperation,
    GenerationOutput,
    GenerationStatus,
    Inheritance,
)
from iclip.domains.generation.module import ImageModelConfig, build_generation_module
from iclip.domains.generation.ports import VoiceSample
from iclip.domains.generation.provider import (
    ProviderError,
    ProviderProgress,
    ProviderSubmission,
)
from iclip.domains.generation.queue import GenerationQueue, GenerationQueueSettings, ProviderLane
from iclip.domains.generation.repository import GenerationRepository
from iclip.domains.generation.schemas import (
    KIND_AUDIO,
    KIND_DUBBING,
    KIND_IMAGE,
    KIND_SPEECH,
    KIND_SUBTITLE,
    KIND_VIDEO,
    OPERATION_CUT,
    DubbingLine,
    DubbingOriginalReference,
    DubbingReference,
    DubbingRequest,
    ImageGenerationIn,
    MusicRequest,
    SubtitleRequest,
    VideoComposeRequest,
    VideoDraftCompletionRequest,
    VideoEditRequest,
    VideoEnhanceRequest,
    VideoEnhanceResolution,
    VideoGenerationIn,
    VideoTransitionRequest,
    VideoTrialRequest,
    WholeFilmRequest,
    WholeFilmVideoSource,
)
from iclip.domains.generation.service import GenerationService
from iclip.domains.generation.stored_requests import GenerationRequest
from iclip.domains.generation.video import VideoProviderSettings
from iclip.domains.identity.acting import ActAs
from iclip.domains.identity.public import Principal
from iclip.platform.media.codec import SOFTWARE
from iclip.platform.media.errors import MediaError
from iclip.platform.object_store.layout import MEDIA_PATHS
from iclip.platform.object_store.store import StoredObject
from tests.helpers.app import OBJECT_STORE_KEYS, TEST_OBJECT_STORE, make_runtime_config
from tests.helpers.fetch_url import as_is
from tests.helpers.model_groups import default_only

FAKE_VIDEO_PROVIDER = "video_fake"
FAKE_IMAGE_PROVIDER = "image_fake"
FAKE_SUBTITLE_PROVIDER = "subtitle_fake"
FAKE_DUBBING_PROVIDER = "dubbing_fake"
FAKE_MUSIC_PROVIDER = "music_fake"


def video_request(**overrides: Any) -> VideoGenerationIn:
    fields: dict[str, Any] = {
        "model": "vendor-a-seedance-2-5",
        "prompt": "一只猫跳上窗台",
        "user_name": "logan",
        "aspect_ratio": "16:9",
        "seconds": 5,
    }
    fields.update(overrides)
    return VideoGenerationIn(**fields)


def trial_request(**overrides: Any) -> VideoTrialRequest:
    """参考视频的试生成：和出片同一个请求形状，记成 ``trial``。"""

    return VideoTrialRequest(**video_request(**overrides).model_dump())


def draft_completion_request(
    draft_job_id: uuid.UUID, *, draft_task_id: str = "up-draft-1", **overrides: Any
) -> VideoDraftCompletionRequest:
    """样片转出的 1080p：和出片同一个请求形状，另记样片。"""

    return VideoDraftCompletionRequest(
        **video_request(**{"resolution": "1080p", **overrides}).model_dump(),
        draft_job_id=draft_job_id,
        draft_task_id=draft_task_id,
    )


def edit_request(**overrides: Any) -> VideoEditRequest:
    fields: dict[str, Any] = {
        "model": "vendor-a-seedance-2-5",
        "prompt": "一只猫跳上窗台",
        "user_name": "logan",
        "seconds": -1,
        "reference_video_urls": ["https://cdn.test/iclip/agent/edit-references/clip.mp4"],
        "range_start_ms": 1000,
        "range_end_ms": 4000,
    }
    fields.update(overrides)
    return VideoEditRequest(**fields)


def transition_request(**overrides: Any) -> VideoTransitionRequest:
    fields: dict[str, Any] = {
        "model": "vendor-a-seedance-2-5",
        "prompt": "人物从门口走到窗边",
        "user_name": "logan",
        "seconds": 5,
        "reference_image_urls": [
            "https://cdn.test/iclip/agent/transition-inputs/t/first.jpg",
            "https://cdn.test/iclip/agent/transition-inputs/t/last.jpg",
        ],
        "mode": "first_last_frame",
        "left_job_id": uuid.uuid4(),
        "left_end_ms": 3000,
        "right_job_id": uuid.uuid4(),
        "right_start_ms": 1000,
    }
    fields.update(overrides)
    return VideoTransitionRequest(**fields)


def compose_request(**overrides: Any) -> VideoComposeRequest:
    fields: dict[str, Any] = {
        "segments": [
            {"url": "https://example.com/base.mp4", "start": 0, "end": 1},
            {"url": "https://example.com/edited.mp4", "start": 0},
            {"url": "https://example.com/base.mp4", "start": 4},
        ],
        "user_name": "logan",
    }
    fields.update(overrides)
    fields["segments"] = [
        segment
        if "source_job_id" in segment or "sourceJobId" in segment
        else {"source_job_id": uuid.uuid5(uuid.NAMESPACE_URL, segment["url"]), **segment}
        for segment in fields["segments"]
    ]
    return VideoComposeRequest(**fields)


SHOT_IMAGE_URLS = ["https://example.com/a.png", "https://example.com/b.png"]

SHOT_PROMPT = "根据下面的全局设定要求和镜头描述生成一段写实视频。\n\n人物保持一致。\n\n镜头：\n0–6秒 走向镜头 @Image1，停下 @Image2。\n不要生成字幕，不要生成背景音乐。"

LEGACY_SHOT_PROMPT = "人物保持一致。\n\n[0–6秒｜镜头1] 走向镜头 @Image1，停下 @Image2。\n不要生成字幕，不要生成背景音乐。"


def video_shot(**overrides: Any) -> dict[str, Any]:
    shot: dict[str, Any] = {
        "global_settings": "人物保持一致。",
        "timeline": [
            {
                "timestamps": [0, 6],
                "prompt": "走向镜头 @Image1，停下 @Image2。",
                "image_indexes": [1, 2],
            }
        ],
    }
    shot.update(overrides)
    return shot


def image_request(**overrides: Any) -> ImageGenerationIn:
    fields: dict[str, Any] = {
        "prompt": "一只猫的正面特写",
        "user_name": "logan",
        "aspect_ratio": "1:1",
        "resolution": "1k",
    }
    fields.update(overrides)
    return ImageGenerationIn(**fields)


def make_job(
    request: GenerationRequest | None = None,
    *,
    kind: GenerationKind | None = None,
    operation: GenerationOperation | None = None,
    status: GenerationStatus = STATUS_PENDING,
    provider: str | None = None,
    provider_task_id: str | None = None,
    submitted_at: datetime | None = None,
    created_at: datetime | None = None,
    finished_at: datetime | None = None,
    owner_user_id: uuid.UUID | None = None,
    conversation_id: uuid.UUID | None = None,
    metadata: dict[str, Any] | None = None,
    task_id: uuid.UUID | None = None,
    shot_index: int | None = None,
    root_job_id: uuid.UUID | None = None,
    source_job_id: uuid.UUID | None = None,
    output: GenerationOutput | None = None,
    error_code: str | None = None,
    error_message: str | None = None,
) -> GenerationJob:
    now = datetime.now(UTC)
    payload: GenerationRequest | None
    if kind is None and operation is None:
        payload = request or video_request()
        row_kind, row_operation = payload.kind, payload.operation
    elif request is None and kind is not None and operation is not None:
        payload, row_kind, row_operation = None, kind, operation
    else:
        raise AssertionError("kind 与 operation 只给没有请求的行，且要一起给")
    default_provider = (
        None
        if payload is None
        else FAKE_VIDEO_PROVIDER
        if row_kind == KIND_VIDEO
        else FAKE_SUBTITLE_PROVIDER
        if row_kind == KIND_SUBTITLE
        else FAKE_DUBBING_PROVIDER
        if row_kind in (KIND_DUBBING, KIND_SPEECH)
        else FAKE_MUSIC_PROVIDER
        if row_kind == KIND_AUDIO
        else FAKE_IMAGE_PROVIDER
    )
    return GenerationJob(
        id=uuid.uuid4(),
        owner_user_id=owner_user_id or uuid.uuid4(),
        api_key_id=None,
        conversation_id=conversation_id,
        metadata=metadata,
        task_id=task_id,
        shot_index=shot_index,
        root_job_id=root_job_id,
        source_job_id=source_job_id,
        kind=row_kind,
        operation=row_operation,
        provider=provider or default_provider,
        request=payload,
        status=status,
        provider_task_id=provider_task_id,
        provider_status=None,
        output=output or GenerationOutput(),
        error_code=error_code,
        error_message=error_message,
        created_at=created_at or now,
        submitted_at=submitted_at,
        finished_at=finished_at,
    )


def stored_request(job: GenerationJob) -> GenerationRequest:
    assert job.request is not None, f"{job.kind} / {job.operation} 没有请求"
    return job.request


def external_base(job: GenerationJob) -> str | None:
    return job.request.source_url if isinstance(job.request, ImageGenerationIn) else None


def edit_range(job: GenerationJob) -> tuple[int | None, int | None]:
    if isinstance(job.request, VideoEditRequest):
        return job.request.range_start_ms, job.request.range_end_ms
    return None, None


def make_edit(
    base: GenerationJob, *, range_start_ms: int = 1000, range_end_ms: int = 4000, **fields: Any
) -> GenerationJob:
    fields.setdefault("shot_index", base.shot_index)
    return make_job(
        edit_request(range_start_ms=range_start_ms, range_end_ms=range_end_ms),
        source_job_id=base.id,
        root_job_id=base.root_job_id or base.id,
        **fields,
    )


def make_composite(edit: GenerationJob, **fields: Any) -> GenerationJob:
    assert edit.source_job_id is not None, "只能合成编辑段"
    base = edit.source_job_id
    fields.setdefault("provider", "ffmpeg")
    fields.setdefault("shot_index", edit.shot_index)
    request = compose_request(
        segments=[
            {"source_job_id": base, "url": "https://example.com/base.mp4", "start": 0, "end": 1},
            {"source_job_id": edit.id, "url": "https://example.com/edited.mp4", "start": 0},
            {"source_job_id": base, "url": "https://example.com/base.mp4", "start": 4},
        ]
    )
    return make_job(request, source_job_id=base, root_job_id=edit.root_job_id, **fields)


def make_subtitle(video: GenerationJob, **fields: Any) -> GenerationJob:
    assert video.output.url is not None, "只识别有地址的素材片"
    fields.setdefault("owner_user_id", video.owner_user_id)
    fields.setdefault("conversation_id", video.conversation_id)
    fields.setdefault("task_id", video.task_id)
    return make_job(
        SubtitleRequest(model="qwen-audio-3.1-asr-flash", video_url=video.output.url),
        source_job_id=video.id,
        **fields,
    )


def make_dubbing(
    video: GenerationJob,
    lines: Sequence[DubbingLine],
    *,
    duration_ms: int,
    reference: DubbingReference | None = None,
    **fields: Any,
) -> GenerationJob:
    assert video.output.url is not None, "只给有地址的素材片配音"
    fields.setdefault("owner_user_id", video.owner_user_id)
    fields.setdefault("conversation_id", video.conversation_id)
    return make_job(
        DubbingRequest(
            video_url=video.output.url,
            video_duration_ms=duration_ms,
            locale="en",
            lines=list(lines),
            reference=reference or DubbingOriginalReference(kind="original"),
        ),
        source_job_id=video.id,
        **fields,
    )


def whole_film_request(*sources: uuid.UUID) -> WholeFilmRequest:
    return WholeFilmRequest(
        videos=[
            WholeFilmVideoSource(job_id=source, url=f"https://cdn.test/videos/{source}.mp4")
            for source in sources
        ],
        audios=[],
    )


def make_enhancement(
    source: GenerationJob, resolution: VideoEnhanceResolution = "1080p", **fields: Any
) -> GenerationJob:
    assert source.output.url is not None, "只给有地址的来源做视频超分"
    fields.setdefault("shot_index", source.shot_index)
    return make_job(
        VideoEnhanceRequest(
            model="video-enhance",
            resolution=resolution,
            fps=30,
            video_url=source.output.url,
            user_name="logan",
        ),
        source_job_id=source.id,
        **fields,
    )


MUSIC_PROMPT = "纯音乐，轻快的城市流行节拍，适合鞋款种草短视频的背景音乐"


def make_music(**fields: Any) -> GenerationJob:
    fields.setdefault("conversation_id", uuid.uuid4())
    return make_job(MusicRequest(model="qwen-audio-3.1-tts-next", prompt=MUSIC_PROMPT), **fields)


def make_cut(grid: GenerationJob, **fields: Any) -> GenerationJob:
    fields.setdefault("status", STATUS_COMPLETED)
    fields.setdefault("finished_at", datetime.now(UTC))
    fields.setdefault(
        "output",
        GenerationOutput(url=f"https://cdn.test/shot-frames/{grid.id}/out/{uuid.uuid4()}.jpg"),
    )
    fields.setdefault("conversation_id", grid.conversation_id)
    fields.setdefault("owner_user_id", grid.owner_user_id)
    return make_job(kind=KIND_IMAGE, operation=OPERATION_CUT, source_job_id=grid.id, **fields)


class ScriptedProvider:
    def __init__(
        self,
        *,
        name: str = "fake",
        submission: ProviderSubmission | Exception | None = None,
        progress: ProviderProgress | Exception | None = None,
    ) -> None:
        self.provider_name = name
        self._submission = submission
        self._progress = progress
        self.submit_calls: list[uuid.UUID] = []
        self.poll_calls: list[uuid.UUID] = []

    @property
    def name(self) -> str:
        return self.provider_name

    async def submit(self, job: GenerationJob) -> ProviderSubmission:
        self.submit_calls.append(job.id)
        if isinstance(self._submission, Exception):
            raise self._submission
        if self._submission is None:
            raise ProviderError("剧本没写提交", code="NO_SCRIPT", retryable=False)
        return self._submission

    async def poll(self, job: GenerationJob) -> ProviderProgress:
        self.poll_calls.append(job.id)
        if isinstance(self._progress, Exception):
            raise self._progress
        if self._progress is None:
            raise ProviderError("剧本没写轮询", code="NO_SCRIPT", retryable=False)
        return self._progress


QUEUE_SETTINGS = GenerationQueueSettings(
    poll_interval_seconds=5, error_retry_seconds=30, job_timeout_seconds=3600
)


def build_queue(
    repo: GenerationRepository,
    *,
    video: ScriptedProvider | None = None,
    image: ScriptedProvider | None = None,
    lanes: tuple[ProviderLane, ...] | None = None,
    connector: InMemoryConnector | None = None,
) -> tuple[GenerationQueue, InMemoryConnector]:
    if lanes is None:
        video_double = video or ScriptedProvider()
        video_double.provider_name = FAKE_VIDEO_PROVIDER
        image_double = image or ScriptedProvider()
        image_double.provider_name = FAKE_IMAGE_PROVIDER
        lanes = (ProviderLane(video_double, 1), ProviderLane(image_double, 1))
    connector = InMemoryConnector() if connector is None else connector
    queue = GenerationQueue(
        repo,
        lanes=lanes,
        connector=connector,
        settings=QUEUE_SETTINGS,
    )
    return queue, connector


MEDIA_ENVS = {**OBJECT_STORE_KEYS, "VIDEO_API_KEY": "vk"}
"""``config_with_media`` 要的密钥：对象存储的两把与视频网关 key。"""


def config_with_media(video_models: Sequence[str] = ("seedance",)) -> RuntimeConfig:
    """开着对象存储与媒体生成的配置：``video_models`` 是接入的出片模型；各组能用哪些要另用
    ``assign_video_models`` 存进库。"""

    return make_runtime_config(object_store=TEST_OBJECT_STORE).model_copy(
        update={
            "media_generation": MediaGenerationSection(
                video=VideoGenerationSection(
                    submit_url="https://video.test/submit",
                    status_base_url="https://video.test/status",
                    allowed_models=tuple(video_models),
                ),
                image=ImageGenerationSection(
                    api_base="https://image.test/gateway",
                    env="test",
                    text_to_image_task="text-to-image",
                    image_edit_task="image-edit",
                    default="nano_banana_pro",
                    models={
                        "nano_banana_pro": ImageModelSection(route="nano-banana-pro", concurrency=4)
                    },
                ),
            ),
        }
    )


async def _keep_completion(_conversation_id: uuid.UUID, _owner: uuid.UUID) -> None:
    return None


class IgnoredTakeaways:
    """不看下载记录的装配用：程序读了视频也什么都不记。"""

    async def program_took(self, principal: Principal, job_ids: Sequence[uuid.UUID]) -> None:
        return None

    async def program_listed(self, principal: Principal, job_ids: Sequence[uuid.UUID]) -> None:
        return None


def film_image_service(
    engine: AsyncEngine,
    lineage: FixedLineage | None = None,
    *,
    image_models: Sequence[str] = ("nano_banana_pro", "gpt-image-2.5"),
) -> GenerationService:
    from iclip.domains.generation.infra_sql import (
        SqlGenerationRepository,
        SqlVideoModelChoiceStore,
    )
    from iclip.domains.identity.infra_sql import SqlUserRepository

    store = MemoryObjectStore()
    return build_generation_module(
        SqlGenerationRepository(engine),
        act_as=ActAs(SqlUserRepository(async_sessionmaker(engine, expire_on_commit=False))),
        clear_completion=_keep_completion,
        takeaways=IgnoredTakeaways(),
        lineage=lineage or FixedLineage(),
        references=FakeReferenceAssets(),
        video=VideoProviderSettings(
            submit_url="https://video.test/generate",
            status_base_url="https://video.test/tasks",
            api_key="vk-test",
        ),
        video_models=("vendor-a-seedance-2-5",),
        video_model_choices=SqlVideoModelChoiceStore(engine),
        image_models=[
            ImageModelConfig(name=name, api_base=f"https://image.test/{name}", concurrency=1)
            for name in image_models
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
    ).service


class FixedLineage:
    def __init__(
        self,
        ancestry: Mapping[uuid.UUID, Inheritance] | None = None,
        *,
        readable: bool = True,
    ) -> None:
        self._ancestry = dict(ancestry or {})
        self._readable = readable

    async def ancestry(self, conversation_id: uuid.UUID) -> Inheritance:
        return self._ancestry.get(conversation_id, ())

    async def readable(self, principal: Principal, conversation_id: uuid.UUID) -> bool:
        return self._readable


class FakeReferenceAssets:
    """参考资产与上传的替身：只认给定的资料库 id、音色与（属主, 上传 id）的音频上传。"""

    def __init__(
        self,
        *,
        listed: Collection[uuid.UUID] = (),
        voices: Mapping[uuid.UUID, VoiceSample] | None = None,
        audio_uploads: Mapping[tuple[uuid.UUID, uuid.UUID], str] | None = None,
    ) -> None:
        self._listed = frozenset(listed)
        self._voices = dict(voices or {})
        self._audio_uploads = dict(audio_uploads or {})

    async def unlisted(self, reference_ids: Sequence[uuid.UUID]) -> tuple[uuid.UUID, ...]:
        return tuple(one for one in reference_ids if one not in self._listed)

    async def voice(self, reference_id: uuid.UUID) -> VoiceSample | None:
        return self._voices.get(reference_id)

    async def own_audio_upload(self, principal: Principal, upload_id: uuid.UUID) -> str | None:
        return self._audio_uploads.get((principal.user_id, upload_id))


class FakeMediaProbe:
    def __init__(self, durations: Mapping[str, int] | None = None) -> None:
        self._durations = dict(durations or {})
        self.probed: list[str] = []

    async def duration_ms(self, url: str) -> int:
        self.probed.append(url)
        if url not in self._durations:
            raise MediaError(f"取不到素材: {url}")
        return self._durations[url]


class MemoryObjectStore:
    def __init__(self, *, base: str = "https://cdn.example.test") -> None:
        self.base = base
        self.objects: dict[str, tuple[bytes, str]] = {}
        self.metadata: dict[str, dict[str, str]] = {}

    async def put_public_object(
        self,
        *,
        object_key: str,
        content: bytes,
        content_type: str,
        metadata: Mapping[str, str] | None = None,
    ) -> str:
        self.objects[object_key] = (content, content_type)
        self.metadata[object_key] = dict(metadata or {})
        return self.public_url(object_key)

    def sign_put(self, *, object_key: str, headers: Mapping[str, str]) -> str:
        return f"{self.base}/{object_key}?signed-for={headers['Content-Type']}"

    async def find_object(self, *, prefix: str) -> StoredObject | None:
        found = [key for key in self.objects if key.startswith(prefix)]
        if not found:
            return None
        content, content_type = self.objects[found[0]]
        return StoredObject(
            object_key=found[0],
            content_type=content_type,
            size_bytes=len(content),
            etag=hashlib.md5(content).hexdigest().upper(),
            object_type="Normal",
            metadata={
                name: value
                for name, value in self.metadata.get(found[0], {}).items()
                if name.startswith("x-oss-meta-")
            },
        )

    async def delete_object(self, object_key: str) -> None:
        self.objects.pop(object_key, None)

    def public_url(self, object_key: str) -> str:
        return f"{self.base}/{object_key}"


def public_url(object_key: str) -> str:
    """默认 ``MemoryObjectStore`` 桶里这个对象的公网地址。"""

    return MemoryObjectStore().public_url(object_key)


def edit_reference_url(job_id: uuid.UUID) -> str:
    """默认 ``MemoryObjectStore`` 桶里这条编辑段参考片段的公网地址。"""

    return public_url(MEDIA_PATHS.edit_reference(job_id=job_id))


__all__ = [
    "MEDIA_ENVS",
    "MUSIC_PROMPT",
    "QUEUE_SETTINGS",
    "FakeMediaProbe",
    "FakeReferenceAssets",
    "FixedLineage",
    "IgnoredTakeaways",
    "MemoryObjectStore",
    "ScriptedProvider",
    "build_queue",
    "compose_request",
    "config_with_media",
    "edit_reference_url",
    "edit_request",
    "film_image_service",
    "image_request",
    "make_composite",
    "make_cut",
    "make_dubbing",
    "make_edit",
    "make_enhancement",
    "make_job",
    "make_music",
    "make_subtitle",
    "public_url",
    "stored_request",
    "transition_request",
    "trial_request",
    "video_request",
    "whole_film_request",
]
