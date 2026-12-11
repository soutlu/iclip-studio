from __future__ import annotations

import re
import uuid
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Final

import structlog
from iclip_video.shot_prompt import format_seconds

from iclip.common.errors import Conflict, NotFound, ValidationFailed
from iclip.domains.generation.clip_models import UpstreamMode, clip_model
from iclip.domains.generation.model_groups import ModelGroups
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_PENDING,
    STATUS_SUBMITTED,
    STATUS_SUBMITTING,
    GenerationJob,
    GenerationOutput,
    InFlightPhase,
    Inheritance,
    finished_draft_request,
    is_base_master,
    is_finished_edit,
)
from iclip.domains.generation.ports import (
    ConversationLineage,
    ReferenceAssets,
    RemoteMediaProbe,
)
from iclip.domains.generation.provider import ImageModelSpec
from iclip.domains.generation.queue import GenerationQueue
from iclip.domains.generation.render import CANCELLED, CANCELLED_MESSAGE, RenderClient
from iclip.domains.generation.render import PROVIDER_NAME as RENDER_PROVIDER_NAME
from iclip.domains.generation.repository import GenerationRepository, conversation_record
from iclip.domains.generation.schemas import (
    DRAFT_JOB_FIELD,
    DRAFT_TASK_FIELD,
    KIND_IMAGE,
    KIND_VIDEO,
    KIND_WHOLE_FILM,
    OPERATION_COMPOSE,
    OPERATION_CUT,
    OPERATION_GENERATE,
    OPERATION_RENDER,
    OPERATION_TRIAL,
    READ_BACK_CONTEXT,
    ComposeSegment,
    DubbingIn,
    DubbingLine,
    DubbingOriginalReference,
    DubbingReference,
    DubbingRequest,
    DubbingSpeechSpan,
    DubbingUploadReference,
    DubbingVoiceReference,
    DubbingVoiceReferenceIn,
    GenerationKind,
    GenerationOperation,
    GenerationStatus,
    ImageGenerationIn,
    MusicIn,
    MusicRequest,
    SpeechIn,
    SpeechRequest,
    SubtitleIn,
    SubtitleRequest,
    VideoComposeIn,
    VideoComposeRequest,
    VideoDraftCompletionIn,
    VideoDraftCompletionRequest,
    VideoEditIn,
    VideoEditRequest,
    VideoEnhanceIn,
    VideoEnhanceRequest,
    VideoEnhanceResolution,
    VideoGenerationIn,
    VideoModelsOut,
    VideoTransitionIn,
    VideoTransitionRequest,
    WholeFilmRequest,
)
from iclip.domains.generation.segment_end import check_segment_end, exceeds_source
from iclip.domains.generation.stored_requests import GenerationRequest
from iclip.domains.generation.video_model_groups import GroupVideoModels, VideoModelGroups
from iclip.domains.identity.public import Principal, visible_owner_incl_act_as
from iclip.platform.media.errors import MediaError
from iclip.platform.object_store.layout import MEDIA_PATHS
from iclip.platform.paging import check_limit

_logger = structlog.stdlib.get_logger(__name__)

ClearCompletion = Callable[[uuid.UUID, uuid.UUID], Awaitable[None]]

_MAX_FIRST_FRAMES = 2
_CONCRETE_RATIO = re.compile(r"\d+(\.\d+)?:\d+(\.\d+)?")

DRAFT_COMPLETION_RESOLUTION: Final = "1080p"


@dataclass(frozen=True, slots=True)
class ProviderTarget:
    provider: str
    model: str


@dataclass(frozen=True, slots=True)
class VideoEnhanceSpec:
    """视频超分规格；``models`` 为接入的全部视频超分模型，各组用哪个由分配决定。"""

    models: tuple[str, ...]
    resolutions: tuple[VideoEnhanceResolution, ...]
    fps: int | None


@dataclass(frozen=True, slots=True)
class EnhanceTier:
    resolution: VideoEnhanceResolution
    job: GenerationJob | None


@dataclass(frozen=True, slots=True)
class VideoEnhancements:
    tiers: tuple[EnhanceTier, ...]
    fps: int | None


