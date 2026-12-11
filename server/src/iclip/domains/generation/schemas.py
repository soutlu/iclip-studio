from __future__ import annotations

import json
import uuid
from collections.abc import Mapping
from datetime import datetime
from typing import TYPE_CHECKING, Annotated, Any, ClassVar, Final, Literal, get_args, overload

from iclip_video.shot_prompt import format_seconds, format_shot_prompt
from iclip_video.shot_rules import (
    MAX_PROMPT_CHARS,
    MAX_REFERENCE_IMAGES,
    first_unavailable_image,
    image_indexes_of,
    timeline_fault,
)
from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic.alias_generators import to_camel

from iclip.common.final_cut import ExportResolution, TargetLocale
from iclip.common.generation_vocab import (
    GenerationKind,
    GenerationOperation,
    GenerationStatus,
    VideoEnhanceResolution,
)
from iclip.common.urls import is_http_url

if TYPE_CHECKING:
    from iclip.domains.generation.models import GenerationJob
    from iclip.domains.generation.stored_requests import GenerationRequest

STATUS_PENDING: Final = "pending"
STATUS_SUBMITTING: Final = "submitting"
STATUS_SUBMITTED: Final = "submitted"
STATUS_COMPLETED: Final = "completed"
STATUS_FAILED: Final = "failed"

KIND_VIDEO: Final = "video"
KIND_IMAGE: Final = "image"
KIND_SUBTITLE: Final = "subtitle"
KIND_DUBBING: Final = "dubbing"
KIND_SPEECH: Final = "speech"
KIND_AUDIO: Final = "audio"
KIND_WHOLE_FILM: Final = "whole_film"

OPERATION_GENERATE: Final = "generate"
OPERATION_COMPOSE: Final = "compose"
OPERATION_CUT: Final = "cut"
OPERATION_RENDER: Final = "render"
OPERATION_ENHANCE: Final = "enhance"
OPERATION_TRIAL: Final = "trial"

ClipStage = Literal["fetching", "processing", "uploading"]

CLIP_FETCHING: Final = "fetching"
CLIP_PROCESSING: Final = "processing"
CLIP_UPLOADING: Final = "uploading"

CLIP_STAGES: Final[tuple[ClipStage, ...]] = get_args(ClipStage)

IMAGE_ASPECT_RATIOS = Literal[
    "1:1", "3:2", "2:3", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"
]
IMAGE_RESOLUTIONS = Literal["1k", "2k", "4k"]

IMAGE_MAX_REFERENCES: Final = 10
MAX_REFERENCE_URLS: Final = MAX_REFERENCE_IMAGES
MAX_MODEL_CHARS: Final = 200
MAX_USER_NAME_CHARS: Final = 200
MAX_METADATA_CHARS: Final = 2000
MAX_URL_CHARS: Final = 2000
MAX_COMPOSE_SEGMENTS: Final = 100

COLUMN_FIELDS: Final = frozenset({"conversation_id", "task_id", "metadata", "shot_index"})

DRAFT_OPTION: Final = "draft"
DRAFT_JOB_FIELD: Final = "draft_job_id"
DRAFT_TASK_FIELD: Final = "draft_task_id"

RECORD_ONLY_FIELDS: Final = frozenset(
    {"source_url", "range_start_ms", "range_end_ms", DRAFT_TASK_FIELD}
)

TRANSITION_LEFT_FIELD: Final = "left_job_id"

TRANSITION_FIELDS: Final = frozenset(
    {"mode", TRANSITION_LEFT_FIELD, "left_end_ms", "right_job_id", "right_start_ms"}
)

NOT_FORWARDED_FIELDS: Final = (
    COLUMN_FIELDS | RECORD_ONLY_FIELDS | TRANSITION_FIELDS | frozenset({"shot", "reference_ids"})
)

READ_BACK_CONTEXT: Final = "read_back"


class CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel, populate_by_name=True, extra="forbid", frozen=True
    )


class SnakeModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


Prompt = Annotated[str, Field(min_length=1, max_length=MAX_PROMPT_CHARS)]
ModelName = Annotated[str, Field(min_length=1, max_length=MAX_MODEL_CHARS)]
UserName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_USER_NAME_CHARS)
]

MediaUrls = Annotated[list[str], Field(max_length=MAX_REFERENCE_URLS)]


def _http_only(urls: list[str]) -> list[str]:
    for index, url in enumerate(urls):
        if not is_http_url(url):
            raise ValueError(f"[{index}] 必须是 http:// 或 https:// 地址")
    return urls


def _http_url(url: str) -> str:
    if not is_http_url(url):
        raise ValueError("必须是 http:// 或 https:// 地址")
    return url


DownloadUrl = Annotated[
    str, Field(min_length=1, max_length=MAX_URL_CHARS), AfterValidator(_http_url)
]


def _bounded_metadata(value: dict[str, Any]) -> dict[str, Any]:
    if len(json.dumps(value, ensure_ascii=False, default=str)) > MAX_METADATA_CHARS:
        raise ValueError(f"metadata 序列化后不能超过 {MAX_METADATA_CHARS} 字符")
    return value


Metadata = Annotated[dict[str, Any], AfterValidator(_bounded_metadata)]


def nonblank(text: str) -> str:
    if not text.strip():
        raise ValueError("不能是空白")
    return text


Seconds = Annotated[float, Field(ge=0)]


