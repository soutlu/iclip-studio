from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator, Callable, Collection, Mapping, Sequence
from contextlib import asynccontextmanager, nullcontext
from pathlib import Path
from typing import Final
from urllib.parse import urlsplit

import httpx
import procrastinate
import structlog
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from iclip_video.iclip_studio.film.film import FILM_PATH, RUN_PATH
from iclip_video.shot_document import SHOTS_PATH
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from iclip.app.conversation_film import ConversationFilmAdapter
from iclip.app.conversation_fork import ForkLineageAdapter
from iclip.app.conversation_same_style import (
    SAME_STYLE,
    LibrarySameStyleSource,
    ProductionFilesProbe,
)
from iclip.app.conversation_workspace import (
    ConversationWorkspace,
    validate_film,
    validate_film_run,
    validate_video_shots,
)
from iclip.app.errors import install_error_handlers
from iclip.app.final_cut_translation import build_final_cut_translator
from iclip.app.generation_live import AnnouncingGenerationRepository
from iclip.app.generation_references import GenerationReferenceAssets
from iclip.app.image_generations import GenerationsAdapter
from iclip.app.library_tagging import (
    HitCaseTreatments,
    LibrarySourceText,
    build_library_tagger,
)
from iclip.app.logging import configure_logging
from iclip.app.mcp_dispatch import McpEndpointDispatch
from iclip.app.preview_host import PreviewHostSplit
from iclip.app.prompt_attachments import PromptAttachmentImporter
from iclip.app.publication_videos import PublicationVideoFiles
from iclip.app.reference_breakdown import ReferenceBreakdownsAdapter, build_reference_breakdown
from iclip.app.reference_sources import ProbedAudio, ReferenceMediaSources
from iclip.app.reference_test_video import GenerationTestVideos
from iclip.app.runtime_events import RuntimeEvents
from iclip.app.runtime_internal import (
    RUNTIME_INTERNAL_PREFIX,
    RuntimePluginServices,
    ShotServices,
    TurnNaming,
    create_runtime_internal_router,
)
from iclip.app.runtime_ports import RuntimeServicePorts
from iclip.app.runtime_workspace import RuntimeFiles
from iclip.app.shot_media import CutRecordsAdapter, FrameBoardsAdapter, GridCutsAdapter
from iclip.app.task_delivery_uploads import TaskDeliveryUploads
from iclip.app.task_publications import TaskPublishedDeliveries
from iclip.app.task_reference_videos import (
    InstagramVideos,
    PlatformReferenceVideos,
    TaskReferenceObjects,
    TikTokVideos,
)
from iclip.app.task_style_colors import TaskStyleColors
from iclip.app.whole_film_exports import WholeFilmExportAdapter, final_cut_reader
from iclip.common.errors import NotFound
from iclip.config import (
    ResolvedMediaGeneration,
    ResolvedMediaModelGroup,
    ResolvedObjectStore,
    ResolvedProductCatalog,
    ResolvedQwenService,
    RuntimeConfig,
    resolve_settings,
)
from iclip.domains.agent_config.module import build_agent_config_module
from iclip.domains.agents.transcript_api import (
    GOING_AWAY,
    LiveConnections,
    create_transcript_router,
)
from iclip.domains.audit.module import build_audit_module
from iclip.domains.audit.reports_pg import PgAuditReports
from iclip.domains.audit.runtime_facts import RuntimeStats
from iclip.domains.collections.infra_sql import SqlCollectionRepository
from iclip.domains.collections.module import build_collections_module
from iclip.domains.conversations.final_cut_project import (
    FINAL_CUT_PREVIEW_PREFIX,
    PreviewTokens,
)
from iclip.domains.conversations.final_cut_translation import FinalCutTranslator
from iclip.domains.conversations.infra_sql import (
    SqlAgentPreviewStore,
    SqlConversationRepository,
)
from iclip.domains.conversations.module import build_conversations_module
from iclip.domains.conversations.service import (
    CollectionInfo,
    ConversationActivity,
)
from iclip.domains.feedback.feishu import FeishuApp, FeishuWebhook
from iclip.domains.feedback.infra_sql import SqlFeedbackRepository
from iclip.domains.feedback.module import FeedbackSetup, build_feedback_module
from iclip.domains.generation.infra_sql import SqlGenerationRepository, SqlVideoModelChoiceStore
from iclip.domains.generation.model_groups import ModelGroup, ModelGroups
from iclip.domains.generation.models import InFlightPhase
from iclip.domains.generation.module import (
    DubbingSetup,
    GenerationModule,
    ImageModelConfig,
    QwenServiceConfig,
    build_generation_module,
)
from iclip.domains.generation.ports import (
    ConversationLineage,
    ProgramTakeaways,
    ReferenceAssets,
)
from iclip.domains.generation.queue import GenerationQueueSettings, queue_dsn
from iclip.domains.generation.qwen import QwenEndpoint
from iclip.domains.generation.render import RenderClient, RenderSetup
from iclip.domains.generation.repository import GenerationRepository
from iclip.domains.generation.schemas import KIND_VIDEO
from iclip.domains.generation.service import ClearCompletion, SettledRecords, VideoEnhanceSpec
from iclip.domains.generation.speech import QwenSpeechSynthesizer
from iclip.domains.generation.video import VideoProviderSettings
from iclip.domains.generation.video_model_groups import VideoModelChoiceStore
from iclip.domains.identity.accounts import CookieAuthSettings
from iclip.domains.identity.infra_sql import users_named
from iclip.domains.identity.middleware import (
    PrincipalMiddleware,
    WriteOriginCheck,
    document_session_cookie,
)
from iclip.domains.identity.module import SsoRuntime, build_identity_module
from iclip.domains.identity.pms import PmsUserClient
from iclip.domains.identity.public import (
    ActAs,
    ModelGroupOf,
    Principal,
)
from iclip.domains.identity.sso import SsoVerifier
from iclip.domains.inspirations.infra_sql import PgInspirationVideos
from iclip.domains.inspirations.module import build_inspirations_module
from iclip.domains.inspirations.service import NoStyleDirectory
from iclip.domains.library.module import build_library_module
from iclip.domains.library.reports_pg import PgLibraryReports
from iclip.domains.mcp_endpoint.infra_sql import SqlMcpOAuthStore
from iclip.domains.mcp_endpoint.module import (
    AUTHORIZATION_PATH,
    CONSENT_REQUESTS_PREFIX,
    ENDPOINT_PATHS,
    METADATA_PREFIXES,
    OAUTH_PATHS,
    UI_DIR,
    McpEndpointModule,
    build_mcp_endpoint_module,
)
from iclip.domains.mcp_servers.module import build_mcp_servers_module
from iclip.domains.model_providers.module import build_model_providers_module
from iclip.domains.products.catalog_images import CatalogImageClient
from iclip.domains.products.catalog_pg import PgStyleDirectory
from iclip.domains.products.catalog_style import CatalogStyleClient
from iclip.domains.products.module import build_products_module
from iclip.domains.products.service import (
    CatalogImageService,
    CatalogStyleService,
    StyleSnapshotService,
)
from iclip.domains.publishing.buffer import BufferClient
from iclip.domains.publishing.infra_sql import SqlPublicationRepository, published_delivery_ids
from iclip.domains.publishing.module import PublishingSetup, build_publishing_module
from iclip.domains.publishing.videos import DeliveryVideoFiles
from iclip.domains.references.infra_sql import (
    SqlReferenceAudioStore,
    SqlReferenceLookup,
    SqlReferenceStore,
)
from iclip.domains.references.module import BreakdownSetup, build_references_module
from iclip.domains.references.repository import AudioMeasure, VideoBreakdowns
from iclip.domains.skills.module import build_skills_module
from iclip.domains.tagging.infra_sql import SqlTagStore
from iclip.domains.tagging.module import TaggingSetup, build_tagging_module
from iclip.domains.tagging.repository import Tagger
from iclip.domains.tasks.infra_sql import SqlTaskRepository
from iclip.domains.tasks.module import ReferenceTransferSetup, build_tasks_module
from iclip.domains.tasks.public import (
    ProductFacts,
    ReferenceVideoSource,
    ReferenceVideoStore,
    StyleColors,
    StyleGap,
    TaskBrand,
    TaskCt,
)
from iclip.domains.tracking.infra_sql import SqlTrackingRepository
from iclip.domains.tracking.module import build_tracking_module
from iclip.domains.uploads.infra_sql import SqlUploadRepository
from iclip.domains.uploads.module import UploadsModule, build_uploads_module
from iclip.domains.uploads.service import FetchBytes
from iclip.platform.db.engine import build_engine
from iclip.platform.db.schema import DB_SCHEMA
from iclip.platform.media.codec import MediaCodec, detect_codec
from iclip.platform.media.fetch import MediaDownloads
from iclip.platform.media.process import ffmpeg_available
from iclip.platform.object_store.oss import (
    OssObjectStore,
    OssSettings,
    oss_fetch_url,
    oss_owns_url,
    validate_internal_endpoint,
    validate_public_url_base,
)
from iclip.platform.object_store.store import (
    PublicBucket,
    PublicObjectStore,
    ServerUploadSigner,
)
from iclip.platform.outbound.fetch import TOTAL_TIMEOUT_SECONDS, PublicFetcher
from iclip.platform.outbound.guard import public_client
from iclip.platform.outbound.media_check import UrlProber
from iclip.platform.runtime_api.client import RuntimeClient
from iclip.platform.tikhub.client import TikHubClient

