from __future__ import annotations

import json
import uuid
from dataclasses import dataclass, replace
from pathlib import Path
from tempfile import TemporaryDirectory

import httpx
import pytest
from procrastinate.testing import InMemoryConnector
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from iclip.app.bootstrap import build_app
from iclip.config import ModelGroupSection
from iclip.domains.generation.dubbing import PROVIDER_NAME as DUBBING_PROVIDER
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.model_groups import ModelGroup, ModelGroups
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_SUBMITTED,
    GenerationJob,
    GenerationOutput,
)
from iclip.domains.generation.module import (
    DubbingSetup,
    GenerationModule,
    ImageModelConfig,
    QwenServiceConfig,
    build_generation_module,
)
from iclip.domains.generation.music import MUSIC_MODEL
from iclip.domains.generation.music import PROVIDER_NAME as MUSIC_PROVIDER
from iclip.domains.generation.qwen import QwenEndpoint
from iclip.domains.generation.schemas import (
    DubbingLine,
    MusicIn,
    SubtitleIn,
    VideoEditIn,
    VideoEnhanceIn,
)
from iclip.domains.generation.service import VideoEnhanceSpec
from iclip.domains.generation.speech import QwenSpeechSynthesizer
from iclip.domains.generation.subtitles import PROVIDER_NAME as SUBTITLE_PROVIDER
from iclip.domains.generation.subtitles import SUBTITLE_MODEL
from iclip.domains.generation.video import PROVIDER_NAME as VIDEO_PROVIDER
from iclip.domains.generation.video import VideoProviderSettings
from iclip.domains.identity.acting import ActAs
from iclip.domains.identity.infra_sql import SqlUserRepository
from iclip.domains.identity.models import Principal
from iclip.domains.identity.public import ModelGroupAssignments
from iclip.platform.media.codec import SOFTWARE
from iclip.platform.media.process import ffmpeg_available
from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.fetch_url import as_is
from tests.helpers.fork_lineage import make_user
from tests.helpers.generation import (
    MEDIA_ENVS,
    MUSIC_PROMPT,
    FakeReferenceAssets,
    FixedLineage,
    IgnoredTakeaways,
    MemoryObjectStore,
    config_with_media,
    make_dubbing,
    make_job,
    make_music,
    make_subtitle,
    video_request,
)
from tests.helpers.media import synthesize_padded_music, synthesize_video
from tests.helpers.model_groups import MKT, set_model_group_in_db

pytestmark = pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe")

MODEL = "vendor-a-seedance-2-5"
ENHANCE_MODEL = "video-enhance"
VIDEO_GENERATE_URL = "https://video.test/generate"
VIDEO_STATUS_URL = "https://video.test/tasks"
ENHANCE_URL = "https://video.test/videos/enhance/async"
ASR_URL = "https://asr.test/generation"
MUSIC_URL = "https://music.test/SpeechSynthesizer"
TAKE_URL = "https://cdn.test/take.mp4"
GENERATED_MUSIC_URL = "https://result.test/generated.wav"
CONVERSATION = uuid.uuid4()

DEFAULT = ModelGroup(
    name="default",
    video_api_key="vk-default",
    video_models={MODEL: "default-seedance", ENHANCE_MODEL: "default-enhance"},
    subtitle_api_key="asr-default",
    music_api_key="music-default",
    speech_api_key="dub-default",
)
GROUPS = (
    ModelGroup(
        name="mkt",
        video_api_key="vk-mkt",
        video_models={MODEL: "mkt-seedance", ENHANCE_MODEL: "mkt-enhance"},
        subtitle_api_key="asr-mkt",
        music_api_key="music-mkt",
    ),
    ModelGroup(
        name="ecom",
        video_api_key="vk-ecom",
        video_models={MODEL: "ecom-seedance", ENHANCE_MODEL: "ecom-enhance"},
        subtitle_api_key="asr-ecom",
        music_api_key="music-ecom",
    ),
)
SPARSE_MKT = ModelGroup(name="mkt", video_api_key="vk-mkt", video_models={MODEL: "mkt-seedance"})


@dataclass(frozen=True)
class Sent:
    url: str
    key: str | None
    model: str | None