class VideoShotTimelineItemIn(SnakeModel):
    """镜头组里的一镜：起止时间、说什么、引了哪几张图。与分镜文件 video_shot.json 里的一镜同形。"""

    timestamps: tuple[Seconds, Seconds]
    prompt: Annotated[str, Field(max_length=MAX_PROMPT_CHARS)]
    image_indexes: list[Annotated[int, Field(ge=1)]]

    _check_prompt = field_validator("prompt")(nonblank)

    @model_validator(mode="after")
    def _indexes_follow_the_prompt(self) -> VideoShotTimelineItemIn:
        derived = image_indexes_of(self.prompt)
        if self.image_indexes != derived:
            raise ValueError(
                f"image_indexes {self.image_indexes} 与正文里 @Image 的出现顺序 {derived} 不一致"
            )
        return self


class VideoShotIn(SnakeModel):
    """结构化镜头组：包含全局设定与逐镜时间线。发往模型的提示词正文由服务端按 ``iclip_video.shot_prompt`` 规则拼装。"""

    global_settings: Annotated[str, Field(max_length=MAX_PROMPT_CHARS)]
    timeline: Annotated[list[VideoShotTimelineItemIn], Field(min_length=1)]

    _check_global_settings = field_validator("global_settings")(nonblank)

    @model_validator(mode="after")
    def _timeline_runs_forward(self) -> VideoShotIn:
        previous_end = 0.0
        for position, item in enumerate(self.timeline, start=1):
            start, end = item.timestamps
            match timeline_fault(position, start, end, previous_end):
                case "not_after_start":
                    raise ValueError(
                        f"第 {position} 镜的 timestamps 为 [{format_seconds(start)}, "
                        f"{format_seconds(end)}]，结束必须晚于开始"
                    )
                case "first_not_at_zero":
                    raise ValueError(f"第一镜从 {format_seconds(start)} 秒开始，必须从 0 开始")
                case "overlaps_previous":
                    raise ValueError(
                        f"第 {position} 镜从 {format_seconds(start)} 秒开始，"
                        f"早于上一镜的结束 {format_seconds(previous_end)} 秒"
                    )
                case None:
                    previous_end = end
        return self


def _check_image_references(shot: VideoShotIn, available: int) -> None:
    texts = [("global_settings", shot.global_settings)]
    texts += [
        (f"timeline[{index}].prompt", item.prompt) for index, item in enumerate(shot.timeline)
    ]
    for where, text in texts:
        number = first_unavailable_image(text, available)
        if number is not None:
            raise ValueError(
                f"shot.{where} 引用了 @Image{number}，但 reference_image_urls 只有 {available} 张"
            )


class VideoGenerationIn(SnakeModel):
    """一次视频生成的输入。字段照上游异步接口，外加归属字段、坐标 ``metadata`` 与结构化的 ``shot``。

    只拦本系统能判的：模型在允许表里（受理层）、地址是 http(s)、秒数不小于 -1、``shot``
    自身对得上（图片引用不越界、编号与正文一致）。画幅、分辨率、时长范围、素材规格由上游
    按模型判，这里不复制一份。``reference_ids`` 是这次用到的参考资产，受理时核对都在资料库里、
    没移除，只记进请求快照，不发给上游。
    """

    kind: ClassVar[GenerationKind] = KIND_VIDEO
    operation: ClassVar[GenerationOperation] = OPERATION_GENERATE

    model: ModelName
    prompt: Prompt | None = None
    shot: VideoShotIn | None = None
    user_name: UserName | None = None
    reference_image_urls: MediaUrls = []
    reference_video_urls: MediaUrls = []
    reference_audio_urls: MediaUrls = []
    reference_ids: Annotated[list[uuid.UUID], Field(max_length=MAX_REFERENCE_URLS)] = []
    generate_audio: bool | None = None
    resolution: Annotated[str, Field(min_length=1, max_length=50)] | None = None
    aspect_ratio: Annotated[str, Field(min_length=1, max_length=20)] | None = None
    seconds: Annotated[int, Field(ge=-1)] | None = None
    provider_options: dict[str, Any] | None = None

    conversation_id: uuid.UUID | None = None
    task_id: uuid.UUID | None = None
    metadata: Metadata | None = None
    shot_index: Annotated[int, Field(ge=1)] | None = None

    _check_urls = field_validator(
        "reference_image_urls", "reference_video_urls", "reference_audio_urls"
    )(_http_only)

    @model_validator(mode="after")
    def _assemble_prompt_from_shot(self, info: ValidationInfo) -> VideoGenerationIn:
        if self.shot is None:
            if self.prompt is None:
                raise ValueError("prompt 与 shot 至少传一个")
            return self
        _check_image_references(self.shot, len(self.reference_image_urls))
        if isinstance(info.context, dict) and info.context.get(READ_BACK_CONTEXT) is True:
            if self.prompt is None:
                raise ValueError("记录里有 shot 却没有 prompt")
            return self
        assembled = format_shot_prompt(self.shot)
        if len(assembled) > MAX_PROMPT_CHARS:
            raise ValueError(
                f"shot 拼出的正文有 {len(assembled)} 字，超过 {MAX_PROMPT_CHARS} 字上限"
            )
        if self.prompt is not None and self.prompt != assembled:
            raise ValueError("prompt 与 shot 拼出的正文不一致，二者只传一个")
        object.__setattr__(self, "prompt", assembled)
        return self


class VideoTrialRequest(VideoGenerationIn):
    """参考视频的试生成：照拆解拼的提示词出一条视频和原片对照。上游、配置组与请求快照都和出片一样，
    只是记成 ``trial``，不算素材片。"""

    operation: ClassVar[GenerationOperation] = OPERATION_TRIAL