_logger = structlog.stdlib.get_logger(__name__)


def _object_store(
    settings: ResolvedObjectStore | None,
    injected: PublicBucket | None,
) -> tuple[
    PublicBucket | None, Callable[[str], str], Callable[[str], bool], ServerUploadSigner | None
]:
    if injected is not None:
        return injected, _as_is, _never, None
    if settings is None:
        return None, _as_is, _never, None
    oss = OssSettings(
        bucket=settings.bucket,
        endpoint=settings.endpoint,
        access_key_id=settings.access_key_id,
        access_key_secret=settings.access_key_secret,
        public_url_base=validate_public_url_base(settings.public_url_base),
        internal_endpoint=None
        if settings.internal_endpoint is None
        else validate_internal_endpoint(settings.internal_endpoint),
    )
    store = OssObjectStore(oss)
    return store, oss_fetch_url(oss), oss_owns_url(oss), store


def _as_is(url: str) -> str:
    return url


def _never(url: str) -> bool:
    return False


VIDEO_APP_ID: Final = "video"


def _origin(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


def _require_ffmpeg(required: bool) -> None:
    if required and not ffmpeg_available():
        raise RuntimeError(
            "PATH 中未找到 ffmpeg/ffprobe：取帧与出图需用于抽帧切格，视频裁剪拼接需用于分段合成，"
            "视频拆解需用于转码静音视频与提取音轨"
        )


def _product_catalog_engine(
    settings: ResolvedProductCatalog | None, injected: AsyncEngine | None
) -> AsyncEngine | None:

    if settings is None:
        return None
    return injected if injected is not None else _read_only_engine(settings.database_url)


def _read_only_engine(database_url: str) -> AsyncEngine:
    return build_engine(
        database_url,
        connect_args={"server_settings": {"default_transaction_read_only": "on"}},
    )


def _media_codec(required: bool, injected: MediaCodec | None) -> MediaCodec | None:
    if injected is not None:
        return injected
    return detect_codec() if required else None


def _local_concurrency(configured: int | None, codec: MediaCodec) -> int:
    return configured if configured is not None else codec.concurrency


def _qwen_service(resolved: ResolvedQwenService | None) -> QwenServiceConfig | None:
    if resolved is None:
        return None
    return QwenServiceConfig(
        endpoint=QwenEndpoint(url=resolved.url, timeout_seconds=resolved.timeout_seconds),
        concurrency=resolved.concurrency,
    )


def _model_group(resolved: ResolvedMediaModelGroup) -> ModelGroup:
    return ModelGroup(
        name=resolved.name,
        subtitle_api_key=resolved.subtitle_api_key,
        music_api_key=resolved.music_api_key,
        speech_api_key=resolved.speech_api_key,
    )


def _dubbing(resolved: ResolvedQwenService | None) -> DubbingSetup | None:
    service = _qwen_service(resolved)
    if service is None:
        return None
    return DubbingSetup(
        synthesizer=QwenSpeechSynthesizer(service.endpoint),
        concurrency=service.concurrency,
    )


def _generation_module(
    settings: ResolvedMediaGeneration,
    repo: GenerationRepository,
    video_model_choices: VideoModelChoiceStore,
    *,
    act_as: ActAs,
    clear_completion: ClearCompletion,
    takeaways: ProgramTakeaways,
    lineage: ConversationLineage,
    references: ReferenceAssets,
    object_store: PublicObjectStore,
    public_url: Callable[[str], str],
    queue_connector: procrastinate.BaseConnector,
    media_codec: MediaCodec,
    compose_concurrency: int,
    fetch_url: Callable[[str], str],
    render: RenderSetup | None,
    model_group_of: ModelGroupOf,
) -> GenerationModule:
    enhance = settings.video_enhance
    return build_generation_module(
        repo,
        act_as=act_as,
        clear_completion=clear_completion,
        takeaways=takeaways,
        lineage=lineage,
        references=references,
        video=VideoProviderSettings(
            submit_url=settings.video_submit_url,
            status_base_url=settings.video_status_base_url,
            api_key=settings.video_api_key,
            enhance_submit_url=None if enhance is None else enhance.submit_url,
            draft_complete_url=settings.video_draft_complete_url,
        ),
        video_enhance=None
        if enhance is None
        else VideoEnhanceSpec(
            models=enhance.models, resolutions=enhance.resolutions, fps=enhance.fps
        ),
        video_models=settings.video_allowed_models,
        video_model_choices=video_model_choices,
        image_models=tuple(
            ImageModelConfig(
                name=model.name,
                api_base=model.api_base,
                concurrency=model.concurrency,
                text_to_image_task=model.text_to_image_task,
                image_edit_task=model.image_edit_task,
            )
            for model in settings.image_models
        ),
        image_default_model=settings.image_default_model,
        image_env=settings.image_env,
        image_text_to_image_task=settings.image_text_to_image_task,
        image_edit_task=settings.image_edit_task,
        object_store=object_store,
        public_url=public_url,
        queue_connector=queue_connector,
        media_codec=media_codec,
        fetch_url=fetch_url,
        queue_settings=GenerationQueueSettings(
            poll_interval_seconds=settings.poll_interval_seconds,
            job_timeout_seconds=settings.job_timeout_seconds,
            compose_concurrency=compose_concurrency,
        ),
        subtitles=_qwen_service(settings.subtitle),
        dubbing=_dubbing(settings.speech),
        music=_qwen_service(settings.music),
        render=render,
        model_groups=ModelGroups(
            _model_group(settings.default_model_group),
            tuple(_model_group(group) for group in settings.model_groups),
            group_of=model_group_of,
        ),
    )


def build_app(
    config: RuntimeConfig,
    *,
    engine: AsyncEngine | None = None,
    sso_verifier: SsoVerifier | None = None,
    pms_client: PmsUserClient | None = None,
    object_store: PublicBucket | None = None,
    final_cut_render_transport: httpx.AsyncBaseTransport | None = None,
    image_fetcher: FetchBytes | None = None,
    queue_connector: procrastinate.BaseConnector | None = None,
    product_catalog_engine: AsyncEngine | None = None,
    catalog_images_transport: httpx.AsyncBaseTransport | None = None,
    catalog_style_transport: httpx.AsyncBaseTransport | None = None,
    buffer_transport: httpx.AsyncBaseTransport | None = None,
    feishu_transport: httpx.AsyncBaseTransport | None = None,
    publication_videos: DeliveryVideoFiles | None = None,
    task_reference_source: ReferenceVideoSource | None = None,
    task_reference_store: ReferenceVideoStore | None = None,
    task_style_colors: StyleColors | None = None,
    reference_breakdowns: VideoBreakdowns | None = None,
    library_tagger: Tagger | None = None,
    final_cut_translator: FinalCutTranslator | None = None,
    media_codec: MediaCodec | None = None,
    runtime_transport: httpx.AsyncBaseTransport | None = None,
    media_probe: UrlProber | None = None,
    reference_audio_measure: AudioMeasure | None = None,
    mcp_ui_dir: Path = UI_DIR,
) -> FastAPI:
    settings = resolve_settings(config)
    if settings.db_schema != DB_SCHEMA:
        raise RuntimeError(f"db.schema 当前固定为 {DB_SCHEMA}（declarative 元数据定义期绑定）")
    configure_logging(
        settings.log_level,
        settings.log_format,
        token_path_prefixes=(FINAL_CUT_PREVIEW_PREFIX, CONSENT_REQUESTS_PREFIX),
        query_stripped_paths=(AUTHORIZATION_PATH,),
    )
    runtime_client = RuntimeClient(
        settings.runtime_service.url,
        settings.runtime_service.app_key,
        transport=runtime_transport,
    )
    runtime_ports = RuntimeServicePorts(runtime_client)

    owns_engine = engine is None
    active_engine = engine if engine is not None else build_engine(settings.database_url)
    sessions = async_sessionmaker(active_engine, expire_on_commit=False)

    identity = build_identity_module(
        sessions,
        CookieAuthSettings(
            secret=settings.security.secret,
            lifetime_seconds=settings.security.lifetime_seconds,
            cookie_secure=settings.security.cookie_secure,
        ),
        SsoRuntime(
            base_url=settings.sso.base_url,
            app_name=settings.sso.app_name,
            redirect_url=settings.sso.redirect_url,
            pms_base_url=settings.sso.pms_base_url,
            oauth_name=settings.sso.oauth_name,
            root_email=settings.sso.root_email,
        )
        if settings.sso is not None
        else None,
        model_groups=settings.model_groups,
        sso_verifier=sso_verifier,
        pms_client=pms_client,
    )
    public_objects, fetch_url, owns_url, server_uploads = _object_store(
        settings.object_store, object_store
    )
    _require_ffmpeg(settings.ffmpeg_required)
    render_client = (
        None
        if settings.final_cut_render is None
        else RenderClient(settings.final_cut_render.url, transport=final_cut_render_transport)
    )
    codec = _media_codec(settings.ffmpeg_required, media_codec)
    compose_concurrency = (
        _local_concurrency(settings.media_generation.compose_concurrency, codec)
        if settings.media_generation is not None and codec is not None
        else None
    )
    breakdown_concurrency = (
        _local_concurrency(settings.iclip_studio.breakdown_concurrency, codec)
        if settings.iclip_studio is not None and codec is not None
        else None
    )
    if codec is not None:
        _logger.info(
            "本地视频编解码已选定",
            codec=codec.name,
            hardware=codec.hardware,
            compose_concurrency=compose_concurrency,
            breakdown_concurrency=breakdown_concurrency,
        )
    if settings.shot_tools_missing:
        _logger.warning(
            "已配置 shot_video 段但缺少依赖，取帧与出图未启用",
            missing=list(settings.shot_tools_missing),
        )
    if settings.media_generation is None or settings.media_generation.subtitle is None:
        _logger.warning(
            "字幕识别未启用",
            media_generation=settings.media_generation is not None,
            requires="media_generation.subtitle 配置段及各配置组的 subtitle_api_key_env",
        )
    if settings.media_generation is None or settings.media_generation.music is None:
        _logger.warning(
            "音乐生成未启用",
            media_generation=settings.media_generation is not None,
            requires="media_generation.music 配置段及各配置组的 music_api_key_env",
        )
    if settings.media_generation is None or settings.media_generation.speech is None:
        _logger.warning(
            "配音未启用",
            media_generation=settings.media_generation is not None,
            requires="media_generation.speech 配置段及各配置组的 speech_api_key_env",
        )
    http_client = httpx.AsyncClient(follow_redirects=True)
    public_http_client = public_client(timeout=TOTAL_TIMEOUT_SECONDS)
    public_fetcher = PublicFetcher()
    fetch_image = image_fetcher if image_fetcher is not None else public_fetcher.fetch
    model_url_downloads = MediaDownloads(
        internal=http_client, public=public_http_client, fetch_url=fetch_url, owns=owns_url
    )
    catalog_engine = _product_catalog_engine(settings.product_catalog, product_catalog_engine)
    owns_catalog_engine = catalog_engine is not None and product_catalog_engine is None
    if catalog_engine is None:
        _logger.warning("未配置产品资料库，爆款视频降级不可用，未命中的款一律返回 none")
    inspirations = build_inspirations_module(
        PgInspirationVideos(active_engine),
        PgStyleDirectory(catalog_engine) if catalog_engine is not None else NoStyleDirectory(),
    )
    workspace_files = RuntimeFiles(runtime_client)
    live_connections = LiveConnections()
    runtime_events = RuntimeEvents(runtime_client, live_connections)
    conversation_workspace = ConversationWorkspace(workspace_files)

    async def clear_conversation_completion(conversation_id: uuid.UUID, owner: uuid.UUID) -> None:
        await conversations.service.clear_completed(conversation_id, owner)

    async def conversation_readable(principal: Principal, conversation_id: uuid.UUID) -> bool:
        return await conversations.service.readable(principal, conversation_id)

    conversation_repo = SqlConversationRepository(active_engine)

    generation_repo = AnnouncingGenerationRepository(
        SqlGenerationRepository(active_engine), live_connections
    )
    settled_records = SettledRecords(generation_repo)
    fork_lineage = ForkLineageAdapter(
        conversations=conversation_repo, readable=conversation_readable
    )

    async def conversation_writable(principal: Principal, conversation_id: uuid.UUID) -> object:
        return await conversations.service.workspace_writable(principal, conversation_id)

    uploads: UploadsModule | None = None
    if public_objects is not None:
        uploads = build_uploads_module(
            public_objects,
            SqlUploadRepository(active_engine),
            act_as=identity.act_as,
            fetch=fetch_image,
            conversation_writable=conversation_writable,
            lineage=fork_lineage,
        )
    catalog_image_client: CatalogImageClient | None = None
    catalog_images: CatalogImageService | None = None
    if settings.catalog_images is not None:
        if uploads is None:
            raise RuntimeError(
                "商品图查询已启用但上传模块未装配；resolve_settings 应当已拒绝该配置"
            )
        catalog_image_client = CatalogImageClient(
            settings.catalog_images.url, transport=catalog_images_transport
        )
        catalog_images = CatalogImageService(catalog_image_client, uploads.service.import_image)
    else:
        _logger.warning("未配置商品图查询，按款号选商品图不可用")
    catalog_style_client: CatalogStyleClient | None = None
    catalog_style: CatalogStyleService | None = None
    if settings.catalog_style is not None:
        catalog_style_client = CatalogStyleClient(
            settings.catalog_style.url, transport=catalog_style_transport
        )
        catalog_style = CatalogStyleService(catalog_style_client)
    else:
        _logger.warning("未配置品牌与 CT 查询，按款号查品牌与 CT 不可用")
    products = build_products_module(
        catalog_images,
        catalog_style,
        StyleSnapshotService(catalog_style_client, catalog_images),
    )
    reference_store = SqlReferenceStore(active_engine)
    reference_lookup = SqlReferenceLookup(active_engine)

    connector: procrastinate.BaseConnector | None = None
    if (
        settings.media_generation is not None
        or settings.iclip_studio is not None
        or settings.buffer is not None
        or settings.tikhub is not None
        or settings.feishu_feedback is not None
    ):
        connector = (
            queue_connector
            if queue_connector is not None
            else procrastinate.PsycopgConnector(conninfo=queue_dsn(settings.database_url))
        )

    if render_client is not None and settings.media_generation is None:
        raise RuntimeError("成片导出已启用但媒体生成未启用；resolve_settings 应当已拒绝该配置")
    model_group_of = identity.model_groups.group_of
    tracking = build_tracking_module(SqlTrackingRepository(active_engine))
    generation: GenerationModule | None = None
    if settings.media_generation is not None:
        if public_objects is None:
            raise RuntimeError("媒体生成已启用但对象存储未配置；resolve_settings 应当已拒绝该配置")
        if connector is None:
            raise RuntimeError("媒体生成已启用但队列连接器未初始化")
        if codec is None or compose_concurrency is None:
            raise RuntimeError("媒体生成已启用但未选定编解码器；ffmpeg_required 应当已包含媒体生成")
        if uploads is None:
            raise RuntimeError("媒体生成已启用但上传模块未装配")
        render: RenderSetup | None = None
        if render_client is not None:
            if server_uploads is None:
                raise RuntimeError(
                    "成片导出已启用但缺少服务端上传签名能力；注入的测试存储不支持成片导出"
                )
            render = RenderSetup(
                client=render_client,
                uploads=server_uploads,
                public_url=public_objects.public_url,
                read_project=final_cut_reader(workspace_files),
            )
        generation = _generation_module(
            settings.media_generation,
            generation_repo,
            SqlVideoModelChoiceStore(active_engine),
            act_as=identity.act_as,
            clear_completion=clear_conversation_completion,
            takeaways=tracking.service,
            lineage=fork_lineage,
            references=GenerationReferenceAssets(uploads.service, reference_lookup),
            object_store=public_objects,
            public_url=public_objects.public_url,
            queue_connector=connector,
            media_codec=codec,
            compose_concurrency=compose_concurrency,
            fetch_url=fetch_url,
            render=render,
            model_group_of=model_group_of,
        )

    breakdown_setup: BreakdownSetup | None = None
    tagging_setup: TaggingSetup | None = None
    if settings.iclip_studio is not None and connector is not None:
        if codec is None or breakdown_concurrency is None:
            raise RuntimeError(
                "视频拆解已启用但未选定编解码器；ffmpeg_required 应当已包含 iclip_studio"
            )
        if public_objects is None:
            raise RuntimeError("视频拆解已启用但对象存储未配置；resolve_settings 应当已拒绝该配置")
        breakdown_setup = BreakdownSetup(
            breakdowns=reference_breakdowns
            or build_reference_breakdown(
                runtime_client, model_url_downloads, public_objects, codec
            ),
            model_group_of=model_group_of,
            connector=connector,
            concurrency=breakdown_concurrency,
        )
        tagging_setup = TaggingSetup(
            tagger=library_tagger or build_library_tagger(runtime_client),
            model_group_of=model_group_of,
            connector=connector,
        )
    library_reports = PgLibraryReports(active_engine)
    hit_case_treatments = HitCaseTreatments(workspace_files)
    tagging = build_tagging_module(
        SqlTagStore(active_engine),
        source_text=LibrarySourceText(
            reference_store, library=library_reports, treatments=hit_case_treatments
        ),
        setup=tagging_setup,
    )
    references = build_references_module(
        reference_store,
        SqlReferenceAudioStore(active_engine),
        act_as=identity.act_as,
        sources=ReferenceMediaSources(
            uploads.service if uploads is not None else None, generation_repo
        ),
        measure=reference_audio_measure
        if reference_audio_measure is not None
        else ProbedAudio(fetch_url),
        breakdown=breakdown_setup,
        tagging=tagging.service,
        uploads_available=public_objects is not None,
        test_videos=GenerationTestVideos(
            generation_repo, generation.service if generation is not None else None
        ),
        testable=generation is not None,
    )

    collection_repo = SqlCollectionRepository(active_engine)
    collections = build_collections_module(collection_repo)

    async def list_owner_collections(owner: uuid.UUID, *, limit: int) -> tuple[CollectionInfo, ...]:
        found = await collection_repo.list_recent(owner=owner, limit=limit)
        return tuple(
            CollectionInfo(id=item.id, name=item.name, updated_at=item.updated_at) for item in found
        )

    async def collection_exists(collection_id: uuid.UUID) -> bool:
        try:
            await collection_repo.get(collection_id, owner=None)
        except NotFound:
            return False
        return True

    async def video_progress_of(owner: uuid.UUID | None) -> Mapping[uuid.UUID, InFlightPhase]:
        if generation is None:
            return {}
        return await generation.service.in_flight_by_conversation(owner=owner, kind=KIND_VIDEO)

    async def activities_of(
        conversation_ids: Sequence[uuid.UUID],
    ) -> Mapping[uuid.UUID, ConversationActivity]:
        states = await runtime_ports.activities(conversation_ids)
        activities: dict[uuid.UUID, ConversationActivity] = {}
        for one in conversation_ids:
            state = states.get(one)
            activities[one] = ConversationActivity(
                busy=state is not None and state.busy,
                pending_interaction="none" if state is None else state.pending_interaction,
                last_turn_reason=None if state is None else state.last_turn_reason,
            )
        return activities

    async def latest_master_urls(conversation_ids: Sequence[uuid.UUID]) -> Mapping[uuid.UUID, str]:
        if generation is None:
            return {}
        return await generation.service.latest_master_by_conversation(conversation_ids)

    async def user_principal(user_id: uuid.UUID) -> Principal:
        return identity.service.principal_for_user(await identity.service.get_account(user_id))

    async def style_facts(
        principal: Principal, style_nos: Sequence[str], *, cover_for: Collection[tuple[str, str]]
    ) -> dict[str, ProductFacts | StyleGap]:
        snapshots = await products.style_snapshots.snapshot(
            principal, style_nos, cover_for=cover_for
        )
        return {
            style_no: found
            if isinstance(found, str)
            else ProductFacts(
                brand=None if found.brand is None else TaskBrand(found.brand.id, found.brand.name),
                ct=None if found.ct is None else TaskCt(found.ct.code, found.ct.name),
                covers=found.covers,
            )
            for style_no, found in snapshots.items()
        }

    reference_objects: ReferenceVideoStore | None = (
        None
        if public_objects is None
        else task_reference_store or TaskReferenceObjects(public_objects, owns=owns_url)
    )
    tikhub_client: TikHubClient | None = None
    reference_transfer: ReferenceTransferSetup | None = None
    if settings.tikhub is None:
        _logger.warning(
            "未配置 TikHub，需求单参考链接里的视频不会转存，按普通链接保存",
            requires="tikhub 配置段",
        )
    elif reference_objects is None:
        _logger.warning(
            "未配置对象存储，需求单参考链接里的视频不会转存，按普通链接保存",
            requires="object_store 配置段",
        )
    else:
        if connector is None:
            raise RuntimeError("参考视频转存已启用但队列连接器未初始化")
        source = task_reference_source
        if source is None:
            tikhub_client = TikHubClient(settings.tikhub.api_key)
            source = PlatformReferenceVideos(
                (
                    TikTokVideos(tikhub_client, links=public_http_client),
                    InstagramVideos(tikhub_client),
                ),
                downloads=model_url_downloads,
            )
        reference_transfer = ReferenceTransferSetup(source=source, connector=connector)

    # 发布记录的仓储先建：需求单撤回交付要查它，发布服务又要用需求单服务按交付版本取单
    publication_repo = SqlPublicationRepository(active_engine)
    tasks = build_tasks_module(
        SqlTaskRepository(
            active_engine,
            published_deliveries=published_delivery_ids(),
            users_named=users_named,
        ),
        act_as=identity.act_as,
        styles=style_facts,
        # 写了商品图查询才在起草、改草稿商品与提交时按商品库校验颜色
        colors=task_style_colors
        or (None if catalog_images is None else TaskStyleColors(catalog_images)),
        profiles=identity.users.profiles,
        uploads=None if uploads is None else TaskDeliveryUploads(uploads.service),
        published=TaskPublishedDeliveries(publication_repo),
        reference_store=reference_objects,
        reference_transfer=reference_transfer,
    )
    buffer_client: BufferClient | None = None
    publishing_setup: PublishingSetup | None = None
    if settings.buffer is not None:
        if connector is None:
            raise RuntimeError("Buffer 取数已启用但队列连接器未初始化")
        buffer_client = BufferClient(settings.buffer.api_key, transport=buffer_transport)
        delivery_videos = (
            None
            if public_objects is None
            else publication_videos or PublicationVideoFiles(model_url_downloads)
        )
        if delivery_videos is None:
            _logger.warning(
                "未配置对象存储，不能发布交付视频到 TikTok", requires="object_store 配置段"
            )
        publishing_setup = PublishingSetup(
            buffer=buffer_client,
            organization_id=settings.buffer.organization_id,
            connector=connector,
            videos=delivery_videos,
        )
    else:
        _logger.warning(
            "未配置 Buffer，不能发布交付视频，已发布帖子的数据也不会自动更新",
            requires="buffer 配置段",
        )
    publishing = build_publishing_module(
        publication_repo, delivery_task_of=tasks.service.delivery_task, setup=publishing_setup
    )
    mcp_endpoint: McpEndpointModule | None = None
    if settings.sso is not None:
        # 卡片里的封面、转存的参考视频与交付视频在对象存储上，网页上传或选用的产品图也转存在那里（接口只校验
        # 产品图是 http(s) 地址，直接传别处的地址卡片加载不了）；商品库的缩略图在商品图所在的源上
        media_origins: list[str] = []
        if settings.object_store is not None:
            media_origins.append(_origin(settings.object_store.public_url_base))
        if settings.catalog_images is not None:
            media_origins.extend(settings.catalog_images.image_origins)
            if not settings.catalog_images.image_origins:
                _logger.warning(
                    "未配置商品图所在的源，MCP 草稿卡显示不了商品库的图片",
                    requires="catalog_images.image_origins",
                )
        mcp_endpoint = build_mcp_endpoint_module(
            SqlMcpOAuthStore(active_engine),
            tasks.service,
            principal_of=user_principal,
            profiles=identity.users.profiles,
            site_origin=_origin(settings.sso.redirect_url),
            media_origins=tuple(dict.fromkeys(media_origins)),
            ui_dir=mcp_ui_dir,
        )
    else:
        _logger.warning("未配置 SSO，对外 MCP 入口未启用", requires="sso 配置段")

    skills = build_skills_module(runtime_client, identity.users.display_names)
    model_providers = build_model_providers_module(
        runtime_client, model_groups=settings.model_groups
    )
    agent_config = build_agent_config_module(runtime_client, identity.users.display_names)

    audit = build_audit_module(PgAuditReports(active_engine, RuntimeStats(runtime_client)))
    library = build_library_module(
        library_reports,
        has_production_files=ProductionFilesProbe(workspace_files).has_production_files,
        tagging=tagging.service,
        has_treatment=hit_case_treatments.exists,
    )
    conversations = build_conversations_module(
        conversation_repo,
        previews=SqlAgentPreviewStore(active_engine),
        act_as=identity.act_as,
        list_agents=runtime_ports.list_agents,
        runtime=runtime_ports,
        list_collections=list_owner_collections,
        start_task=tasks.service.start_production,
        collection_exists=collection_exists,
        list_derived_files=conversation_workspace.list_files,
        read_derived_file=conversation_workspace.read_file,
        write_derived_file=conversation_workspace.write_file,
        document_validators={
            SHOTS_PATH: validate_video_shots,
            FILM_PATH: validate_film,
            RUN_PATH: validate_film_run,
        },
        film=ConversationFilmAdapter(
            store=workspace_files,
            probe=media_probe if media_probe is not None else public_fetcher.probe,
            generation=generation.service if generation is not None else None,
        ),
        exports=None
        if render_client is None or generation is None or uploads is None
        else WholeFilmExportAdapter(
            generation=generation.service,
            generations=generation_repo,
            uploads=uploads.service,
            references=reference_lookup,
            lineage=fork_lineage,
            render=render_client,
        ),
        generate_title=runtime_ports.generate_title,
        model_group_of=model_group_of,
        announce_title=live_connections.announce_title,
        announce_row=live_connections.announce_session_row,
        announce_deleted=live_connections.announce_session_deleted,
        activities_of=activities_of,
        busy_conversation_ids=runtime_ports.busy,
        latest_master_urls=latest_master_urls,
        video_progress_of=video_progress_of,
        same_style_files=SAME_STYLE,
        same_style_source=LibrarySameStyleSource(library_reports),
        preview_origin=settings.final_cut_preview_origin,
        preview_tokens=PreviewTokens(settings.security.secret),
        final_cut_translator=final_cut_translator or build_final_cut_translator(runtime_client),
    )
    mcp_servers = build_mcp_servers_module(
        runtime_client,
        conversations.service,
        sso_redirect_url=settings.sso.redirect_url if settings.sso is not None else None,
    )
    turn_naming = TurnNaming(conversations.service)

    async def reporter_name(user_id: uuid.UUID) -> str:
        return (await identity.users.display_names([user_id]))[user_id]

    async def conversation_title(conversation_id: uuid.UUID) -> str:
        found = await conversation_repo.get(conversation_id, owner=None, include_deleted=True)
        return found.title

    async def own_images(
        principal: Principal, upload_ids: Sequence[uuid.UUID]
    ) -> Mapping[uuid.UUID, str]:
        if uploads is None:
            return {}
        found = await uploads.service.own_uploads(principal, upload_ids, kind="image")
        return {upload_id: upload.url for upload_id, upload in found.items()}

    feishu_webhook: FeishuWebhook | None = None
    feishu_app: FeishuApp | None = None
    feedback_setup: FeedbackSetup | None = None
    if settings.feishu_feedback is not None:
        if connector is None:
            raise RuntimeError("飞书反馈推送已启用但队列连接器未初始化")
        feishu_webhook = FeishuWebhook(
            settings.feishu_feedback.webhook_url,
            settings.feishu_feedback.secret,
            transport=feishu_transport,
        )
        feishu_app = FeishuApp(
            settings.feishu_feedback.app_id,
            settings.feishu_feedback.app_secret,
            transport=feishu_transport,
        )
        feedback_setup = FeedbackSetup(
            feishu=feishu_webhook,
            feishu_app=feishu_app,
            fetch_image=fetch_image,
            connector=connector,
            reporter_name=reporter_name,
            conversation_title=conversation_title,
        )
    else:
        _logger.warning(
            "未配置飞书反馈推送，对话里的问题反馈只保存、不推送", requires="feishu_feedback 配置段"
        )
    feedback = build_feedback_module(
        SqlFeedbackRepository(active_engine),
        conversation_writable=conversation_writable,
        own_images=own_images,
        setup=feedback_setup,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncGenerator[None]:
        try:
            async with (
                runtime_client,
                mcp_endpoint.run() if mcp_endpoint is not None else nullcontext(),
            ):
                runtime_events.start()
                if connector is not None:
                    await connector.open_async()
                if generation is not None:
                    generation.queue.start()
                if references.queue is not None:
                    references.queue.start()
                if tagging.queue is not None:
                    tagging.queue.start()
                if publishing.queue is not None:
                    publishing.queue.start()
                if tasks.reference_queue is not None:
                    tasks.reference_queue.start()
                if feedback.queue is not None:
                    feedback.queue.start()
                try:
                    yield
                finally:
                    if feedback.queue is not None:
                        await feedback.queue.stop()
                    if tasks.reference_queue is not None:
                        await tasks.reference_queue.stop()
                    if publishing.queue is not None:
                        await publishing.queue.stop()
                    if tagging.queue is not None:
                        await tagging.queue.stop()
                    if references.queue is not None:
                        await references.queue.stop()
                    if generation is not None:
                        await generation.queue.stop()
                    if connector is not None:
                        await connector.close_async()
                    await runtime_events.stop()
                    live_connections.close_all(GOING_AWAY)
                    await turn_naming.aclose()
        finally:
            await http_client.aclose()
            await public_http_client.aclose()
            if render_client is not None:
                await render_client.aclose()
            if catalog_image_client is not None:
                await catalog_image_client.aclose()
            if catalog_style_client is not None:
                await catalog_style_client.aclose()
            if buffer_client is not None:
                await buffer_client.aclose()
            if tikhub_client is not None:
                await tikhub_client.aclose()
            if feishu_webhook is not None:
                await feishu_webhook.aclose()
            if feishu_app is not None:
                await feishu_app.aclose()
            await public_fetcher.aclose()
            if owns_catalog_engine and catalog_engine is not None:
                await catalog_engine.dispose()
            if owns_engine:
                await active_engine.dispose()

    app = FastAPI(title=settings.app_name, lifespan=lifespan)

    install_error_handlers(app)
    document_session_cookie(app, secure=settings.security.cookie_secure)
    app.state.turn_naming = turn_naming
    app.state.runtime_events = runtime_events

    @app.get("/healthz")
    async def healthz() -> dict[str, object]:
        return {"status": "ok"}

    for router in identity.routers:
        app.include_router(router)
    for router in generation.routers if generation is not None else ():
        app.include_router(router)
    for router in uploads.routers if uploads is not None else ():
        app.include_router(router)
    for router in inspirations.routers:
        app.include_router(router)
    for router in products.routers:
        app.include_router(router)
    for router in conversations.routers:
        app.include_router(router)
    for router in collections.routers:
        app.include_router(router)
    for router in tasks.routers:
        app.include_router(router)
    for router in publishing.routers:
        app.include_router(router)
    for router in audit.routers:
        app.include_router(router)
    for router in library.routers:
        app.include_router(router)
    for router in references.routers:
        app.include_router(router)
    for router in tagging.routers:
        app.include_router(router)
    for router in tracking.routers:
        app.include_router(router)
    for router in feedback.routers:
        app.include_router(router)
    for router in skills.routers:
        app.include_router(router)
    for router in model_providers.routers:
        app.include_router(router)
    for router in mcp_servers.routers:
        app.include_router(router)
    for router in agent_config.routers:
        app.include_router(router)
    for router in mcp_endpoint.routers if mcp_endpoint is not None else ():
        app.include_router(router)
    app.include_router(
        create_transcript_router(
            runtime_client,
            conversations.service,
            act_as=identity.act_as,
            model_group_of=model_group_of,
            allowed_origins=settings.security.cors_allow_origins,
            live=live_connections,
            import_attachments=(
                PromptAttachmentImporter(uploads.service.import_image)
                if uploads is not None
                else None
            ),
        )
    )
    shot_services: ShotServices | None = None
    if (
        settings.shot_tools_enabled
        and generation is not None
        and public_objects is not None
        and codec is not None
    ):
        shot_services = ShotServices(
            generations=GenerationsAdapter(generation.service, user_principal),
            boards=FrameBoardsAdapter(model_url_downloads, objects=public_objects, codec=codec),
            cuts=GridCutsAdapter(
                http_client,
                fetch_url=fetch_url,
                objects=public_objects,
                records=CutRecordsAdapter(settled_records, user_principal),
            ),
            image_models=generation.image_models,
        )
    app.include_router(
        create_runtime_internal_router(
            token=settings.runtime_internal_token,
            user_principal=user_principal,
            conversations=conversations.service,
            naming=turn_naming,
            plugins=RuntimePluginServices(
                shot_video=shot_services,
                breakdowns=(
                    ReferenceBreakdownsAdapter(references.service, user_principal)
                    if settings.iclip_studio is not None and references.queue is not None
                    else None
                ),
            ),
        )
    )

    # Starlette 后注册的中间件位于最外层；CORS 须置于最外层以直接响应无凭证的 OPTIONS 预检请求。
    app.add_middleware(
        PrincipalMiddleware,
        resolver=identity.resolver,
        anonymous_prefixes=(f"{RUNTIME_INTERNAL_PREFIX}/", f"{FINAL_CUT_PREVIEW_PREFIX}/"),
    )
    if settings.security.cors_allow_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=list(settings.security.cors_allow_origins),
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        )
    # 写请求来源校验位于 CORS 与登录态解析之外：非法来源直接返回 403，无需校验凭证；OPTIONS 预检请求
    # 不经此校验，仍由 CORS 直接响应。该中间件位于预览域名隔离之内，不影响预览域名除预览路由外一律 404 的约束。
    app.add_middleware(WriteOriginCheck, allowed_origins=settings.security.cors_allow_origins)
    # 对外 MCP 入口与授权端点在来源检查与登录态解析之外：桌面客户端带自己的 Origin，Bearer 是 MCP
    # 令牌而不是 API key；仍在预览域名隔离之内。
    if mcp_endpoint is not None:
        app.add_middleware(
            McpEndpointDispatch,
            endpoint=mcp_endpoint.app,
            paths=ENDPOINT_PATHS,
            prefixes=METADATA_PREFIXES,
            oauth_paths=OAUTH_PATHS,
            authorization_path=AUTHORIZATION_PATH,
        )
    # 按主机名的划分是 final-cut 预览的安全边界，必须在 CORS、来源检查与登录态解析之外，最后注册。
    preview_origin = settings.final_cut_preview_origin
    app.add_middleware(
        PreviewHostSplit,
        preview_host=None if preview_origin is None else urlsplit(preview_origin).netloc,
        preview_prefix=FINAL_CUT_PREVIEW_PREFIX,
    )

    app.state.generation = generation
    # 测试经这里拿到发布服务
    app.state.publishing = publishing
    # 测试经这里拿到参考视频转存队列，直接执行排进去的任务
    app.state.tasks = tasks
    # 测试经这里拿到反馈推送队列，直接执行排进去的任务
    app.state.feedback = feedback
    return app


__all__ = ["VIDEO_APP_ID", "build_app"]