class GenerationService:
    def __init__(
        self,
        repo: GenerationRepository,
        queue: GenerationQueue,
        *,
        video_provider_name: str,
        compose_provider_name: str,
        video_models: VideoModelGroups,
        image_models: Mapping[str, ImageModelSpec],
        image_default_model: str,
        clear_completion: ClearCompletion,
        lineage: ConversationLineage,
        media_probe: RemoteMediaProbe,
        public_url: Callable[[str], str],
        references: ReferenceAssets,
        subtitles: ProviderTarget | None = None,
        dubbing_provider: str | None = None,
        music: ProviderTarget | None = None,
        render: RenderClient | None = None,
        enhance: VideoEnhanceSpec | None = None,
        drafts: bool = False,
        model_groups: ModelGroups,
    ) -> None:
        self._repo = repo
        self._model_groups = model_groups
        self._enhance = enhance
        self._drafts = drafts
        self._render = render
        self._queue = queue
        self._video_provider_name = video_provider_name
        self._compose_provider_name = compose_provider_name
        self._video_models = video_models
        self._image_models = image_models
        self._image_default_model = image_default_model
        self._clear_completion = clear_completion
        self._lineage = lineage
        self._media_probe = media_probe
        self._public_url = public_url
        self._references = references
        self._subtitles = subtitles
        self._dubbing_provider = dubbing_provider
        self._music = music

    async def _inheritance(
        self, principal: Principal, conversation_id: uuid.UUID | None
    ) -> Inheritance:
        if conversation_id is None or not await self._lineage.readable(principal, conversation_id):
            return ()
        return await self._lineage.ancestry(conversation_id)

    async def submit_video(self, principal: Principal, request: VideoGenerationIn) -> GenerationJob:
        """受理一次出片；传进来的是 ``VideoTrialRequest`` 时记成试生成，别的都一样。"""

        model_group = await self._video_model_group(principal, request.model)
        _require_user_name(request.user_name)
        if request.reference_ids:
            unlisted = await self._references.unlisted(request.reference_ids)
            if unlisted:
                raise ValidationFailed(
                    f"reference_ids 中以下参考不存在于资料库或已移除：{'、'.join(map(str, unlisted))}"
                )
        return await self._accept(
            principal,
            request,
            provider=self._video_provider_name,
            conversation_id=request.conversation_id,
            task_id=request.task_id,
            metadata=request.metadata,
            shot_index=request.shot_index,
            model_group=model_group,
            upstream_model=request.model,
        )

    async def submit_video_edit(self, principal: Principal, request: VideoEditIn) -> GenerationJob:
        model_group = await self._video_model_group(principal, request.model)
        clip_spec = clip_model(request.model)
        if clip_spec is None:
            raise ValidationFailed(f"{request.model} 尚未接入片段生成")
        spec = clip_spec.spec
        edit_limits = None
        upstream = UpstreamMode()
        _require_user_name(request.user_name)
        if len(request.reference_image_urls) > spec.max_reference_images:
            raise ValidationFailed(
                f"{request.model} 最多支持 {spec.max_reference_images} 张参考图片"
            )
        if request.mode == "edit":
            edit_limits = spec.edit
            if edit_limits is None:
                raise ValidationFailed(f"{request.model} 不支持片段编辑")
            if request.seconds is not None:
                raise ValidationFailed("编辑模式的生成时长跟随所选区间，请去掉 seconds")
            upstream = clip_spec.edit_mode
            seconds = -1
        else:
            if not request.reference_image_urls:
                raise ValidationFailed("图生视频至少需要引用一张图片")
            if request.seconds is None:
                raise ValidationFailed("图生模式须用 seconds 指定生成时长")
            if not spec.image.min_seconds <= request.seconds <= spec.image.max_seconds:
                raise ValidationFailed(
                    f"{request.model} 图生时长必须为 "
                    f"{spec.image.min_seconds}–{spec.image.max_seconds} 秒的整数"
                )
            seconds = request.seconds
        options = upstream.options(request.provider_options)
        base = await self._check_source(principal, request.source_job_id, request.conversation_id)
        _require_base(base)
        aspect_ratio = None
        if edit_limits is None and len(request.reference_image_urls) > _MAX_FIRST_FRAMES:
            aspect_ratio = await self._original_aspect_ratio(
                principal, base, request.conversation_id
            )
        base_ms = await self._duration_of(base, what="基底")
        _check_edit_range(request.range_start_ms, request.range_end_ms, base_ms)
        job_id = uuid.uuid4()
        reference_video_urls: list[str] = []
        if edit_limits is not None:
            clip_ms = min(request.range_end_ms, base_ms) - request.range_start_ms
            if not edit_limits.min_seconds * 1000 <= clip_ms <= edit_limits.max_seconds * 1000:
                raise ValidationFailed(
                    f"{request.model} 编辑区间须为 "
                    f"{edit_limits.min_seconds}–{edit_limits.max_seconds} 秒，"
                    f"当前所选为 {format_seconds(clip_ms / 1000)} 秒，请调整区间"
                )
            reference_video_urls = [self._public_url(MEDIA_PATHS.edit_reference(job_id=job_id))]
        edit = VideoEditRequest(
            model=request.model,
            prompt=upstream.prompt(request.prompt),
            user_name=request.user_name,
            reference_image_urls=request.reference_image_urls,
            reference_video_urls=reference_video_urls,
            # 不带分辨率时由上游自己定档，和原片不是一档的话合成时就得缩放。
            resolution=await self._original_resolution(base),
            aspect_ratio=aspect_ratio,
            seconds=seconds,
            provider_options=options,
            range_start_ms=request.range_start_ms,
            range_end_ms=request.range_end_ms,
        )
        return await self._accept(
            principal,
            edit,
            provider=self._video_provider_name,
            conversation_id=request.conversation_id,
            task_id=request.task_id,
            metadata=request.metadata,
            shot_index=base.shot_index,
            root_job_id=base.root_job_id or base.id,
            source_job_id=base.id,
            model_group=model_group,
            upstream_model=request.model,
            job_id=job_id,
        )

    async def submit_video_transition(
        self, principal: Principal, request: VideoTransitionIn
    ) -> GenerationJob:
        model_group = await self._video_model_group(principal, request.model)
        clip_spec = clip_model(request.model)
        if clip_spec is None:
            raise ValidationFailed(f"{request.model} 尚未接入片段生成")
        spec = clip_spec.spec
        _require_user_name(request.user_name)
        edit_limits = None
        if request.mode == "video_edit":
            edit_limits = spec.edit
            if edit_limits is None:
                raise ValidationFailed(f"{request.model} 不支持片段编辑")
            if request.seconds is not None:
                raise ValidationFailed("视频编辑模式的生成时长跟随参考片段，请去掉 seconds")
            if clip_spec.edit_aspect_follows_reference and request.aspect_ratio not in (
                None,
                "adaptive",
            ):
                raise ValidationFailed(
                    f"{request.model} 视频编辑模式的画幅跟随参考片段，请去掉 aspect_ratio"
                )
            upstream = clip_spec.edit_mode
            seconds = -1
        else:
            if spec.max_reference_images < _MAX_FIRST_FRAMES:
                raise ValidationFailed(
                    f"{request.model} 最多支持 {spec.max_reference_images} 张参考图片，"
                    f"首尾帧需要 {_MAX_FIRST_FRAMES} 张"
                )
            if request.seconds is None:
                raise ValidationFailed("首尾帧模式须用 seconds 指定生成时长")
            if not spec.image.min_seconds <= request.seconds <= spec.image.max_seconds:
                raise ValidationFailed(
                    f"{request.model} 图生时长必须为 "
                    f"{spec.image.min_seconds}–{spec.image.max_seconds} 秒的整数"
                )
            upstream = UpstreamMode()
            seconds = request.seconds
        options = upstream.options(request.provider_options)
        if request.left_job_id == request.right_job_id:
            raise ValidationFailed(
                "left_job_id 与 right_job_id 须是两条不同的素材片；同一条视频换中间一段请用 video-edits"
            )
        left = await self._transition_side(
            principal, request.left_job_id, request.conversation_id, field="left_job_id"
        )
        right = await self._transition_side(
            principal, request.right_job_id, request.conversation_id, field="right_job_id"
        )
        left_ms = await self._duration_of(left, what="左侧素材片")
        right_ms = await self._duration_of(right, what="右侧素材片")
        for field, at_ms, video_ms, side in (
            ("left_end_ms", request.left_end_ms, left_ms, "左侧"),
            ("right_start_ms", request.right_start_ms, right_ms, "右侧"),
        ):
            if exceeds_source(at_ms, video_ms):
                raise ValidationFailed(
                    f"{field} {format_seconds(at_ms / 1000)} 秒超出了{side}素材片的时长 "
                    f"{format_seconds(video_ms / 1000)} 秒"
                )
        job_id = uuid.uuid4()
        reference_image_urls: list[str] = []
        reference_video_urls: list[str] = []
        if edit_limits is None:
            reference_image_urls = [
                self._public_url(MEDIA_PATHS.transition_first_frame(job_id=job_id)),
                self._public_url(MEDIA_PATHS.transition_last_frame(job_id=job_id)),
            ]
        else:
            clip_ms = (left_ms - min(request.left_end_ms, left_ms)) + min(
                request.right_start_ms, right_ms
            )
            if not edit_limits.min_seconds * 1000 <= clip_ms <= edit_limits.max_seconds * 1000:
                raise ValidationFailed(
                    f"{request.model} 视频编辑模式的参考片段须为 "
                    f"{edit_limits.min_seconds}–{edit_limits.max_seconds} 秒，"
                    f"当前左侧剩余与右侧开头合计 {format_seconds(clip_ms / 1000)} 秒，"
                    "请调整 left_end_ms 或 right_start_ms"
                )
            reference_video_urls = [self._public_url(MEDIA_PATHS.transition_clip(job_id=job_id))]
        transition = VideoTransitionRequest(
            model=request.model,
            prompt=upstream.prompt(request.prompt),
            user_name=request.user_name,
            reference_image_urls=reference_image_urls,
            reference_video_urls=reference_video_urls,
            resolution=request.resolution or await self._original_resolution(left),
            aspect_ratio=request.aspect_ratio,
            generate_audio=request.generate_audio,
            seconds=seconds,
            provider_options=options,
            mode=request.mode,
            left_job_id=left.id,
            left_end_ms=request.left_end_ms,
            right_job_id=right.id,
            right_start_ms=request.right_start_ms,
        )
        return await self._accept(
            principal,
            transition,
            provider=self._video_provider_name,
            conversation_id=request.conversation_id,
            task_id=request.task_id,
            metadata=request.metadata,
            shot_index=left.shot_index,
            root_job_id=left.root_job_id or left.id,
            source_job_id=left.id,
            model_group=model_group,
            upstream_model=request.model,
            job_id=job_id,
        )

    async def _transition_side(
        self,
        principal: Principal,
        job_id: uuid.UUID,
        conversation_id: uuid.UUID | None,
        *,
        field: str,
    ) -> GenerationJob:
        side = await self._check_source(principal, job_id, conversation_id)
        if not is_base_master(side):
            raise ValidationFailed(f"{field} 须是一条已完成的素材片（出片或合成）")
        return side

    async def _duration_of(self, video: GenerationJob, *, what: str) -> int:
        if video.output.duration_ms is not None:
            return video.output.duration_ms
        return await self._probe_duration(video.output.url, what=what, job_id=video.id)

    async def submit_video_compose(
        self, principal: Principal, request: VideoComposeIn
    ) -> GenerationJob:
        _require_user_name(request.user_name)
        base = await self._check_source(principal, request.base_job_id, request.conversation_id)
        _require_base(base)
        sources = {base.id: base}
        for source_id in dict.fromkeys(segment.source_job_id for segment in request.segments):
            if source_id in sources:
                continue
            source = await self._check_source(principal, source_id, request.conversation_id)
            if not (is_base_master(source) or is_finished_edit(source)):
                raise ValidationFailed("每段须出自本对话的素材片或已完成的编辑段")
            sources[source_id] = source
        segments: list[ComposeSegment] = []
        for position, segment in enumerate(request.segments, start=1):
            source = sources[segment.source_job_id]
            if source.output.url is None:
                raise RuntimeError(f"生成记录 {source.id} 核对过却没有产物地址")
            if segment.end is not None:
                check_segment_end(position, round(segment.end * 1000), source.output.duration_ms)
            segments.append(
                ComposeSegment(
                    source_job_id=source.id,
                    url=source.output.url,
                    start=segment.start,
                    end=segment.end,
                )
            )
        return await self._accept(
            principal,
            VideoComposeRequest(segments=segments, user_name=request.user_name),
            provider=self._compose_provider_name,
            conversation_id=request.conversation_id,
            task_id=request.task_id,
            metadata=request.metadata,
            shot_index=base.shot_index,
            root_job_id=base.root_job_id or base.id,
            source_job_id=base.id,
        )

    async def submit_draft_completion(
        self, principal: Principal, request: VideoDraftCompletionIn
    ) -> GenerationJob:
        if not self._drafts:
            raise ValidationFailed("样片转 1080p 尚未开通，无法转换")
        draft = await self._check_source(principal, request.draft_job_id, request.conversation_id)
        sample = finished_draft_request(draft)
        if sample is None:
            raise ValidationFailed("仅已完成的样片支持转 1080p，请等待样片生成完成后重试")
        for existing in await self._repo.draft_completions_of(
            draft.id, conversation_id=request.conversation_id
        ):
            if existing.status != STATUS_FAILED:
                return existing
        completion = VideoDraftCompletionRequest.model_validate(
            {
                **sample.model_dump(),
                "resolution": DRAFT_COMPLETION_RESOLUTION,
                "provider_options": None,
                DRAFT_JOB_FIELD: draft.id,
                DRAFT_TASK_FIELD: draft.provider_task_id,
            },
            context={READ_BACK_CONTEXT: True},
        )
        return await self._accept(
            principal,
            completion,
            provider=self._video_provider_name,
            conversation_id=request.conversation_id,
            task_id=draft.task_id,
            metadata=draft.metadata,
            shot_index=draft.shot_index,
            model_group=draft.model_group,
            upstream_model=draft.upstream_model,
        )

    async def _check_source(
        self, principal: Principal, source_id: uuid.UUID, conversation_id: uuid.UUID | None
    ) -> GenerationJob:
        source = await conversation_record(
            self._repo,
            principal,
            source_id,
            conversation_id=conversation_id,
            inheritance=await self._inheritance(principal, conversation_id),
        )
        if source is None:
            raise ValidationFailed("来源记录不属于当前对话或其继承的对话")
        return source

    async def _original_aspect_ratio(
        self, principal: Principal, base: GenerationJob, conversation_id: uuid.UUID | None
    ) -> str:
        original = (
            base
            if base.root_job_id is None
            else await self._check_source(principal, base.root_job_id, conversation_id)
        )
        request = original.request
        ratio = request.aspect_ratio if isinstance(request, VideoGenerationIn) else None
        if ratio is None or _CONCRETE_RATIO.fullmatch(ratio) is None:
            raise ValidationFailed(
                f"原片未记录画幅，无法使用 {_MAX_FIRST_FRAMES + 1} 张及以上图片生成；"
                f"请改用 {_MAX_FIRST_FRAMES} 张以内的图片"
            )
        return ratio

    async def _probe_duration(self, url: str | None, *, what: str, job_id: uuid.UUID) -> int:
        if url is None:
            raise RuntimeError(f"生成记录 {job_id} 核对过却没有产物地址")
        try:
            return await self._media_probe.duration_ms(url)
        except MediaError as exc:
            _logger.warning("受理时探不出时长", what=what, job_id=job_id, error=str(exc))
            raise ValidationFailed(f"无法读取{what}时长，请稍后重试") from exc

    async def _video_model_group(self, principal: Principal, model: str) -> str | None:
        """按属主所在组生效的分配核对出片模型，返回记进记录的组名（默认组为 ``None``）。"""

        group = await self._model_groups.group_of(principal.user_id)
        assigned = await self._video_models.of(group)
        if not assigned.ready:
            raise ValidationFailed("所在组还没有分配视频模型，请联系管理员")
        if model not in assigned.models:
            raise ValidationFailed(
                f"当前账号不能使用视频模型 {model}，可用模型：{'、'.join(assigned.models)}"
            )
        return group

    async def submit_image(self, principal: Principal, request: ImageGenerationIn) -> GenerationJob:
        _require_user_name(request.user_name)
        settled, model = self._settle_image_model(request)
        base_id, external = await self._resolve_base(
            principal, request.source_url, request.conversation_id
        )
        return await self._accept(
            principal,
            settled.model_copy(update={"source_url": external}),
            provider=model,
            conversation_id=request.conversation_id,
            task_id=request.task_id,
            metadata=request.metadata,
            shot_index=None,
            source_job_id=base_id,
        )

    async def _resolve_base(
        self, principal: Principal, url: str | None, conversation_id: uuid.UUID | None
    ) -> tuple[uuid.UUID | None, str | None]:
        """底图是这段对话（或继承来）的一张生成图时记来源；别的地址（上传的图、外链）原样记下。"""

        if url is None:
            return None, None
        found = await self._repo.find_by_output(
            url,
            kind=KIND_IMAGE,
            owner=visible_owner_incl_act_as(principal),
            conversation_id=conversation_id,
            inherited=await self._inheritance(principal, conversation_id),
        )
        return (None, url) if found is None else (found.id, None)

    async def _accept(
        self,
        principal: Principal,
        request: GenerationRequest,
        *,
        provider: str,
        conversation_id: uuid.UUID | None,
        task_id: uuid.UUID | None,
        metadata: dict[str, Any] | None,
        shot_index: int | None,
        root_job_id: uuid.UUID | None = None,
        source_job_id: uuid.UUID | None = None,
        model_group: str | None = None,
        upstream_model: str | None = None,
        job_id: uuid.UUID | None = None,
    ) -> GenerationJob:
        created = await self._queue_new(
            _pending_job(
                request,
                job_id=job_id,
                owner_user_id=principal.user_id,
                api_key_id=principal.api_key_id,
                provider=provider,
                conversation_id=conversation_id,
                task_id=task_id,
                metadata=metadata,
                shot_index=shot_index,
                root_job_id=root_job_id,
                source_job_id=source_job_id,
                model_group=model_group,
                upstream_model=upstream_model,
            )
        )
        await self._note_conversation_active(created)
        return created

    async def _queue_new(self, job: GenerationJob) -> GenerationJob:
        created = await self._repo.create(job)
        try:
            await self._queue.enqueue_submit(created)
        except Exception as exc:
            await self._repo.mark_failed(
                created.id,
                error_code="QUEUE_DEFER_FAILED",
                error_message=f"受理了但没能排进队列，请重新发起：{exc}",
            )
            raise
        return created

    async def _readable_master(
        self,
        principal: Principal,
        source_job_id: uuid.UUID,
        conversation_id: uuid.UUID | None,
        *,
        refusal: str,
    ) -> tuple[GenerationJob, str]:
        video = await conversation_record(
            self._repo,
            principal,
            source_job_id,
            conversation_id=conversation_id,
            inheritance=await self._inheritance(principal, conversation_id),
        )
        if video is None:
            raise NotFound(f"未找到该生成记录：{source_job_id}")
        if not is_base_master(video) or video.output.url is None:
            raise ValidationFailed(refusal)
        return video, video.output.url

    async def submit_subtitle(self, principal: Principal, request: SubtitleIn) -> GenerationJob:
        subtitles = self._require_subtitles()
        video, video_url = await self._readable_master(
            principal,
            request.source_job_id,
            request.conversation_id,
            refusal="仅支持识别素材片（已完成的出片或合成视频）",
        )
        return await self._queue_new(
            _pending_job(
                SubtitleRequest(model=subtitles.model, video_url=video_url),
                owner_user_id=principal.user_id,
                api_key_id=principal.api_key_id,
                provider=subtitles.provider,
                conversation_id=request.conversation_id,
                task_id=request.task_id,
                metadata=request.metadata,
                shot_index=None,
                source_job_id=video.id,
                model_group=await self._model_groups.group_of(principal.user_id),
            )
        )

    def _require_subtitles(self) -> ProviderTarget:
        if self._subtitles is None:
            raise ValidationFailed("字幕识别尚未开通，暂时无法识别")
        return self._subtitles

    async def submit_dubbing(self, principal: Principal, request: DubbingIn) -> GenerationJob:
        dubbing_provider = self._require_dubbing()
        reference = await self._dubbing_reference(principal, request)
        video, video_url = await self._readable_master(
            principal,
            request.source_job_id,
            request.conversation_id,
            refusal="仅支持为素材片（已完成的出片或合成视频）配音",
        )
        duration_ms = video.output.duration_ms
        if duration_ms is None:
            duration_ms = await self._probe_duration(video_url, what="素材片", job_id=video.id)
        _check_within_take(request.lines, duration_ms, what="句")
        if isinstance(request.reference, DubbingOriginalReference) and request.reference.spans:
            _check_within_take(request.reference.spans, duration_ms, what="段说话时段")
        return await self._queue_new(
            _pending_job(
                DubbingRequest(
                    video_url=video_url,
                    video_duration_ms=duration_ms,
                    locale=request.locale,
                    lines=request.lines,
                    reference=reference,
                ),
                owner_user_id=principal.user_id,
                api_key_id=principal.api_key_id,
                provider=dubbing_provider,
                conversation_id=request.conversation_id,
                task_id=request.task_id,
                metadata=request.metadata,
                shot_index=None,
                source_job_id=video.id,
                model_group=await self._model_groups.group_of(principal.user_id),
            )
        )

    async def submit_speech(self, principal: Principal, request: SpeechIn) -> GenerationJob:
        """按文字合成一段语音，和配音同一个通道。给了对话时要读得到它。"""

        dubbing_provider = self._require_dubbing()
        reference = await self._voice_reference(request.reference)
        if request.conversation_id is not None and not await self._lineage.readable(
            principal, request.conversation_id
        ):
            raise NotFound(f"对话不存在：{request.conversation_id}")
        return await self._queue_new(
            _pending_job(
                SpeechRequest(
                    text=request.text,
                    locale=request.locale,
                    reference=reference,
                    max_duration_ms=request.max_duration_ms,
                ),
                owner_user_id=principal.user_id,
                api_key_id=principal.api_key_id,
                provider=dubbing_provider,
                conversation_id=request.conversation_id,
                task_id=request.task_id,
                metadata=request.metadata,
                shot_index=None,
                model_group=await self._model_groups.group_of(principal.user_id),
            )
        )

    def _require_dubbing(self) -> str:
        if self._dubbing_provider is None:
            raise ValidationFailed("配音功能尚未开通，暂时无法配音")
        return self._dubbing_provider

    async def _dubbing_reference(
        self, principal: Principal, request: DubbingIn
    ) -> DubbingReference:
        """把请求里的参考换成记进记录的样子：音色读出地址与台词，上传读出地址。"""

        reference = request.reference
        if isinstance(reference, DubbingOriginalReference):
            return reference
        if isinstance(reference, DubbingVoiceReferenceIn):
            return await self._voice_reference(reference)
        url = await self._references.own_audio_upload(principal, reference.upload_id)
        if url is None:
            raise ValidationFailed("参考音频须为调用者本人上传的音频")
        return DubbingUploadReference(kind="upload", upload_id=reference.upload_id, url=url)

    async def _voice_reference(self, reference: DubbingVoiceReferenceIn) -> DubbingVoiceReference:
        voice = await self._references.voice(reference.reference_id)
        if voice is None:
            raise ValidationFailed("参考音频须为参考音频库中未移除的音色")
        return DubbingVoiceReference(
            kind="reference_audio",
            reference_id=reference.reference_id,
            url=voice.url,
            transcript=voice.transcript,
        )

    async def submit_music(self, principal: Principal, request: MusicIn) -> GenerationJob:
        if self._music is None:
            raise ValidationFailed("背景音乐生成尚未开通，暂时无法生成")
        if not await self._lineage.readable(principal, request.conversation_id):
            raise NotFound(f"对话不存在：{request.conversation_id}")
        return await self._queue_new(
            _pending_job(
                MusicRequest(model=self._music.model, prompt=request.prompt),
                owner_user_id=principal.user_id,
                api_key_id=principal.api_key_id,
                provider=self._music.provider,
                conversation_id=request.conversation_id,
                task_id=request.task_id,
                metadata=request.metadata,
                shot_index=None,
                model_group=await self._model_groups.group_of(principal.user_id),
            )
        )

    async def submit_whole_film(
        self, principal: Principal, *, conversation_id: uuid.UUID, request: WholeFilmRequest
    ) -> GenerationJob:
        self._require_render()
        return await self._queue_new(
            _pending_job(
                request,
                owner_user_id=principal.user_id,
                api_key_id=principal.api_key_id,
                provider=RENDER_PROVIDER_NAME,
                conversation_id=conversation_id,
                task_id=None,
                metadata=None,
                shot_index=None,
            )
        )

    async def cancel_whole_film(self, job: GenerationJob) -> None:
        render = self._require_render()
        if job.status == STATUS_PENDING:
            if await self._mark_cancelled(job.id, only_if_status=STATUS_PENDING) is not None:
                return
            job = await self._repo.get(job.id, owner=None)
        if job.status == STATUS_SUBMITTING:
            raise Conflict("正在提交至渲染服务，请稍后再取消")
        if job.status != STATUS_SUBMITTED:
            return
        await render.cancel(job.id)
        if await self._mark_cancelled(job.id, only_if_status=STATUS_SUBMITTED) is None:
            _logger.info("成片导出在取消之前已有结论，不改它", job_id=job.id)

    async def _mark_cancelled(
        self, job_id: uuid.UUID, *, only_if_status: GenerationStatus
    ) -> GenerationJob | None:
        return await self._repo.mark_failed(
            job_id,
            error_code=CANCELLED,
            error_message=CANCELLED_MESSAGE,
            only_if_status=only_if_status,
        )

    def _require_render(self) -> RenderClient:
        if self._render is None:
            raise ValidationFailed("成片导出尚未开通")
        return self._render

    async def submit_video_enhance(
        self, principal: Principal, request: VideoEnhanceIn
    ) -> GenerationJob:
        enhance = self._require_enhance()
        source = await self._repo.get(request.source_job_id, owner=None)
        if not _enhanceable(source) or source.output.url is None:
            raise ValidationFailed("仅素材片（已完成的出片或合成视频）与已导出成片支持视频超分")
        tiers = await self._enhance_tiers(enhance, source)
        if request.resolution not in tiers:
            if not tiers:
                raise ValidationFailed("当前视频清晰度已达上限，没有更高的视频超分规格")
            raise ValidationFailed(
                f"当前视频不支持视频超分到 {request.resolution}，可选规格：{'、'.join(tiers)}"
            )
        for existing in await self._repo.enhancements_of(source.id):
            if existing.status != STATUS_FAILED and _enhanced_to(existing) == request.resolution:
                return existing
        if request.user_name is None:
            raise ValidationFailed("user_name 必填")
        model_group = await self._model_groups.group_of(principal.user_id)
        model = (await self._video_models.of(model_group)).enhance
        if model is None:
            raise ValidationFailed("所在组没有分配视频超分模型，请联系管理员")
        return await self._queue_new(
            _pending_job(
                VideoEnhanceRequest(
                    model=model,
                    resolution=request.resolution,
                    fps=enhance.fps,
                    video_url=source.output.url,
                    user_name=request.user_name,
                ),
                owner_user_id=principal.user_id,
                api_key_id=principal.api_key_id,
                provider=self._video_provider_name,
                conversation_id=None,
                task_id=None,
                metadata=None,
                shot_index=source.shot_index,
                source_job_id=source.id,
                model_group=model_group,
                upstream_model=model,
            )
        )

    async def enhancements(self, job_id: uuid.UUID) -> VideoEnhancements:
        source = await self._repo.get(job_id, owner=None)
        if self._enhance is None:
            return VideoEnhancements(tiers=(), fps=None)
        if not _enhanceable(source):
            return VideoEnhancements(tiers=(), fps=self._enhance.fps)
        latest: dict[VideoEnhanceResolution, GenerationJob] = {}
        for job in await self._repo.enhancements_of(source.id):
            resolution = _enhanced_to(job)
            if resolution is not None:
                latest.setdefault(resolution, job)
        return VideoEnhancements(
            tiers=tuple(
                EnhanceTier(resolution=resolution, job=latest.get(resolution))
                for resolution in await self._enhance_tiers(self._enhance, source)
            ),
            fps=self._enhance.fps,
        )

    def _require_enhance(self) -> VideoEnhanceSpec:
        if self._enhance is None:
            raise ValidationFailed("视频超分尚未开通，暂时无法生成")
        return self._enhance

    async def _enhance_tiers(
        self, enhance: VideoEnhanceSpec, source: GenerationJob
    ) -> tuple[VideoEnhanceResolution, ...]:
        edge = await self._short_edge(source)
        return tuple(
            resolution
            for resolution in enhance.resolutions
            if edge is None or (_short_edge_of(resolution) or 0) > edge
        )

    async def _short_edge(self, source: GenerationJob) -> int | None:
        video = source
        if video.kind == KIND_WHOLE_FILM:
            if not isinstance(video.request, WholeFilmRequest) or not video.request.videos:
                return None
            first = await self._find(video.request.videos[0].job_id)
            if first is None or not is_base_master(first):
                return None
            video = first
        return _short_edge_of(await self._original_resolution(video))

    async def _original_resolution(self, video: GenerationJob) -> str | None:
        if video.operation == OPERATION_COMPOSE:
            if video.root_job_id is None:
                return None
            root = await self._find(video.root_job_id)
            if root is None:
                return None
            video = root
        if not isinstance(video.request, VideoGenerationIn):
            return None
        return video.request.resolution

    async def _find(self, job_id: uuid.UUID) -> GenerationJob | None:
        try:
            return await self._repo.get(job_id, owner=None)
        except NotFound:
            return None

    async def _note_conversation_active(self, job: GenerationJob) -> None:
        if job.conversation_id is None:
            return
        try:
            await self._clear_completion(job.conversation_id, job.owner_user_id)
        except Exception:
            _logger.warning(
                "取消对话收尾标记失败",
                job_id=job.id,
                conversation_id=job.conversation_id,
                exc_info=True,
            )

    def _settle_image_model(self, request: ImageGenerationIn) -> tuple[ImageGenerationIn, str]:
        model = request.model or self._image_default_model
        spec = self._image_models.get(model)
        if spec is None:
            raise ValidationFailed(f"图片生成仅支持模型 {'、'.join(self._image_models)}")
        if request.aspect_ratio not in spec.aspect_ratios:
            raise ValidationFailed(
                f"{model} 不支持画幅 {request.aspect_ratio}，可选 {'、'.join(spec.aspect_ratios)}"
            )
        if request.resolution not in spec.resolutions:
            raise ValidationFailed(
                f"{model} 不支持分辨率 {request.resolution}，可选 {'、'.join(spec.resolutions)}"
            )
        if request.channel is not None and not spec.channels:
            raise ValidationFailed(f"{model} 不支持渠道参数，请勿传入 channel")
        if request.channel is not None and request.channel not in spec.channels:
            raise ValidationFailed(
                f"{model} 不支持渠道 {request.channel}，可选 {'、'.join(spec.channels)}"
            )
        channel = request.channel or (spec.channels[0] if spec.channels else None)
        return request.model_copy(update={"model": model, "channel": channel}), model

    async def video_models(self, principal: Principal) -> VideoModelsOut:
        """调用者所在组能用的出片模型。"""

        group = await self._model_groups.group_of(principal.user_id)
        return self.video_models_of(await self._video_models.of(group))

    def video_models_of(self, assigned: GroupVideoModels) -> VideoModelsOut:
        """按一个组生效的分配列出出片模型；组还不能出片时 ``items`` 为空、``default`` 为 ``None``。"""

        items = assigned.models if assigned.ready else ()
        clips = [(model, clip_model(model)) for model in items]
        return VideoModelsOut(
            default=assigned.default,
            items=list(items),
            clip_models=[clip.spec for _, clip in clips if clip is not None],
            draft_models=[
                model for model, clip in clips if self._drafts and clip is not None and clip.draft
            ],
        )

    def image_models(self) -> tuple[str, tuple[tuple[str, ImageModelSpec], ...]]:
        return self._image_default_model, tuple(self._image_models.items())

    async def get(self, principal: Principal, job_id: uuid.UUID) -> GenerationJob:
        return await self._repo.get(job_id, owner=visible_owner_incl_act_as(principal))

    async def source_addresses(self, jobs: Sequence[GenerationJob]) -> Mapping[uuid.UUID, str]:
        outputs = await self._repo.output_urls(
            {job.source_job_id for job in jobs if job.source_job_id is not None}
        )
        addresses: dict[uuid.UUID, str] = {}
        for job in jobs:
            if isinstance(job.request, ImageGenerationIn) and job.request.source_url is not None:
                addresses[job.id] = job.request.source_url
            elif job.source_job_id is not None and job.source_job_id in outputs:
                addresses[job.id] = outputs[job.source_job_id]
        return addresses

    async def get_video(self, principal: Principal, job_id: uuid.UUID) -> GenerationJob:
        job = await self.get(principal, job_id)
        if job.kind != KIND_VIDEO or job.operation not in (OPERATION_GENERATE, OPERATION_TRIAL):
            raise NotFound(f"未找到该视频任务：{job_id}")
        return job

    async def in_flight_by_conversation(
        self, *, owner: uuid.UUID | None, kind: GenerationKind
    ) -> Mapping[uuid.UUID, InFlightPhase]:
        return await self._repo.in_flight_by_conversation(owner=owner, kind=kind)

    async def latest_master_by_conversation(
        self, conversation_ids: Sequence[uuid.UUID]
    ) -> Mapping[uuid.UUID, str]:
        return await self._repo.latest_master_by_conversation(conversation_ids)

    async def list_recent(
        self,
        principal: Principal,
        *,
        limit: int = 20,
        conversation_id: uuid.UUID | None = None,
        kind: GenerationKind | None = None,
        operation: GenerationOperation | None = None,
        metadata: Mapping[str, Any] | None = None,
        task_id: uuid.UUID | None = None,
        shot_index: int | None = None,
        root_job_id: uuid.UUID | None = None,
        source_job_id: uuid.UUID | None = None,
        before: uuid.UUID | None = None,
    ) -> tuple[GenerationJob, ...]:
        check_limit(limit)
        return await self._repo.list_for_owner(
            owner=visible_owner_incl_act_as(principal),
            limit=limit,
            conversation_id=conversation_id,
            kind=kind,
            operation=operation,
            metadata=metadata,
            task_id=task_id,
            shot_index=shot_index,
            root_job_id=root_job_id,
            source_job_id=source_job_id,
            before=before,
            inherited=await self._inheritance(principal, conversation_id),
        )