class VideoEditRequest(VideoGenerationIn):
    range_start_ms: Annotated[int, Field(ge=0)]
    range_end_ms: int


TransitionMode = Literal["first_last_frame", "video_edit"]


class VideoTransitionRequest(VideoGenerationIn):
    """落库的衔接段：一次上游视频请求，外加只记账、不发上游的衔接方式与左右两条素材片的接点。"""

    mode: TransitionMode
    left_job_id: uuid.UUID
    left_end_ms: Annotated[int, Field(ge=0)]
    right_job_id: uuid.UUID
    right_start_ms: Annotated[int, Field(ge=0)]


class VideoDraftCompletionRequest(VideoGenerationIn):
    draft_job_id: uuid.UUID
    draft_task_id: Annotated[str, Field(min_length=1, max_length=200)]


class ImageGenerationIn(CamelModel):
    """一次图像生成的输入。参考图为空即文生图，否则走图像编辑。"""

    kind: ClassVar[GenerationKind] = KIND_IMAGE
    operation: ClassVar[GenerationOperation] = OPERATION_GENERATE

    prompt: Prompt
    user_name: UserName | None = None
    model: ModelName | None = None
    channel: Literal["dev", "pro"] | None = None
    aspect_ratio: IMAGE_ASPECT_RATIOS
    resolution: IMAGE_RESOLUTIONS = "1k"
    reference_image_urls: Annotated[list[str], Field(max_length=IMAGE_MAX_REFERENCES)] = []

    conversation_id: uuid.UUID | None = None
    task_id: uuid.UUID | None = None
    metadata: Metadata | None = None
    source_url: DownloadUrl | None = None

    _check_urls = field_validator("reference_image_urls")(_http_only)


class VideoEditIn(SnakeModel):
    """一次编辑段的受理输入：一次上游视频请求，外加替换基底、区间与生成方式。

    ``mode`` 为 ``image`` 时按正文引用的图片生成替换片段，``seconds`` 必填；为 ``edit`` 时由服务端
    在交上游前从基底精确切出 ``[range_start_ms, range_end_ms)``（终点超出基底时切到基底结尾）作参考
    视频，不收 ``seconds``，生成时长跟随参考。产物时长不必等于基底替换区间。``mode`` 不落库、不发上游。
    不收 ``shot`` 与原作：编辑段只有正文，原作由基底定。受理后落库的是一条 ``VideoEditRequest``：
    来源与原作落列，区间记在请求快照里，编辑模式的参考片段地址记在 ``reference_video_urls``。"""

    mode: Literal["image", "edit"]
    source_job_id: uuid.UUID
    range_start_ms: Annotated[int, Field(ge=0)]
    range_end_ms: int
    model: ModelName
    prompt: Prompt
    user_name: UserName | None = None
    reference_image_urls: MediaUrls = []
    seconds: Annotated[int, Field(ge=-1, strict=True)] | None = None
    provider_options: dict[str, Any] | None = None

    conversation_id: uuid.UUID | None = None
    task_id: uuid.UUID | None = None
    metadata: Metadata | None = None

    _check_urls = field_validator("reference_image_urls")(_http_only)

    @model_validator(mode="after")
    def _end_after_start(self) -> VideoEditIn:
        if self.range_end_ms <= self.range_start_ms:
            raise ValueError("range_end_ms 必须大于 range_start_ms")
        return self


class VideoTransitionIn(SnakeModel):
    """一次衔接段的受理输入：一次上游视频请求，外加左右两条素材片、各自的接点与衔接方式。

    A（``left_job_id``）保留到 ``left_end_ms``，B（``right_job_id``）从 ``right_start_ms`` 开始保留，
    都用各自的媒体时间（毫秒）。``mode`` 为 ``first_last_frame`` 时由服务端抽出 A 在
    ``left_end_ms`` 之前的最后一帧作首帧、B 保留部分的第一帧（不早于 ``right_start_ms`` 的第一帧）
    作尾帧图生过渡，``seconds`` 必填；为 ``video_edit`` 时由服务端把 A 的 ``[left_end_ms, A 结尾)``
    与 B 的 ``[0, right_start_ms)`` 拼成参考视频重做接缝，不收 ``seconds``。``resolution`` /
    ``aspect_ratio`` / ``generate_audio`` 传了就原样转给上游；``resolution`` 不传时沿用 A 原片
    最初出片的设置。受理后落库的是一条 ``VideoTransitionRequest``：衔接方式与接点记在请求里、
    不发上游，首尾帧或参考片段的地址记在 ``reference_image_urls`` / ``reference_video_urls``。"""

    left_job_id: uuid.UUID
    left_end_ms: Annotated[int, Field(ge=0)]
    right_job_id: uuid.UUID
    right_start_ms: Annotated[int, Field(ge=0)]
    mode: TransitionMode
    model: ModelName
    prompt: Prompt
    user_name: UserName | None = None
    seconds: Annotated[int, Field(ge=-1, strict=True)] | None = None
    resolution: Annotated[str, Field(min_length=1, max_length=50)] | None = None
    aspect_ratio: Annotated[str, Field(min_length=1, max_length=20)] | None = None
    generate_audio: bool | None = None
    provider_options: dict[str, Any] | None = None

    conversation_id: uuid.UUID | None = None
    task_id: uuid.UUID | None = None
    metadata: Metadata | None = None


