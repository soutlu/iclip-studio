from __future__ import annotations

import os
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any, Final, Literal
from urllib.parse import urlsplit

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)
from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
    YamlConfigSettingsSource,
)

from iclip.common.generation_vocab import VideoEnhanceResolution
from iclip.common.urls import is_http_origin

_MIN_SECRET_LENGTH = 32

RequiredEnv = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]

NonEmptyText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]

_MODEL_GROUP_NAME: Final = re.compile(r"^[a-z][a-z0-9_]*$")

_DEFAULT_MODEL_GROUP: Final = "default"

PRODUCT_CATALOG_DATABASE_URL_ENV: Final = "PRODUCT_CATALOG_DATABASE_URL"

_MOVED_TO_CONFIG: Final[Mapping[str, str]] = {
    "SSO_BASE_URL": "sso.base_url",
    "SSO_REDIRECT_URL": "sso.redirect_url",
    "PMS_BASE_URL": "sso.pms_base_url",
    "ROOT_EMAIL": "sso.root_email",
    "SSO_OAUTH_NAME": "sso.oauth_name",
    "OSS_BUCKET": "object_store.bucket",
    "OSS_ENDPOINT": "object_store.endpoint",
    "OSS_PUBLIC_URL_BASE": "object_store.public_url_base",
    "OSS_INTERNAL_ENDPOINT": "object_store.internal_endpoint",
    "VIDEO_SUBMIT_URL": "media_generation.video.submit_url",
    "VIDEO_STATUS_BASE_URL": "media_generation.video.status_base_url",
    "VIDEO_ENHANCE_SUBMIT_URL": "media_generation.video.enhance.submit_url",
    "IMAGE_API_BASE": "media_generation.image.api_base",
    "FINAL_CUT_RENDER_URL": "final_cut.render_url",
    "FINAL_CUT_PREVIEW_ORIGIN": "final_cut.preview_origin",
    "RUNTIME_URL": "runtime.url",
}

_MOVED_TO_RUNTIME: Final[Mapping[str, str]] = {
    "agent_runs": "agent_runs",
    "conversations": "compaction（原 conversations.compaction）",
}

_RETIRED_SECTIONS: Final[Mapping[str, str]] = {
    "video": "视频理解已由运行时固定注册，模型固化在代码中，凭证复用管理后台的火山方舟供应商",
}