def _require_base(job: GenerationJob) -> None:
    if not is_base_master(job):
        raise ValidationFailed("基底必须是一条已完成的素材片（出片或合成）")


def _enhanceable(job: GenerationJob) -> bool:
    if is_base_master(job):
        return True
    return (
        job.kind == KIND_WHOLE_FILM
        and job.operation == OPERATION_RENDER
        and job.status == STATUS_COMPLETED
        and job.output.url is not None
    )


def _enhanced_to(job: GenerationJob) -> VideoEnhanceResolution | None:
    return job.request.resolution if isinstance(job.request, VideoEnhanceRequest) else None


_RESOLUTION = re.compile(r"(\d+)p")


def _short_edge_of(resolution: str | None) -> int | None:
    if resolution is None:
        return None
    matched = _RESOLUTION.fullmatch(resolution.strip().lower())
    return None if matched is None else int(matched.group(1))


def _check_within_take(
    spans: Sequence[DubbingLine] | Sequence[DubbingSpeechSpan], video_ms: int, *, what: str
) -> None:
    # 都已按开始时间排好、互不重叠，核对最后一个就够了；`what` 是「第 N」后面的说法。
    position, last = len(spans), spans[-1]
    if last.start_ms >= video_ms:
        raise ValidationFailed(
            f"第 {position} {what}的开始 {format_seconds(last.start_ms / 1000)} 秒不在素材片之内，"
            f"素材片只有 {format_seconds(video_ms / 1000)} 秒"
        )
    if exceeds_source(last.end_ms, video_ms):
        raise ValidationFailed(
            f"第 {position} {what}的结尾 {format_seconds(last.end_ms / 1000)} 秒超出了素材片的时长 "
            f"{format_seconds(video_ms / 1000)} 秒"
        )