class ComposeSegmentIn(CamelModel):
    """合成里的一段：从 ``sourceJobId`` 那条记录（本对话含继承的已完成素材片或已完成编辑段）的
    产物上取 ``[start, end)``，单位秒，按那条记录自己的媒体时间算；``end`` 为空就取到那条的结尾。"""

    source_job_id: uuid.UUID
    start: float = Field(ge=0)
    end: float | None = None

    @model_validator(mode="after")
    def _end_after_start(self) -> ComposeSegmentIn:
        if self.end is not None and self.end <= self.start:
            raise ValueError("end 必须大于 start")
        return self


class VideoComposeIn(CamelModel):
    """一次合成的受理输入：基底加一串有序片段，服务端核对各段出处后换成地址再拼；产物的宽高与
    帧率以基底为准，基底不必出现在片段里。"""

    base_job_id: uuid.UUID
    segments: Annotated[
        list[ComposeSegmentIn], Field(min_length=1, max_length=MAX_COMPOSE_SEGMENTS)
    ]
    user_name: UserName | None = None

    conversation_id: uuid.UUID | None = None
    task_id: uuid.UUID | None = None
    metadata: Metadata | None = None


class ComposeSegment(ComposeSegmentIn):
    url: DownloadUrl


class VideoComposeRequest(CamelModel):
    kind: ClassVar[GenerationKind] = KIND_VIDEO
    operation: ClassVar[GenerationOperation] = OPERATION_COMPOSE

    segments: Annotated[list[ComposeSegment], Field(min_length=1)]
    user_name: UserName | None = None


class SubtitleIn(CamelModel):
    """按需识别一条素材片的受理输入；识别失败后可以另起一次。

    归属参数与别的提交端点一样；``userName`` 只用来替人办事（持 ``users:act_as`` 的钥匙），识别
    服务不收它，不进 ``request``。"""

    source_job_id: uuid.UUID
    user_name: UserName | None = None

    conversation_id: uuid.UUID | None = None
    task_id: uuid.UUID | None = None
    metadata: Metadata | None = None


class SubtitleRequest(CamelModel):
    kind: ClassVar[GenerationKind] = KIND_SUBTITLE
    operation: ClassVar[GenerationOperation] = OPERATION_GENERATE

    model: ModelName
    video_url: DownloadUrl
    audio_format: Literal["mp3"] = "mp3"
    sample_rate: Literal[16000] = 16000
    speaker_diarization: Literal[True] = True


class SubtitleWord(CamelModel):
    """一句里的一个词：在视频里的起止（毫秒）、文字与紧跟其后的标点（没有就是空串）。"""

    start_ms: Annotated[int, Field(ge=0)]
    end_ms: Annotated[int, Field(ge=0)]
    text: str
    punctuation: str = ""

    @model_validator(mode="after")
    def _end_not_before_start(self) -> SubtitleWord:
        if self.end_ms < self.start_ms:
            raise ValueError("end_ms 不能早于 start_ms")
        return self


class SubtitleSentence(CamelModel):
    """单条字幕记录：包含在视频中的起止时间（毫秒）、文本、说话人标识与逐词时间戳。
    落库使用 snake_case 键名，对外序列化为 camelCase；缺少逐词时间戳时默认为空元组。"""

    start_ms: Annotated[int, Field(ge=0)]
    end_ms: Annotated[int, Field(ge=0)]
    text: str
    speaker: int | None
    words: tuple[SubtitleWord, ...] = ()

    @model_validator(mode="after")
    def _end_not_before_start(self) -> SubtitleSentence:
        if self.end_ms < self.start_ms:
            raise ValueError("end_ms 不能早于 start_ms")
        return self


# 与 final-cut 翻译一批的上限相同：配的就是那一批字幕的译文。
MAX_DUBBING_LINES: Final = 200

MAX_DUBBING_LINE_CHARS: Final = 500

MAX_DUBBING_TOTAL_CHARS: Final = 4_000


class DubbingLine(CamelModel):
    """要配的一句：在素材片视频里的起止（毫秒，与字幕记录的 ``sentences`` 同一口径）与译文。"""

    start_ms: Annotated[int, Field(ge=0)]
    end_ms: Annotated[int, Field(ge=0)]
    text: Annotated[str, Field(min_length=1)]
    # 局部重配场景下用于限制本句时隙终点，避免覆盖后续其他音色或未重配台词；缺省为 None。
    slot_end_ms: Annotated[
        int | None,
        Field(
            ge=0,
            description="这句最晚占到哪儿（毫秒）；不写时占到下一句开始，最后一句到素材片结尾",
        ),
    ] = None

    _check_text = field_validator("text")(nonblank)

    @model_validator(mode="after")
    def _end_after_start(self) -> DubbingLine:
        if self.end_ms <= self.start_ms:
            raise ValueError("end_ms 必须晚于 start_ms")
        if self.slot_end_ms is not None and self.slot_end_ms <= self.start_ms:
            raise ValueError("slot_end_ms 必须晚于 start_ms")
        return self


class DubbingSpeechSpan(CamelModel):
    """素材片里有人说话的一段：起止（毫秒，与 ``lines`` 同一口径）。"""

    start_ms: Annotated[int, Field(ge=0)]
    end_ms: Annotated[int, Field(ge=0)]

    @model_validator(mode="after")
    def _end_after_start(self) -> DubbingSpeechSpan:
        if self.end_ms <= self.start_ms:
            raise ValueError("end_ms 必须晚于 start_ms")
        return self