class Upstream:
    def __init__(self, video: bytes, music: bytes) -> None:
        self.video = video
        self.music = music
        self.sent: list[Sent] = []

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self._handle)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url == TAKE_URL:
            return httpx.Response(200, content=self.video)
        if url == GENERATED_MUSIC_URL:
            return httpx.Response(200, content=self.music)
        body = json.loads(request.content) if request.content else {}
        self.sent.append(
            Sent(
                url=url.split("?")[0],
                key=request.headers.get("X-API-Key") or request.headers.get("Authorization"),
                model=body.get("model"),
            )
        )
        if url in (VIDEO_GENERATE_URL, ENHANCE_URL):
            return httpx.Response(200, json={"task_id": "t-1"})
        if url.startswith(VIDEO_STATUS_URL):
            return httpx.Response(
                200,
                json={
                    "status": "succeeded",
                    "result": {
                        "output_url": TAKE_URL,
                        "watermark_output_url": "https://cdn.test/take-wm.mp4",
                        "output_duration_seconds": 2,
                    },
                },
            )
        if url == ASR_URL:
            return httpx.Response(
                200,
                json={
                    "request_id": "asr-1",
                    "output": {"sentences": [{"begin_time": 0, "end_time": 900, "text": "你好"}]},
                },
            )
        if url == MUSIC_URL:
            return httpx.Response(
                200,
                json={"request_id": "music-1", "output": {"audio": {"url": GENERATED_MUSIC_URL}}},
            )
        return httpx.Response(404)


@pytest.fixture(scope="module")
def media() -> tuple[bytes, bytes]:
    with TemporaryDirectory(prefix="model-groups-fixture-") as tmp:
        video = synthesize_video(Path(tmp) / "take.mp4", size="160x120", seconds=2, audio=True)
        music = synthesize_padded_music(Path(tmp) / "music.wav", lead=0.5, body=2.0, tail=0.5)
    return video, music


async def _keep_completion(_conversation_id: uuid.UUID, _owner: uuid.UUID) -> None:
    return None


def _module(
    engine: AsyncEngine,
    upstream: httpx.AsyncBaseTransport,
    *,
    groups: tuple[ModelGroup, ...] = GROUPS,
) -> GenerationModule:
    users = SqlUserRepository(async_sessionmaker(engine, expire_on_commit=False))
    return build_generation_module(
        SqlGenerationRepository(engine),
        act_as=ActAs(users),
        clear_completion=_keep_completion,
        takeaways=IgnoredTakeaways(),
        lineage=FixedLineage(),
        references=FakeReferenceAssets(),
        video=VideoProviderSettings(
            submit_url=VIDEO_GENERATE_URL,
            status_base_url=VIDEO_STATUS_URL,
            enhance_submit_url=ENHANCE_URL,
        ),
        video_enhance=VideoEnhanceSpec(model=ENHANCE_MODEL, resolutions=("1080p",), fps=None),
        video_default_model=MODEL,
        video_allowed_models=(MODEL,),
        image_models=[
            ImageModelConfig(name="nano_banana_pro", api_base="https://image.test", concurrency=1)
        ],
        image_default_model="nano_banana_pro",
        image_env="test",
        image_text_to_image_task="text-to-image",
        image_edit_task="image-edit",
        object_store=MemoryObjectStore(),
        public_url=MemoryObjectStore().public_url,
        queue_connector=InMemoryConnector(),
        media_codec=SOFTWARE,
        fetch_url=as_is,
        subtitles=QwenServiceConfig(
            endpoint=QwenEndpoint(url=ASR_URL, timeout_seconds=30), concurrency=1
        ),
        music=QwenServiceConfig(
            endpoint=QwenEndpoint(url=MUSIC_URL, timeout_seconds=30), concurrency=1
        ),
        dubbing=DubbingSetup(
            synthesizer=QwenSpeechSynthesizer(
                QwenEndpoint(url="https://qwen.test", timeout_seconds=30), transport=upstream
            ),
            concurrency=1,
        ),
        model_groups=ModelGroups(
            DEFAULT,
            groups,
            group_of=ModelGroupAssignments(users, [group.name for group in groups]).group_of,
        ),
        video_transport=upstream,
        subtitle_transport=upstream,
        music_transport=upstream,
    )


def _principal(user_id: uuid.UUID, username: str = "logan") -> Principal:
    return Principal(
        kind="user",
        user_id=user_id,
        permissions=frozenset({"generation:submit"}),
        audit_label=username,
        username=username,
    )