def _check_edit_range(start_ms: int, end_ms: int, base_ms: int) -> None:
    if start_ms >= base_ms:
        raise ValidationFailed(
            f"区间起点 {format_seconds(start_ms / 1000)} 秒不在基底之内，"
            f"基底只有 {format_seconds(base_ms / 1000)} 秒"
        )
    if exceeds_source(end_ms, base_ms):
        raise ValidationFailed(
            f"区间终点 {format_seconds(end_ms / 1000)} 秒超出了基底的时长 "
            f"{format_seconds(base_ms / 1000)} 秒"
        )


def _pending_job(
    request: GenerationRequest,
    *,
    owner_user_id: uuid.UUID,
    api_key_id: uuid.UUID | None,
    provider: str,
    conversation_id: uuid.UUID | None,
    task_id: uuid.UUID | None,
    metadata: dict[str, Any] | None,
    shot_index: int | None,
    root_job_id: uuid.UUID | None = None,
    source_job_id: uuid.UUID | None = None,
    model_group: str | None = None,
    upstream_model: str | None = None,
    job_id: uuid.UUID | None = None,
) -> GenerationJob:
    now = datetime.now(UTC)
    return GenerationJob(
        id=uuid.uuid4() if job_id is None else job_id,
        owner_user_id=owner_user_id,
        api_key_id=api_key_id,
        conversation_id=conversation_id,
        metadata=metadata,
        task_id=task_id,
        shot_index=shot_index,
        root_job_id=root_job_id,
        source_job_id=source_job_id,
        kind=request.kind,
        operation=request.operation,
        provider=provider,
        request=request,
        status=STATUS_PENDING,
        provider_task_id=None,
        provider_status=None,
        output=GenerationOutput(),
        error_code=None,
        error_message=None,
        created_at=now,
        submitted_at=None,
        finished_at=None,
        model_group=model_group,
        upstream_model=upstream_model,
    )