class DubbingOriginalReference(CamelModel):
    """参考音频取素材片自己的原声：服务端从被说话时段覆盖得最多的一段里截。"""

    kind: Literal["original"]
    # 缺省为 None；未提供时按 lines 计算说话时段。
    spans: Annotated[
        list[DubbingSpeechSpan] | None,
        Field(
            max_length=MAX_DUBBING_LINES,
            description=(
                "这条素材片里有人说话的时段，按开始时间排好、互不重叠、在素材片时长之内；"
                "截原声参考按它算，不写时按 lines 算"
            ),
        ),
    ] = None

    @field_validator("spans")
    @classmethod
    def _ordered_without_overlap(
        cls, value: list[DubbingSpeechSpan] | None
    ) -> list[DubbingSpeechSpan] | None:
        if value is None:
            return value
        for index in range(1, len(value)):
            if value[index].start_ms < value[index - 1].end_ms:
                raise ValueError(f"第 {index + 1} 段说话时段和上一段重叠或没按开始时间排好")
        return value


class DubbingVoiceReferenceIn(CamelModel):
    """参考音频取参考音频库里一条没移除的音色。"""

    kind: Literal["reference_audio"]
    reference_id: uuid.UUID


class DubbingUploadReferenceIn(CamelModel):
    """参考音频取调用者本人的一条音频上传。"""

    kind: Literal["upload"]
    upload_id: uuid.UUID


DubbingReferenceIn = Annotated[
    DubbingOriginalReference | DubbingVoiceReferenceIn | DubbingUploadReferenceIn,
    Field(discriminator="kind"),
]


class DubbingVoiceReference(DubbingVoiceReferenceIn):
    """记进配音记录的音色：受理时读到的地址与台词。台词只是记下，不发给语音合成。"""

    url: DownloadUrl
    transcript: str | None = None


class DubbingUploadReference(DubbingUploadReferenceIn):
    """记进配音记录的音频上传与它的地址。"""

    url: DownloadUrl


DubbingReference = Annotated[
    DubbingOriginalReference | DubbingVoiceReference | DubbingUploadReference,
    Field(discriminator="kind"),
]


class DubbingIn(CamelModel):
    """给一条素材片配音的受理输入：每句的字按 ``lines`` 的时间放，用参考音频的声音合成。

    ``locale`` 不给时不声明用哪种语言念（final-cut 的原文没有声明语言）。``lines`` 按开始时间排好、
    互不重叠，都在素材片的时长之内（时长在受理时核对）。归属参数与 ``userName`` 的规则同字幕识别。"""

    source_job_id: uuid.UUID
    locale: TargetLocale | None = None
    lines: Annotated[
        list[DubbingLine],
        Field(
            min_length=1,
            max_length=MAX_DUBBING_LINES,
            description=(
                f"每句的 text 最多 {MAX_DUBBING_LINE_CHARS} 字，"
                f"所有 text 加起来最多 {MAX_DUBBING_TOTAL_CHARS} 字"
            ),
        ),
    ]
    reference: DubbingReferenceIn
    user_name: UserName | None = None

    conversation_id: uuid.UUID | None = None
    task_id: uuid.UUID | None = None
    metadata: Metadata | None = None

    @field_validator("lines")
    @classmethod
    def _ordered_without_overlap(cls, value: list[DubbingLine]) -> list[DubbingLine]:
        for index in range(1, len(value)):
            if value[index].start_ms < value[index - 1].end_ms:
                raise ValueError(f"第 {index + 1} 句和上一句重叠或没按开始时间排好")
        return value

    @field_validator("lines")
    @classmethod
    def _within_limits(cls, value: list[DubbingLine]) -> list[DubbingLine]:
        for index, line in enumerate(value, start=1):
            if len(line.text) > MAX_DUBBING_LINE_CHARS:
                raise ValueError(f"第 {index} 句超过 {MAX_DUBBING_LINE_CHARS} 字")
        total = sum(len(line.text) for line in value)
        if total > MAX_DUBBING_TOTAL_CHARS:
            raise ValueError(f"一次最多 {MAX_DUBBING_TOTAL_CHARS} 字，这一次有 {total} 字")
        return value


class DubbingRequest(CamelModel):
    kind: ClassVar[GenerationKind] = KIND_DUBBING
    operation: ClassVar[GenerationOperation] = OPERATION_GENERATE

    video_url: DownloadUrl
    video_duration_ms: Annotated[int, Field(ge=1)]
    locale: TargetLocale | None = None
    lines: Annotated[list[DubbingLine], Field(min_length=1)]
    reference: DubbingReference


class DubbedLine(CamelModel):
    """配好的一句：``index`` 是它在请求 ``lines`` 里的位置（合成一段语音时只有一句，是 0），``speed`` 是
    加速的倍数（1 是原速），``trimmed`` 表示加速到上限也放不下、截掉了尾巴。"""

    index: Annotated[int, Field(ge=0)]
    speed: Annotated[float, Field(ge=1)]
    trimmed: bool


SpeechText = Annotated[str, Field(min_length=1, max_length=MAX_DUBBING_LINE_CHARS)]


class SpeechIn(CamelModel):
    """按文字合成一段语音的受理输入：用参考音频库里一个音色的声音把 ``text`` 念出来。

    ``locale`` 不给时不声明用哪种语言念（final-cut 的原文没有声明语言）。``maxDurationMs`` 给了时念出来
    更长就照配音每句的规则先加速、再截尾。归属参数与 ``userName`` 的规则同配音。"""

    text: SpeechText
    locale: TargetLocale | None = None
    reference: DubbingVoiceReferenceIn
    max_duration_ms: Annotated[
        int | None,
        Field(ge=1, description="最长多少毫秒；不写时念多长就是多长"),
    ] = None
    user_name: UserName | None = None

    conversation_id: uuid.UUID | None = None
    task_id: uuid.UUID | None = None
    metadata: Metadata | None = None

    _check_text = field_validator("text")(nonblank)