async def _make_everything(
    module: GenerationModule, principal: Principal
) -> tuple[GenerationJob, ...]:
    user_name = principal.username
    take = await module.service.submit_video(
        principal,
        video_request(user_name=user_name, conversation_id=CONVERSATION, resolution="720p"),
    )
    await module.queue.run_submit(str(take.id))
    await module.queue.run_poll(str(take.id))
    edit = await module.service.submit_video_edit(
        principal,
        VideoEditIn(
            mode="image",
            source_job_id=take.id,
            conversation_id=CONVERSATION,
            range_start_ms=0,
            range_end_ms=1000,
            reference_image_urls=["https://cdn.test/sandal.png"],
            model=MODEL,
            prompt="把凉鞋换成编织款",
            user_name=user_name,
            seconds=5,
        ),
    )
    await module.queue.run_submit(str(edit.id))
    enhance = await module.service.submit_video_enhance(
        principal, VideoEnhanceIn(source_job_id=take.id, resolution="1080p", user_name=user_name)
    )
    await module.queue.run_submit(str(enhance.id))
    subtitle = await module.service.submit_subtitle(
        principal, SubtitleIn(source_job_id=take.id, conversation_id=CONVERSATION)
    )
    await module.queue.run_submit(str(subtitle.id))
    music = await module.service.submit_music(
        principal, MusicIn(conversation_id=CONVERSATION, prompt=MUSIC_PROMPT)
    )
    await module.queue.run_submit(str(music.id))
    return take, edit, enhance, subtitle, music


async def test_each_user_reaches_upstream_with_their_groups_key_and_model_id(
    engine: AsyncEngine, media: tuple[bytes, bytes]
) -> None:
    users = SqlUserRepository(async_sessionmaker(engine, expire_on_commit=False))
    repo = SqlGenerationRepository(engine)
    for group, video_key, video_model, enhance_model, asr_key, music_key in (
        ("mkt", "vk-mkt", "mkt-seedance", "mkt-enhance", "asr-mkt", "music-mkt"),
        ("ecom", "vk-ecom", "ecom-seedance", "ecom-enhance", "asr-ecom", "music-ecom"),
        (None, "vk-default", "default-seedance", "default-enhance", "asr-default", "music-default"),
    ):
        user_id = await make_user(engine)
        if group is not None:
            await users.set_model_group(user_id, group)
        upstream = Upstream(*media)
        module = _module(engine, upstream.transport())
        jobs = await _make_everything(module, _principal(user_id))
        take, edit, enhance, subtitle, music = [await repo.get(j.id, owner=user_id) for j in jobs]
        assert [j.status for j in (take, edit, enhance, subtitle, music)] == [
            STATUS_COMPLETED,
            STATUS_SUBMITTED,
            STATUS_SUBMITTED,
            STATUS_COMPLETED,
            STATUS_COMPLETED,
        ]
        assert upstream.sent == [
            Sent(VIDEO_GENERATE_URL, video_key, video_model),
            Sent(f"{VIDEO_STATUS_URL}/t-1", video_key, None),
            Sent(VIDEO_GENERATE_URL, video_key, video_model),
            Sent(ENHANCE_URL, video_key, enhance_model),
            Sent(ASR_URL, f"Bearer {asr_key}", SUBTITLE_MODEL),
            Sent(MUSIC_URL, f"Bearer {music_key}", MUSIC_MODEL),
        ]
        assert [(j.model_group, j.upstream_model) for j in (take, edit, enhance)] == [
            (group, video_model),
            (group, video_model),
            (group, enhance_model),
        ]
        assert [(j.model_group, j.upstream_model) for j in (subtitle, music)] == [
            (group, None),
            (group, None),
        ]