def _require_user_name(user_name: str | None) -> None:
    if user_name is None:
        raise ValidationFailed("user_name 必填")


class SettledRecords:
    def __init__(self, repo: GenerationRepository) -> None:
        self._repo = repo

    async def record_cuts(
        self, principal: Principal, grid_job_id: uuid.UUID, urls: Sequence[str]
    ) -> tuple[GenerationJob, ...]:
        grid = await self._repo.get(grid_job_id, owner=visible_owner_incl_act_as(principal))
        if not (
            grid.kind == KIND_IMAGE
            and grid.operation == OPERATION_GENERATE
            and grid.status == STATUS_COMPLETED
            and grid.output.url is not None
        ):
            raise RuntimeError(f"生成记录 {grid_job_id} 不是一张已完成的宫格，不能从它切图")
        return await self._repo.create_settled(
            [
                _settled_job(
                    principal,
                    job_id=uuid.uuid4(),
                    kind=KIND_IMAGE,
                    operation=OPERATION_CUT,
                    url=url,
                    conversation_id=grid.conversation_id,
                    task_id=grid.task_id,
                    source_job_id=grid.id,
                )
                for url in urls
            ]
        )


def _settled_job(
    principal: Principal,
    *,
    job_id: uuid.UUID,
    kind: GenerationKind,
    operation: GenerationOperation,
    url: str,
    conversation_id: uuid.UUID | None = None,
    task_id: uuid.UUID | None = None,
    source_job_id: uuid.UUID | None = None,
) -> GenerationJob:
    now = datetime.now(UTC)
    return GenerationJob(
        id=job_id,
        owner_user_id=principal.user_id,
        api_key_id=principal.api_key_id,
        conversation_id=conversation_id,
        task_id=task_id,
        source_job_id=source_job_id,
        kind=kind,
        operation=operation,
        provider=None,
        request=None,
        status=STATUS_COMPLETED,
        provider_task_id=None,
        provider_status=None,
        output=GenerationOutput(url=url),
        error_code=None,
        error_message=None,
        created_at=now,
        submitted_at=None,
        finished_at=now,
    )


__all__ = [
    "ClearCompletion",
    "EnhanceTier",
    "GenerationService",
    "ProviderTarget",
    "SettledRecords",
    "VideoEnhanceSpec",
    "VideoEnhancements",
]