class SpeechRequest(CamelModel):
    kind: ClassVar[GenerationKind] = KIND_SPEECH
    operation: ClassVar[GenerationOperation] = OPERATION_GENERATE

    text: SpeechText
    locale: TargetLocale | None = None
    reference: DubbingVoiceReference
    max_duration_ms: Annotated[int | None, Field(ge=1)] = None


MAX_MUSIC_PROMPT_CHARS: Final = 3000

MusicPrompt = Annotated[str, Field(min_length=1, max_length=MAX_MUSIC_PROMPT_CHARS)]


class MusicIn(CamelModel):
    """生成一段背景音乐的受理输入。

    ``prompt`` 原样发给音乐模型，服务端不补任何文字；音乐多长由模型决定。归属参数与别的提交端点
    一样，只是对话必填：背景音乐属于一段对话。``userName`` 只用来替人办事，音乐模型不收
    它，不进 ``request``。"""

    prompt: MusicPrompt
    user_name: UserName | None = None

    conversation_id: uuid.UUID
    task_id: uuid.UUID | None = None
    metadata: Metadata | None = None

    _check_prompt = field_validator("prompt")(nonblank)


class MusicRequest(CamelModel):
    kind: ClassVar[GenerationKind] = KIND_AUDIO
    operation: ClassVar[GenerationOperation] = OPERATION_GENERATE

    model: ModelName
    prompt: MusicPrompt
    format: Literal["wav"] = "wav"
    sample_rate: Literal[48000] = 48000
    channels: Literal[2] = 2


class WholeFilmVideoSource(CamelModel):
    job_id: uuid.UUID
    url: DownloadUrl


WholeFilmAudioSourceKind = Literal["generation", "upload", "reference"]


class WholeFilmAudioSource(CamelModel):
    """``<audio>`` 的素材出自哪里：``generation`` 时 ``sourceId`` 是一条生成记录，``upload`` 时是一条
    上传，``reference`` 时是参考音频库里的一条。"""

    source_kind: WholeFilmAudioSourceKind
    source_id: uuid.UUID
    url: DownloadUrl


class WholeFilmRequest(CamelModel):
    """成片导出记录的请求快照：记录发起导出时 final-cut 主文件中已匹配来源的素材（``<video>`` 匹配生成记录，
    ``<audio>`` 依次匹配本对话生成记录、本对话上传记录与参考音频库）、目标导出语言（``locale``，``None``
    表示原文）及导出分辨率档位（``resolution``，``None`` 表示按画面尺寸导出）。
    工程文件本身不落入此处，而在提交至渲染服务时从对话工作区实时读取。"""

    kind: ClassVar[GenerationKind] = KIND_WHOLE_FILM
    operation: ClassVar[GenerationOperation] = OPERATION_RENDER

    videos: list[WholeFilmVideoSource]
    audios: list[WholeFilmAudioSource]
    locale: TargetLocale | None = None
    resolution: ExportResolution | None = None


class VideoEnhanceIn(CamelModel):
    """给一条素材片或一条导出的成片做视频超分的受理输入。

    ``userName`` 的规则同出片：发给上游对账，持 ``users:act_as`` 的钥匙按它替人办事。"""

    source_job_id: uuid.UUID
    resolution: VideoEnhanceResolution
    user_name: UserName | None = None


class VideoDraftCompletionIn(CamelModel):
    """将已完成样片转为 1080p 的受理输入。

    ``userName`` 仅用于 ``users:act_as`` 切换数据归属；发给上游的 ``user_name`` 固定沿用样片记录中的取值。"""

    draft_job_id: uuid.UUID
    conversation_id: uuid.UUID | None = None
    user_name: UserName | None = None


class VideoEnhanceRequest(SnakeModel):
    kind: ClassVar[GenerationKind] = KIND_VIDEO
    operation: ClassVar[GenerationOperation] = OPERATION_ENHANCE

    model: ModelName
    resolution: VideoEnhanceResolution
    fps: Annotated[int, Field(ge=15, le=60)] | None = None
    video_url: DownloadUrl
    user_name: UserName


@overload
def request_to_payload(request: GenerationRequest) -> dict[str, Any]: ...
@overload
def request_to_payload(request: None) -> None: ...
def request_to_payload(request: GenerationRequest | None) -> dict[str, Any] | None:
    if request is None:
        return None
    exclude = set(COLUMN_FIELDS)
    if isinstance(request, ImageGenerationIn) and request.source_url is None:
        exclude.add("source_url")
    return request.model_dump(mode="json", by_alias=True, exclude=exclude)


def _request_out(request: GenerationRequest | None) -> dict[str, Any] | None:
    if request is None:
        return None
    return request.model_dump(
        mode="json", by_alias=True, exclude=set(COLUMN_FIELDS | RECORD_ONLY_FIELDS)
    )


class GenerationOut(CamelModel):
    """一次生成对外的样子。

    只给调用方用得上的：图在哪、跑到哪一步、失败了给人看什么。provider 名称、上游任务号
    与状态词、提交时刻都是排队与排障的内部机制；来源对话不写回去——查的时候本来就是按它查的。
    """

    id: uuid.UUID
    kind: GenerationKind
    operation: GenerationOperation
    status: GenerationStatus
    request: dict[str, Any] | None
    metadata: dict[str, Any] | None
    task_id: uuid.UUID | None
    shot_index: int | None = None
    root_job_id: uuid.UUID | None
    source_job_id: uuid.UUID | None = None
    source_url: str | None = None
    range_start_ms: int | None = None
    range_end_ms: int | None = None
    output_url: str | None
    watermark_output_url: str | None
    error_message: str | None
    duration_ms: int | None
    clip_stage: ClipStage | None
    sentences: list[SubtitleSentence] | None = None
    dubbed_lines: list[DubbedLine] | None = None
    created_at: datetime
    finished_at: datetime | None = None