class ConfigSection(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")


class EnvSettings(BaseSettings):
    model_config = SettingsConfigDict(frozen=True, extra="ignore", hide_input_in_errors=True)


class CoreEnv(EnvSettings):
    database_url: RequiredEnv = Field(validation_alias="DATABASE_URL")
    auth_secret: RequiredEnv = Field(validation_alias="AUTH_SECRET")

    @field_validator("database_url")
    @classmethod
    def _must_be_asyncpg(cls, value: str) -> str:
        if not value.startswith("postgresql+asyncpg://"):
            raise ValueError("必须是 postgresql+asyncpg:// 连接串")
        return value

    @field_validator("auth_secret")
    @classmethod
    def _long_enough(cls, value: str) -> str:
        if len(value) < _MIN_SECRET_LENGTH:
            raise ValueError(f"长度必须 ≥ {_MIN_SECRET_LENGTH} 字符")
        return value


class ObjectStoreKeysEnv(EnvSettings):
    access_key_id: RequiredEnv = Field(validation_alias="OSS_ACCESS_KEY_ID")
    access_key_secret: RequiredEnv = Field(validation_alias="OSS_ACCESS_KEY_SECRET")


class ProductCatalogEnv(EnvSettings):
    database_url: RequiredEnv = Field(validation_alias=PRODUCT_CATALOG_DATABASE_URL_ENV)


class BufferEnv(EnvSettings):
    api_key: RequiredEnv = Field(validation_alias="BUFFER_API_KEY")


class TikHubEnv(EnvSettings):
    api_key: RequiredEnv = Field(validation_alias="TIKHUB_API_KEY")


class FeishuFeedbackEnv(EnvSettings):
    webhook_url: RequiredEnv = Field(validation_alias="FEISHU_FEEDBACK_WEBHOOK_URL")
    secret: RequiredEnv = Field(validation_alias="FEISHU_FEEDBACK_SECRET")


class RuntimeInternalEnv(EnvSettings):
    token: RequiredEnv = Field(validation_alias="RUNTIME_INTERNAL_TOKEN")

    @field_validator("token")
    @classmethod
    def _long_enough(cls, value: str) -> str:
        if len(value) < _MIN_SECRET_LENGTH:
            raise ValueError(f"长度必须 ≥ {_MIN_SECRET_LENGTH} 字符")
        return value


class VideoApiKeyEnv(EnvSettings):
    api_key: RequiredEnv = Field(validation_alias="VIDEO_API_KEY")


class RuntimeAppKeyEnv(EnvSettings):
    app_key: RequiredEnv = Field(validation_alias="RUNTIME_APP_KEY")

    @field_validator("app_key")
    @classmethod
    def _long_enough(cls, value: str) -> str:
        if len(value) < _MIN_SECRET_LENGTH:
            raise ValueError(f"长度必须 ≥ {_MIN_SECRET_LENGTH} 字符")
        return value


def _http_address(value: str, where: str) -> str:
    parts = urlsplit(value)
    if parts.scheme not in {"http", "https"} or not parts.netloc:
        raise ValueError(f"{where} 必须是 http:// 或 https:// 地址")
    return value.rstrip("/")


class AppSection(ConfigSection):
    name: str


class DbSection(ConfigSection):
    db_schema: str = Field("iclip", alias="schema")

    model_config = ConfigDict(frozen=True, extra="forbid", populate_by_name=True)

    @field_validator("db_schema")
    @classmethod
    def _schema_is_safe(cls, value: str) -> str:
        if not value.isidentifier():
            raise ValueError("schema 必须是合法标识符")
        return value


class SecuritySection(ConfigSection):
    session_lifetime_seconds: int = 604800
    cookie_secure: bool = False
    cors_allow_origins: tuple[str, ...] = ()

    @field_validator("cors_allow_origins")
    @classmethod
    def _no_wildcard(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        if "*" in value:
            raise ValueError('cors_allow_origins 禁止 "*"，必须列出精确 origin')
        return value


class SsoSection(ConfigSection):
    app_name: str
    base_url: NonEmptyText
    redirect_url: NonEmptyText
    pms_base_url: NonEmptyText | None = None
    root_email: NonEmptyText | None = None
    oauth_name: NonEmptyText = "sso"


class ObjectStoreSection(ConfigSection):
    bucket: NonEmptyText
    endpoint: NonEmptyText
    public_url_base: NonEmptyText
    internal_endpoint: NonEmptyText | None = None


def _require_distinct(value: tuple[str, ...], where: str) -> tuple[str, ...]:
    if len(set(value)) != len(value):
        raise ValueError(f"{where} 不能重复")
    return value


class VideoEnhanceSection(ConfigSection):
    """视频超分；``models`` 为接入的全部视频超分模型（网关 model_id），各组用哪个在设置页分配。"""

    submit_url: NonEmptyText
    models: tuple[NonEmptyText, ...] = Field(min_length=1)
    resolutions: tuple[VideoEnhanceResolution, ...] = Field(min_length=1)
    fps: int | None = Field(default=None, ge=15, le=60)

    @field_validator("models")
    @classmethod
    def _distinct_models(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        return _require_distinct(value, "enhance.models")

    @field_validator("resolutions")
    @classmethod
    def _distinct(
        cls, value: tuple[VideoEnhanceResolution, ...]
    ) -> tuple[VideoEnhanceResolution, ...]:
        if len(set(value)) != len(value):
            raise ValueError("enhance.resolutions 不能重复")
        return value


class VideoGenerationSection(ConfigSection):
    """``allowed_models`` 为接入的全部出片模型（网关 model_id），各组能用哪些、默认哪个在设置页分配。"""

    submit_url: NonEmptyText
    status_base_url: NonEmptyText
    allowed_models: tuple[NonEmptyText, ...] = Field(min_length=1)
    enhance: VideoEnhanceSection | None = None
    draft_complete_url: NonEmptyText | None = None

    @field_validator("allowed_models")
    @classmethod
    def _distinct_models(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        return _require_distinct(value, "video.allowed_models")


class ImageModelSection(ConfigSection):
    route: str = Field(min_length=1)
    concurrency: int = Field(gt=0)
    text_to_image_task: str | None = Field(default=None, min_length=1)
    image_edit_task: str | None = Field(default=None, min_length=1)


class ImageGenerationSection(ConfigSection):
    api_base: NonEmptyText
    env: Literal["prod", "uat", "test"]
    text_to_image_task: str = Field(min_length=1)
    image_edit_task: str = Field(min_length=1)
    default: str
    models: dict[str, ImageModelSection] = Field(min_length=1)

    @model_validator(mode="after")
    def _default_is_declared(self) -> ImageGenerationSection:
        if self.default not in self.models:
            raise ValueError("image.default 必须包含在 image.models 的键集合中")
        return self


class QwenServiceSection(ConfigSection):
    url: str = Field(min_length=1)
    concurrency: int = Field(gt=0)
    timeout_seconds: float = Field(gt=0)


class SubtitleSection(QwenServiceSection):
    concurrency: int = Field(default=4, gt=0)
    timeout_seconds: float = Field(default=120.0, gt=0)


class MusicSection(QwenServiceSection):
    concurrency: int = Field(default=2, gt=0)
    timeout_seconds: float = Field(default=300.0, gt=0)


class SpeechSection(QwenServiceSection):
    concurrency: int = Field(default=2, gt=0)
    timeout_seconds: float = Field(default=120.0, gt=0)


class MediaGenerationSection(ConfigSection):
    video: VideoGenerationSection
    image: ImageGenerationSection
    poll_interval_seconds: int = Field(default=5, ge=1)
    job_timeout_seconds: int = Field(default=3600, ge=1)
    compose_concurrency: int | None = Field(default=None, ge=1)
    subtitle: SubtitleSection | None = None
    music: MusicSection | None = None
    speech: SpeechSection | None = None


class ModelGroupSection(ConfigSection):
    """单个配置组的字幕识别、配乐与配音密钥；用户所属配置组由 root 在管理后台分配并持久化至数据库。

    各密钥字段仅声明对应的环境变量名。``default`` 为保留组名，供未分组用户使用，不可分配给用户；
    开通字幕识别、配乐或配音中任一项时必填。
    """

    subtitle_api_key_env: NonEmptyText | None = None
    music_api_key_env: NonEmptyText | None = None
    speech_api_key_env: NonEmptyText | None = None


class IclipStudioSection(ConfigSection):
    breakdown_concurrency: int | None = Field(default=None, ge=1)


class ShotVideoSection(ConfigSection):
    pass


class ProductCatalogSection(ConfigSection):
    pass


class CatalogImagesSection(ConfigSection):
    """按款号查商品图的接口地址（完整地址，不带查询参数）；``image_origins`` 是商品图实际所在的源，
    MCP 卡片按它放行商品图的加载。"""

    url: NonEmptyText
    image_origins: tuple[str, ...] = ()

    @field_validator("url")
    @classmethod
    def _url_is_http(cls, value: str) -> str:
        return _http_address(value, "catalog_images.url")

    @field_validator("image_origins")
    @classmethod
    def _bare_origins(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        origins = tuple(origin.strip().removesuffix("/") for origin in value)
        if not all(is_http_origin(origin) for origin in origins):
            raise ValueError(
                "catalog_images.image_origins 每项须是 http(s)://主机[:端口]，不带路径"
            )
        return _require_distinct(origins, "catalog_images.image_origins")


class CatalogStyleSection(ConfigSection):
    """按款号查品牌与 CT 的接口地址（完整地址，不带查询参数）。"""

    url: NonEmptyText

    @field_validator("url")
    @classmethod
    def _url_is_http(cls, value: str) -> str:
        return _http_address(value, "catalog_style.url")


class BufferSection(ConfigSection):
    """配置此段即经 Buffer 把交付视频发布到 TikTok（另须配置对象存储）并每小时读取已发布帖子的数据；
    密钥取自环境变量 ``BUFFER_API_KEY``，``organization_id`` 是 Buffer 的组织 id。"""

    organization_id: NonEmptyText


class TikHubSection(ConfigSection):
    """配置此段即经 TikHub 把需求单参考链接里的 TikTok、Instagram 视频转存到对象存储（另须配置对象存储）；
    密钥取自环境变量 ``TIKHUB_API_KEY``。"""


class FeishuFeedbackSection(ConfigSection):
    """配置此段即把对话里的问题反馈推送到飞书群；Webhook 地址与签名密钥取自环境变量
    ``FEISHU_FEEDBACK_WEBHOOK_URL``、``FEISHU_FEEDBACK_SECRET``。"""


class FinalCutSection(ConfigSection):
    render_url: NonEmptyText | None = None
    preview_origin: NonEmptyText | None = None

    @field_validator("render_url")
    @classmethod
    def _render_url_is_http(cls, value: str | None) -> str | None:
        return None if value is None else _http_address(value, "final_cut.render_url")

    @field_validator("preview_origin")
    @classmethod
    def _preview_origin_is_bare(cls, value: str | None) -> str | None:
        if value is None:
            return None
        origin = value.removesuffix("/")
        if not is_http_origin(origin):
            raise ValueError("final_cut.preview_origin 必须是 http(s)://主机[:端口]，不带路径")
        return origin


class RuntimeServiceSection(ConfigSection):
    url: NonEmptyText

    @field_validator("url")
    @classmethod
    def _url_is_http(cls, value: str) -> str:
        return _http_address(value, "runtime.url")


class OpsSection(ConfigSection):
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"
    log_format: Literal["console", "json"] = "console"


class RuntimeConfig(BaseSettings):
    model_config = SettingsConfigDict(frozen=True, extra="forbid")

    app: AppSection
    db: DbSection
    security: SecuritySection
    sso: SsoSection | None = None
    object_store: ObjectStoreSection | None = None
    media_generation: MediaGenerationSection | None = None
    shot_video: ShotVideoSection | None = None
    iclip_studio: IclipStudioSection | None = None
    product_catalog: ProductCatalogSection | None = None
    catalog_images: CatalogImagesSection | None = None
    catalog_style: CatalogStyleSection | None = None
    buffer: BufferSection | None = None
    tikhub: TikHubSection | None = None
    feishu_feedback: FeishuFeedbackSection | None = None
    final_cut: FinalCutSection = FinalCutSection()
    model_groups: dict[str, ModelGroupSection] | None = None
    runtime: RuntimeServiceSection
    ops: OpsSection = OpsSection()

    @field_validator("model_groups")
    @classmethod
    def _model_groups_well_formed(
        cls, value: dict[str, ModelGroupSection] | None
    ) -> dict[str, ModelGroupSection] | None:
        if value is None:
            return value
        for name in value:
            if _MODEL_GROUP_NAME.fullmatch(name) is None:
                raise ValueError(
                    f"model_groups 的组名 {name!r} 格式无效：须以小写字母开头，仅允许小写字母、数字和下划线"
                )
        return value

    @model_validator(mode="before")
    @classmethod
    def _no_sections_moved_to_the_runtime(cls, data: Any) -> Any:
        if not isinstance(data, Mapping):
            return data
        sections: Mapping[str, Any] = data
        for name, moved_to in _MOVED_TO_RUNTIME.items():
            if name in sections:
                raise ValueError(
                    f"{name} 配置段已迁移至运行时配置文件（configs/runtime.yaml 的 {moved_to}），"
                    "请将其从后端配置文件中移除"
                )
        for name, why in _RETIRED_SECTIONS.items():
            if name in sections:
                raise ValueError(f"{name} 配置段已废弃（{why}），请将其从后端配置文件中移除")
        shot_video = sections.get("shot_video")
        if isinstance(shot_video, Mapping) and shot_video:
            raise ValueError(
                "shot_video 配置段的出图重试策略已迁移至运行时配置文件（configs/runtime.yaml 的 "
                "plugins.config.shot_video），后端配置请仅保留 shot_video: {}"
            )
        return data

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        return (init_settings,)


def load_runtime_config(path: Path) -> RuntimeConfig:
    if not path.is_file():
        raise FileNotFoundError(f"配置文件不存在: {path}")
    source = YamlConfigSettingsSource(RuntimeConfig, yaml_file=path)
    data = source()
    if not data:
        raise ValueError(f"配置文件为空或不是 mapping: {path}")
    return RuntimeConfig(**data)


@dataclass(frozen=True, slots=True)
class ResolvedSecurity:
    secret: str
    lifetime_seconds: int
    cookie_secure: bool
    cors_allow_origins: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class ResolvedSso:
    base_url: str
    app_name: str
    redirect_url: str
    pms_base_url: str | None
    root_email: str | None
    oauth_name: str


@dataclass(frozen=True, slots=True)
class ResolvedObjectStore:
    bucket: str
    endpoint: str
    access_key_id: str
    access_key_secret: str
    public_url_base: str
    internal_endpoint: str | None


@dataclass(frozen=True, slots=True)
class ResolvedImageModel:
    name: str
    api_base: str
    concurrency: int
    text_to_image_task: str | None = None
    image_edit_task: str | None = None


@dataclass(frozen=True, slots=True)
class ResolvedQwenService:
    url: str
    concurrency: int
    timeout_seconds: float


@dataclass(frozen=True, slots=True)
class ResolvedVideoEnhance:
    submit_url: str
    models: tuple[str, ...]
    resolutions: tuple[VideoEnhanceResolution, ...]
    fps: int | None


@dataclass(frozen=True, slots=True)
class ResolvedMediaModelGroup:
    """配置组的字幕识别、配乐与配音密钥；对应功能未启用时为 ``None``。"""

    name: str
    subtitle_api_key: str | None
    music_api_key: str | None
    speech_api_key: str | None


@dataclass(frozen=True, slots=True)
class ResolvedMediaGeneration:
    video_submit_url: str
    video_status_base_url: str
    video_api_key: str
    """视频网关密钥，出片、编辑、衔接、样片转出与视频超分共用。"""
    video_allowed_models: tuple[str, ...]
    """接入的全部出片模型（网关 model_id），按配置顺序排列。"""
    video_enhance: ResolvedVideoEnhance | None
    video_draft_complete_url: str | None
    image_models: tuple[ResolvedImageModel, ...]
    image_default_model: str
    image_env: str
    image_text_to_image_task: str
    image_edit_task: str
    poll_interval_seconds: int
    job_timeout_seconds: int
    compose_concurrency: int | None
    subtitle: ResolvedQwenService | None
    music: ResolvedQwenService | None
    speech: ResolvedQwenService | None
    default_model_group: ResolvedMediaModelGroup
    """``model_groups.default``：未分组用户使用的密钥；配置未写该组时各密钥为 ``None``。"""
    model_groups: tuple[ResolvedMediaModelGroup, ...]
    """其余配置组，按配置文件中的声明顺序排列。"""


@dataclass(frozen=True, slots=True)
class ResolvedIclipStudio:
    breakdown_concurrency: int | None


@dataclass(frozen=True, slots=True)
class ResolvedProductCatalog:
    database_url: str


@dataclass(frozen=True, slots=True)
class ResolvedCatalogImages:
    url: str
    image_origins: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class ResolvedCatalogStyle:
    url: str


@dataclass(frozen=True, slots=True)
class ResolvedBuffer:
    api_key: str
    organization_id: str


@dataclass(frozen=True, slots=True)
class ResolvedTikHub:
    api_key: str


@dataclass(frozen=True, slots=True)
class ResolvedFeishuFeedback:
    webhook_url: str
    secret: str


@dataclass(frozen=True, slots=True)
class ResolvedFinalCutRender:
    url: str


@dataclass(frozen=True, slots=True)
class ResolvedRuntimeService:
    url: str
    app_key: str


@dataclass(frozen=True, slots=True)
class ResolvedSettings:
    app_name: str
    database_url: str
    db_schema: str
    security: ResolvedSecurity
    sso: ResolvedSso | None
    object_store: ResolvedObjectStore | None
    media_generation: ResolvedMediaGeneration | None
    model_groups: tuple[str, ...]
    """部署配置中可分配给用户的配置组名（不含保留组 ``default``），按配置顺序排列。"""
    shot_video: bool
    iclip_studio: ResolvedIclipStudio | None
    product_catalog: ResolvedProductCatalog | None
    catalog_images: ResolvedCatalogImages | None
    catalog_style: ResolvedCatalogStyle | None
    buffer: ResolvedBuffer | None
    tikhub: ResolvedTikHub | None
    feishu_feedback: ResolvedFeishuFeedback | None
    final_cut_render: ResolvedFinalCutRender | None
    final_cut_preview_origin: str | None
    runtime_internal_token: str
    runtime_service: ResolvedRuntimeService
    log_level: str
    log_format: Literal["console", "json"]

    @property
    def shot_tools_missing(self) -> tuple[str, ...]:
        if not self.shot_video:
            return ()
        return tuple(
            name
            for name, present in (
                ("media_generation", self.media_generation is not None),
                ("object_store", self.object_store is not None),
            )
            if not present
        )

    @property
    def shot_tools_enabled(self) -> bool:
        return self.shot_video and not self.shot_tools_missing

    @property
    def ffmpeg_required(self) -> bool:
        return (
            self.shot_tools_enabled
            or self.media_generation is not None
            or self.iclip_studio is not None
        )


def _from_env[EnvT: EnvSettings](cls: type[EnvT]) -> EnvT:
    return cls()


def _env_has_value(env_name: str) -> bool:
    return bool(os.environ.get(env_name, "").strip())


def _reject_moved_env() -> None:
    left = [
        f"环境变量 {name} 已迁移至 config.yaml 的 {path}，请将其从 .env 中移除"
        for name, path in _MOVED_TO_CONFIG.items()
        if _env_has_value(name)
    ]
    if left:
        raise RuntimeError("\n".join(left))


def _resolve_sso(section: SsoSection | None) -> ResolvedSso | None:
    if section is None:
        return None
    return ResolvedSso(
        base_url=section.base_url,
        app_name=section.app_name,
        redirect_url=section.redirect_url,
        pms_base_url=section.pms_base_url,
        root_email=section.root_email,
        oauth_name=section.oauth_name,
    )


def _resolve_object_store(section: ObjectStoreSection | None) -> ResolvedObjectStore | None:
    if section is None:
        return None
    keys = _from_env(ObjectStoreKeysEnv)
    return ResolvedObjectStore(
        bucket=section.bucket,
        endpoint=section.endpoint,
        access_key_id=keys.access_key_id,
        access_key_secret=keys.access_key_secret,
        public_url_base=section.public_url_base,
        internal_endpoint=section.internal_endpoint,
    )


def _resolve_media_generation(
    section: MediaGenerationSection | None,
    *,
    object_store_on: bool,
    model_groups: Mapping[str, ModelGroupSection],
) -> ResolvedMediaGeneration | None:
    if section is None:
        return None
    if not object_store_on:
        raise RuntimeError(
            "已配置 media_generation 段但缺失 object_store 段：图片生成结果须转存为本系统公开"
            "对象，避免落库上游短期失效的签名地址。请补充 object_store 配置段"
        )
    subtitle = _resolve_qwen_service(section.subtitle)
    music = _resolve_qwen_service(section.music)
    speech = _resolve_qwen_service(section.speech)
    keyed = subtitle is not None or music is not None or speech is not None
    if keyed and _DEFAULT_MODEL_GROUP not in model_groups:
        raise RuntimeError(
            f"model_groups 中缺少 {_DEFAULT_MODEL_GROUP}：已开通字幕识别、配乐或配音，未分组用户依赖"
            "该组的密钥，请补充该配置组"
        )
    groups = {
        name: _resolve_media_model_group(
            name,
            group,
            subtitle_on=subtitle is not None,
            music_on=music is not None,
            speech_on=speech is not None,
        )
        for name, group in model_groups.items()
    }
    default = groups.pop(_DEFAULT_MODEL_GROUP, None) or ResolvedMediaModelGroup(
        name=_DEFAULT_MODEL_GROUP, subtitle_api_key=None, music_api_key=None, speech_api_key=None
    )
    return ResolvedMediaGeneration(
        video_submit_url=section.video.submit_url,
        video_status_base_url=section.video.status_base_url,
        video_api_key=_from_env(VideoApiKeyEnv).api_key,
        video_allowed_models=section.video.allowed_models,
        video_enhance=_resolve_video_enhance(section.video.enhance),
        video_draft_complete_url=section.video.draft_complete_url,
        image_models=tuple(
            ResolvedImageModel(
                name=name,
                api_base=f"{section.image.api_base.rstrip('/')}/{model.route.strip('/')}",
                concurrency=model.concurrency,
                text_to_image_task=model.text_to_image_task,
                image_edit_task=model.image_edit_task,
            )
            for name, model in section.image.models.items()
        ),
        image_default_model=section.image.default,
        image_env=section.image.env,
        image_text_to_image_task=section.image.text_to_image_task,
        image_edit_task=section.image.image_edit_task,
        poll_interval_seconds=section.poll_interval_seconds,
        job_timeout_seconds=section.job_timeout_seconds,
        compose_concurrency=section.compose_concurrency,
        subtitle=subtitle,
        music=music,
        speech=speech,
        default_model_group=default,
        model_groups=tuple(groups.values()),
    )


def _resolve_media_model_group(
    name: str,
    group: ModelGroupSection,
    *,
    subtitle_on: bool,
    music_on: bool,
    speech_on: bool,
) -> ResolvedMediaModelGroup:
    where = f"model_groups.{name}"
    return ResolvedMediaModelGroup(
        name=name,
        subtitle_api_key=_group_key(where, "subtitle_api_key_env", group.subtitle_api_key_env)
        if subtitle_on
        else None,
        music_api_key=_group_key(where, "music_api_key_env", group.music_api_key_env)
        if music_on
        else None,
        speech_api_key=_group_key(where, "speech_api_key_env", group.speech_api_key_env)
        if speech_on
        else None,
    )


def _group_key(where: str, field: str, env_name: str | None) -> str:
    if env_name is None:
        raise RuntimeError(
            f"{where}.{field} 未配置：该功能已启用，各配置组均须指定对应的密钥环境变量名"
        )
    value = os.environ.get(env_name, "").strip()
    if not value:
        raise RuntimeError(f"{where}.{field} 指定的环境变量 {env_name} 未设置或为空")
    return value


def _resolve_video_enhance(section: VideoEnhanceSection | None) -> ResolvedVideoEnhance | None:
    if section is None:
        return None
    return ResolvedVideoEnhance(
        submit_url=section.submit_url,
        models=section.models,
        resolutions=section.resolutions,
        fps=section.fps,
    )


def _resolve_qwen_service(section: QwenServiceSection | None) -> ResolvedQwenService | None:
    if section is None:
        return None
    return ResolvedQwenService(
        url=section.url,
        concurrency=section.concurrency,
        timeout_seconds=section.timeout_seconds,
    )


def _resolve_iclip_studio(
    section: IclipStudioSection | None, *, object_store_on: bool
) -> ResolvedIclipStudio | None:
    if section is None:
        return None
    if not object_store_on:
        raise RuntimeError(
            "已配置 iclip_studio 段但缺失 object_store 段：视频拆解要把静音视频和音轨暂存为本系统"
            "公开对象供模型读取。请补充 object_store 配置段"
        )
    return ResolvedIclipStudio(breakdown_concurrency=section.breakdown_concurrency)


def _resolve_product_catalog(
    section: ProductCatalogSection | None,
) -> ResolvedProductCatalog | None:
    if section is None:
        if _env_has_value(PRODUCT_CATALOG_DATABASE_URL_ENV):
            raise RuntimeError(
                f"环境变量 {PRODUCT_CATALOG_DATABASE_URL_ENV} 已设置但 config.yaml 未配置 "
                "product_catalog 段：如需启用产品资料查询请添加 product_catalog: {}，"
                "否则请从 .env 中移除该变量"
            )
        return None
    return ResolvedProductCatalog(database_url=_from_env(ProductCatalogEnv).database_url)


def _resolve_catalog_images(
    section: CatalogImagesSection | None, *, object_store_on: bool
) -> ResolvedCatalogImages | None:
    if section is None:
        return None
    if not object_store_on:
        raise RuntimeError(
            "已配置 catalog_images 段但缺失 object_store 段：选中的商品图要转存为本系统公开对象。"
            "请补充 object_store 配置段"
        )
    return ResolvedCatalogImages(url=section.url, image_origins=section.image_origins)


def _resolve_final_cut_render(
    render_url: str | None, *, object_store_on: bool, media_generation_on: bool
) -> ResolvedFinalCutRender | None:
    if render_url is None:
        return None
    missing: list[str] = []
    if not object_store_on:
        missing.append("object_store 段")
    if not media_generation_on:
        missing.append("media_generation 段")
    if missing:
        raise RuntimeError(
            f"已配置 final_cut.render_url 但缺失{'与'.join(missing)}：每次成片导出需作为生成记录"
            "经由生成队列提交至渲染服务，并将成片上传至对象存储。请补充相关配置段"
        )
    return ResolvedFinalCutRender(url=render_url)


def _resolve_feishu_feedback() -> ResolvedFeishuFeedback:
    env = _from_env(FeishuFeedbackEnv)
    return ResolvedFeishuFeedback(webhook_url=env.webhook_url, secret=env.secret)


def resolve_settings(config: RuntimeConfig) -> ResolvedSettings:
    _reject_moved_env()
    core = _from_env(CoreEnv)
    object_store = _resolve_object_store(config.object_store)
    model_groups = config.model_groups or {}
    media_generation = _resolve_media_generation(
        config.media_generation,
        object_store_on=object_store is not None,
        model_groups=model_groups,
    )
    return ResolvedSettings(
        app_name=config.app.name,
        database_url=core.database_url,
        db_schema=config.db.db_schema,
        security=ResolvedSecurity(
            secret=core.auth_secret,
            lifetime_seconds=config.security.session_lifetime_seconds,
            cookie_secure=config.security.cookie_secure,
            cors_allow_origins=config.security.cors_allow_origins,
        ),
        sso=_resolve_sso(config.sso),
        object_store=object_store,
        media_generation=media_generation,
        model_groups=tuple(name for name in model_groups if name != _DEFAULT_MODEL_GROUP),
        shot_video=config.shot_video is not None,
        iclip_studio=_resolve_iclip_studio(
            config.iclip_studio, object_store_on=object_store is not None
        ),
        product_catalog=_resolve_product_catalog(config.product_catalog),
        catalog_images=_resolve_catalog_images(
            config.catalog_images, object_store_on=object_store is not None
        ),
        catalog_style=None
        if config.catalog_style is None
        else ResolvedCatalogStyle(url=config.catalog_style.url),
        buffer=None
        if config.buffer is None
        else ResolvedBuffer(
            api_key=_from_env(BufferEnv).api_key, organization_id=config.buffer.organization_id
        ),
        tikhub=None
        if config.tikhub is None
        else ResolvedTikHub(api_key=_from_env(TikHubEnv).api_key),
        feishu_feedback=None if config.feishu_feedback is None else _resolve_feishu_feedback(),
        final_cut_render=_resolve_final_cut_render(
            config.final_cut.render_url,
            object_store_on=object_store is not None,
            media_generation_on=media_generation is not None,
        ),
        final_cut_preview_origin=config.final_cut.preview_origin,
        runtime_internal_token=_from_env(RuntimeInternalEnv).token,
        runtime_service=ResolvedRuntimeService(
            url=config.runtime.url, app_key=_from_env(RuntimeAppKeyEnv).app_key
        ),
        log_level=config.ops.log_level,
        log_format=config.ops.log_format,
    )