async def test_grouped_records_missing_key_or_model_fail_without_calling_upstream_and_legacy_rows_submit(
    engine: AsyncEngine,
) -> None:
    owner = await make_user(engine)
    repo = SqlGenerationRepository(engine)
    sent: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(200, json={"task_id": "t-1"})

    module = _module(engine, httpx.MockTransport(handler), groups=(SPARSE_MKT,))
    completed_take = await repo.create(
        make_job(
            video_request(),
            owner_user_id=owner,
            provider=VIDEO_PROVIDER,
            status=STATUS_COMPLETED,
            output=GenerationOutput(url=TAKE_URL),
        )
    )
    lines = [DubbingLine(start_ms=0, end_ms=4_000, text="Hello")]
    failing_cases = (
        (
            replace(
                make_job(video_request(), owner_user_id=owner, provider=VIDEO_PROVIDER),
                model_group="mkt",
            ),
            "MODEL_GROUP_UPSTREAM_MODEL_MISSING",
            "mkt",
        ),
        (
            replace(
                make_job(video_request(), owner_user_id=owner, provider=VIDEO_PROVIDER),
                model_group="retired",
                upstream_model="old-seedance",
            ),
            "MODEL_GROUP_UNKNOWN",
            "retired",
        ),
        (
            replace(
                make_subtitle(completed_take),
                owner_user_id=owner,
                provider=SUBTITLE_PROVIDER,
                model_group="mkt",
            ),
            "MODEL_GROUP_KEY_MISSING",
            "mkt",
        ),
        (
            replace(make_music(owner_user_id=owner), provider=MUSIC_PROVIDER, model_group="mkt"),
            "MODEL_GROUP_KEY_MISSING",
            "mkt",
        ),
        (
            replace(
                make_dubbing(completed_take, lines, duration_ms=5_000),
                owner_user_id=owner,
                provider=DUBBING_PROVIDER,
                model_group="mkt",
            ),
            "MODEL_GROUP_KEY_MISSING",
            "mkt",
        ),
        (
            replace(
                make_dubbing(completed_take, lines, duration_ms=5_000),
                owner_user_id=owner,
                provider=DUBBING_PROVIDER,
                model_group="retired",
            ),
            "MODEL_GROUP_UNKNOWN",
            "retired",
        ),
    )
    for job, code, names in failing_cases:
        stored = await repo.create(job)
        await module.queue.run_submit(str(stored.id))
        failed = await repo.get(stored.id, owner=owner)
        assert (failed.status, failed.error_code) == (STATUS_FAILED, code)
        assert failed.error_message is not None and names in failed.error_message
    assert sent == []

    legacy = await repo.create(
        make_job(video_request(), owner_user_id=owner, provider=VIDEO_PROVIDER)
    )
    assert (legacy.model_group, legacy.upstream_model) == (None, None)
    await module.queue.run_submit(str(legacy.id))
    assert (await repo.get(legacy.id, owner=owner)).status == STATUS_SUBMITTED
    (request,) = sent
    assert request.headers["X-API-Key"] == "vk-default"
    assert json.loads(request.content)["model"] == MODEL


async def test_http_model_group_assignment_applies_immediately_and_blocks_retired_group(
    base_env: None, engine: AsyncEngine, pg_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in MEDIA_ENVS.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("VIDEO_API_KEY_MKT", "vk-mkt")
    config = config_with_media()
    config = config.model_copy(
        update={
            "model_groups": {
                **(config.model_groups or {}),
                MKT: ModelGroupSection(
                    video_api_key_env="VIDEO_API_KEY_MKT", video_models={"seedance": "mkt-seedance"}
                ),
            }
        }
    )
    grouped_app = build_app(
        config,
        engine=engine,
        object_store=MemoryObjectStore(),
        queue_connector=InMemoryConnector(),
        media_codec=SOFTWARE,
    )
    video_body = {
        "model": "seedance",
        "prompt": "一只猫跳上窗台",
        "aspect_ratio": "16:9",
        "seconds": 5,
        "user_name": "logan",
    }

    async with make_client(grouped_app) as root, make_client(grouped_app) as user:
        await register_and_login(root, username="root", email="root@example.com")
        await set_roles_in_db(pg_url, "root@example.com", ["root"])
        user_id = await login_as_editor(user, pg_url, username="logan")

        for group, expected in ((MKT, (MKT, "mkt-seedance")), (None, (None, "seedance"))):
            picked = await root.put(f"/users/{user_id}/model-group", json={"modelGroup": group})
            assert picked.status_code == 200 and picked.json()["user"]["modelGroup"] == group
            resp = await user.post("/generations/video", json=video_body)
            assert resp.status_code == 202, resp.text
            async with engine.connect() as conn:
                row = (
                    await conn.execute(
                        text(
                            "SELECT model_group, upstream_model FROM iclip.generation_jobs"
                            " WHERE id = :id"
                        ),
                        {"id": uuid.UUID(resp.json()["task_id"])},
                    )
                ).one()
            assert (row.model_group, row.upstream_model) == expected

        # Retired group rejected with 409 without creating a row
        await set_model_group_in_db(pg_url, user_id, "retired")
        async with engine.connect() as conn:
            before = int(
                (
                    await conn.execute(text("SELECT count(*) FROM iclip.generation_jobs"))
                ).scalar_one()
            )
        refused = await user.post("/generations/video", json=video_body)
        assert (refused.status_code, refused.json()["code"]) == (409, "model_group_unavailable")
        assert "retired" in refused.json()["detail"]
        async with engine.connect() as conn:
            after = int(
                (
                    await conn.execute(text("SELECT count(*) FROM iclip.generation_jobs"))
                ).scalar_one()
            )
        assert after == before