def generation_out(job: GenerationJob, *, source_address: str | None) -> GenerationOut:
    edit = job.request if isinstance(job.request, VideoEditRequest) else None
    return GenerationOut(
        id=job.id,
        kind=job.kind,
        operation=job.operation,
        status=job.status,
        request=_request_out(job.request),
        metadata=job.metadata,
        task_id=job.task_id,
        shot_index=job.shot_index,
        root_job_id=job.root_job_id,
        source_job_id=job.source_job_id,
        source_url=source_address,
        range_start_ms=None if edit is None else edit.range_start_ms,
        range_end_ms=None if edit is None else edit.range_end_ms,
        output_url=job.output.url,
        watermark_output_url=job.output.watermark_url,
        error_message=job.error_message,
        duration_ms=job.output.duration_ms,
        clip_stage=_clip_stage(job),
        sentences=None if job.output.sentences is None else list(job.output.sentences),
        dubbed_lines=None if job.output.dubbed_lines is None else list(job.output.dubbed_lines),
        created_at=job.created_at,
        finished_at=job.finished_at,
    )


def _clip_stage(job: GenerationJob) -> ClipStage | None:
    if job.status != STATUS_SUBMITTING:
        return None
    request = job.request
    prepared_locally = (
        job.operation == OPERATION_COMPOSE
        or isinstance(request, VideoTransitionRequest)
        or (isinstance(request, VideoEditRequest) and bool(request.reference_video_urls))
    )
    if not prepared_locally:
        return None
    return next((stage for stage in CLIP_STAGES if stage == job.provider_status), None)


class VideoSubmitOut(SnakeModel):
    """视频提交的回执，照上游：只有任务号。这里的 ``task_id`` 是我们这条生成记录的 id。"""

    task_id: uuid.UUID


class VideoTaskResult(SnakeModel):
    output_url: str
    watermark_output_url: str


class VideoTaskError(SnakeModel):
    code: str
    message: str


VideoTaskStatus = Literal["queued", "running", "succeeded", "failed"]

_TASK_STATUS: Final[Mapping[GenerationStatus, VideoTaskStatus]] = {
    STATUS_PENDING: "queued",
    STATUS_SUBMITTING: "running",
    STATUS_SUBMITTED: "running",
    STATUS_COMPLETED: "succeeded",
    STATUS_FAILED: "failed",
}


class VideoTaskOut(SnakeModel):
    """视频任务快照，照上游任务查询的形状。"""

    task_id: uuid.UUID
    type: Literal["video"] = "video"
    status: VideoTaskStatus
    result: VideoTaskResult | None = None
    error: VideoTaskError | None = None
    created_at: datetime


def video_task_out(job: GenerationJob) -> VideoTaskOut:
    status = _TASK_STATUS[job.status]
    result = None
    error = None
    if status == "succeeded":
        if job.output.url is None or job.output.watermark_url is None:
            raise RuntimeError(f"视频记录 {job.id} 已完成却缺结果地址")
        result = VideoTaskResult(
            output_url=job.output.url, watermark_output_url=job.output.watermark_url
        )
    if status == "failed":
        if job.error_code is None or job.error_message is None:
            raise RuntimeError(f"视频记录 {job.id} 已失败却没有错误信息")
        error = VideoTaskError(code=job.error_code, message=job.error_message)
    return VideoTaskOut(
        task_id=job.id, status=status, result=result, error=error, created_at=job.created_at
    )


class ClipEditDurationOut(CamelModel):
    """片段编辑接受的实际参考视频时长范围，单位秒。"""

    min_seconds: int
    max_seconds: int


class ClipImageDurationOut(CamelModel):
    """图生片段的输出时长范围，按整秒选择。"""

    min_seconds: int
    max_seconds: int
    default_seconds: int


class VideoClipModelOut(CamelModel):
    """视频编辑页可以使用的模型；edit 为空表示只支持图生。"""

    id: str
    max_reference_images: int
    image: ClipImageDurationOut
    edit: ClipEditDurationOut | None


class VideoModelsOut(CamelModel):
    """调用者所在组能用的视频模型及片段入口已接入的模型能力。所在组还没有分配视频模型时 ``items``
    为空、``default`` 为 ``null``。``draftModels`` 为其中支持样片的模型列表，未开通样片功能时为空。"""

    default: str | None
    items: list[str]
    clip_models: list[VideoClipModelOut]
    draft_models: list[str]


class VideoModelGroupOut(CamelModel):
    """一个组生效的视频模型分配：库里保存的与当前配置取交集。``group`` 为 ``default`` 表示未分组用户。

    ``models`` 只含仍接入的模型、按配置顺序；``defaultModel`` 不在 ``models`` 中时为 ``null``，此时这组
    不能出片；``enhanceModel`` 不在接入的视频超分模型中（或视频超分没开通）时为 ``null``。
    """

    group: str
    models: list[str]
    default_model: str | None
    enhance_model: str | None


class VideoModelGroupsOut(CamelModel):
    """接入的出片模型与视频超分模型（视频超分没开通时为空），以及各组生效的分配（``default`` 在前）。"""

    models: list[str]
    enhance_models: list[str]
    groups: list[VideoModelGroupOut]


class VideoModelGroupIn(CamelModel):
    """一个组能用的出片模型、默认模型与视频超分模型。

    ``models`` 须为接入的出片模型且不重复；有模型时 ``defaultModel`` 必填且是其中之一，一个都不选时
    ``defaultModel`` 须为 ``null``（这组不能出片）。``enhanceModel`` 为 ``null`` 或接入的视频超分模型，
    视频超分没开通时须为 ``null``。
    """

    models: list[str]
    default_model: str | None
    enhance_model: str | None


class ImageModelOut(CamelModel):
    """一家图片模型对外声明的能力。调用方照它决定能填什么，受理层照同一份声明拦。"""

    model: str
    label: str
    aspect_ratios: tuple[str, ...]
    resolutions: tuple[str, ...]
    channels: tuple[str, ...]


class ImageModelsOut(CamelModel):
    default: str

    items: list[ImageModelOut]


class GenerationEnvelope(CamelModel):
    generation: GenerationOut


class VideoEnhanceTierOut(CamelModel):
    """视频超分的一档：清晰度与这一档最近的一条超分记录（谁提的都算），还没有为空。"""

    resolution: VideoEnhanceResolution
    job: GenerationOut | None
    mine: bool


class VideoEnhancementsOut(CamelModel):
    """一条视频能做的视频超分各档。

    ``fps`` 为配置的插帧帧率，没配置或视频超分没开通时为 ``null``。"""

    tiers: list[VideoEnhanceTierOut]
    fps: int | None


class GenerationsPageOut(CamelModel):
    items: list[GenerationOut]


__all__ = [
    "CLIP_FETCHING",
    "CLIP_PROCESSING",
    "CLIP_UPLOADING",
    "COLUMN_FIELDS",
    "DRAFT_JOB_FIELD",
    "DRAFT_OPTION",
    "DRAFT_TASK_FIELD",
    "IMAGE_MAX_REFERENCES",
    "KIND_AUDIO",
    "KIND_DUBBING",
    "KIND_IMAGE",
    "KIND_SPEECH",
    "KIND_SUBTITLE",
    "KIND_VIDEO",
    "KIND_WHOLE_FILM",
    "MAX_COMPOSE_SEGMENTS",
    "MAX_DUBBING_LINES",
    "MAX_DUBBING_LINE_CHARS",
    "MAX_DUBBING_TOTAL_CHARS",
    "MAX_METADATA_CHARS",
    "MAX_MODEL_CHARS",
    "MAX_MUSIC_PROMPT_CHARS",
    "MAX_PROMPT_CHARS",
    "MAX_REFERENCE_URLS",
    "MAX_URL_CHARS",
    "MAX_USER_NAME_CHARS",
    "NOT_FORWARDED_FIELDS",
    "OPERATION_COMPOSE",
    "OPERATION_CUT",
    "OPERATION_ENHANCE",
    "OPERATION_GENERATE",
    "OPERATION_RENDER",
    "OPERATION_TRIAL",
    "READ_BACK_CONTEXT",
    "RECORD_ONLY_FIELDS",
    "STATUS_COMPLETED",
    "STATUS_FAILED",
    "STATUS_PENDING",
    "STATUS_SUBMITTED",
    "STATUS_SUBMITTING",
    "TRANSITION_FIELDS",
    "TRANSITION_LEFT_FIELD",
    "CamelModel",
    "ClipEditDurationOut",
    "ClipImageDurationOut",
    "ClipStage",
    "ComposeSegment",
    "ComposeSegmentIn",
    "DownloadUrl",
    "DubbedLine",
    "DubbingIn",
    "DubbingLine",
    "DubbingOriginalReference",
    "DubbingReference",
    "DubbingReferenceIn",
    "DubbingRequest",
    "DubbingSpeechSpan",
    "DubbingUploadReference",
    "DubbingUploadReferenceIn",
    "DubbingVoiceReference",
    "DubbingVoiceReferenceIn",
    "GenerationEnvelope",
    "GenerationKind",
    "GenerationOperation",
    "GenerationOut",
    "GenerationStatus",
    "GenerationsPageOut",
    "ImageGenerationIn",
    "ImageModelOut",
    "ImageModelsOut",
    "Metadata",
    "MusicIn",
    "MusicRequest",
    "SnakeModel",
    "SpeechIn",
    "SpeechRequest",
    "SubtitleIn",
    "SubtitleRequest",
    "SubtitleSentence",
    "SubtitleWord",
    "TransitionMode",
    "UserName",
    "VideoClipModelOut",
    "VideoComposeIn",
    "VideoComposeRequest",
    "VideoDraftCompletionIn",
    "VideoDraftCompletionRequest",
    "VideoEditIn",
    "VideoEditRequest",
    "VideoEnhanceIn",
    "VideoEnhanceRequest",
    "VideoEnhanceResolution",
    "VideoEnhanceTierOut",
    "VideoEnhancementsOut",
    "VideoGenerationIn",
    "VideoModelGroupIn",
    "VideoModelGroupOut",
    "VideoModelGroupsOut",
    "VideoModelsOut",
    "VideoShotIn",
    "VideoShotTimelineItemIn",
    "VideoSubmitOut",
    "VideoTaskError",
    "VideoTaskOut",
    "VideoTaskResult",
    "VideoTaskStatus",
    "VideoTransitionIn",
    "VideoTransitionRequest",
    "VideoTrialRequest",
    "WholeFilmAudioSource",
    "WholeFilmAudioSourceKind",
    "WholeFilmRequest",
    "WholeFilmVideoSource",
    "generation_out",
    "nonblank",
    "request_to_payload",
    "video_task_out",
]
