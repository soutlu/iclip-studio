from __future__ import annotations

from collections.abc import MutableMapping
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from procrastinate.testing import InMemoryConnector
from pydantic import ValidationError
from structlog.testing import capture_logs

from iclip.app.bootstrap import build_app
from iclip.config import (
    AppSection,
    BufferSection,
    DbSection,
    ImageGenerationSection,
    ImageModelSection,
    MediaGenerationSection,
    ModelGroupSection,
    MusicSection,
    ObjectStoreSection,
    OpsSection,
    RuntimeConfig,
    RuntimeServiceSection,
    SecuritySection,
    SpeechSection,
    SubtitleSection,
    VideoGenerationSection,
)
from iclip.config.models import IclipStudioSection, ShotVideoSection
from iclip.domains.generation.video_model_groups import GroupVideoModels
from iclip.platform.db.engine import build_engine
from iclip.platform.media.codec import SOFTWARE, VIDEOTOOLBOX, MediaCodec
from tests.helpers.generation import MemoryObjectStore

INTERNAL_HEADERS = {"Authorization": f"Bearer {'i' * 32}"}


def _minimal() -> RuntimeConfig:
    return RuntimeConfig(
        app=AppSection(name="t"),
        db=DbSection(schema="iclip"),
        security=SecuritySection(),
        runtime=RuntimeServiceSection(url="http://runtime.test"),
        ops=OpsSection(log_level="WARNING"),
    )


def _with_media() -> RuntimeConfig:
    return _minimal().model_copy(
        update={
            "object_store": ObjectStoreSection(
                bucket="iclip", endpoint="https://oss.test", public_url_base="https://cdn.test"
            ),
            "model_groups": {
                "default": ModelGroupSection(
                    subtitle_api_key_env="QWEN_SUBTITLE_API_KEY",
                    music_api_key_env="QWEN_MUSIC_API_KEY",
                    speech_api_key_env="QWEN_SPEECH_API_KEY",
                )
            },
            "media_generation": MediaGenerationSection(
                video=VideoGenerationSection(
                    submit_url="https://video.test/generate",
                    status_base_url="https://video.test/tasks",
                    allowed_models=("seedance-2-5",),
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


def _engine():
    return build_engine("postgresql+asyncpg://iclip:iclip@localhost:5432/nowhere")


def _keep_logging(
    _level: str,
    _fmt: str,
    *,
    token_path_prefixes: tuple[str, ...],
    query_stripped_paths: tuple[str, ...],
) -> None: ...


def _codec_choices(logs: list[MutableMapping[str, Any]]) -> list[tuple[Any, ...]]:
    return [
        (log["codec"], log["hardware"], log["compose_concurrency"], log["breakdown_concurrency"])
        for log in logs
        if log["event"] == "本地视频编解码已选定"
    ]


def _draft_models(started: Started) -> list[str]:
    """一个分到了 seedance-2-5 的组在出片栏里看到的样片模型。"""

    assigned = GroupVideoModels(
        group="default", models=("seedance-2-5",), default="seedance-2-5", enhance=None
    )
    return started.app.state.generation.service.video_models_of(assigned).draft_models


def _client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


@dataclass
class Started:
    app: FastAPI
    logs: list[MutableMapping[str, Any]]
    probes: int


@pytest.fixture
def base_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for k, v in (
        ("DATABASE_URL", "postgresql+asyncpg://iclip:iclip@localhost:5432/nowhere"),
        ("AUTH_SECRET", "s" * 32),
        ("RUNTIME_APP_KEY", "r" * 32),
        ("RUNTIME_INTERNAL_TOKEN", "i" * 32),
        ("OSS_ACCESS_KEY_ID", "ak"),
        ("OSS_ACCESS_KEY_SECRET", "sk"),
    ):
        monkeypatch.setenv(k, v)
    for name in (
        "VIDEO_API_KEY",
        "BUFFER_API_KEY",
        "QWEN_SUBTITLE_API_KEY",
        "QWEN_MUSIC_API_KEY",
        "QWEN_SPEECH_API_KEY",
    ):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def video_only_media(base_env: None, monkeypatch: pytest.MonkeyPatch) -> Started:
    monkeypatch.setenv("VIDEO_API_KEY", "vk")
    monkeypatch.setattr("iclip.app.bootstrap.configure_logging", _keep_logging)
    monkeypatch.setattr("iclip.app.bootstrap.ffmpeg_available", lambda: True)
    probes: list[None] = []

    def probe() -> MediaCodec:
        probes.append(None)
        return VIDEOTOOLBOX

    monkeypatch.setattr("iclip.app.bootstrap.detect_codec", probe)
    with capture_logs() as logs:
        app = build_app(
            _with_media().model_copy(update={"iclip_studio": IclipStudioSection()}),
            engine=_engine(),
            object_store=MemoryObjectStore(),
        )
    return Started(app, logs, len(probes))


@pytest.fixture
def full_media(base_env: None, monkeypatch: pytest.MonkeyPatch) -> Started:
    for k, v in (
        ("VIDEO_API_KEY", "vk"),
        ("QWEN_SUBTITLE_API_KEY", "sk-asr"),
        ("QWEN_MUSIC_API_KEY", "sk-music"),
        ("QWEN_SPEECH_API_KEY", "sk-dub"),
    ):
        monkeypatch.setenv(k, v)
    monkeypatch.setattr("iclip.app.bootstrap.ffmpeg_available", lambda: True)
    monkeypatch.setattr("iclip.app.bootstrap.configure_logging", _keep_logging)

    base = _with_media()
    assert base.media_generation is not None
    full = base.model_copy(
        update={
            "media_generation": base.media_generation.model_copy(
                update={
                    "compose_concurrency": 1,
                    "video": base.media_generation.video.model_copy(
                        update={"draft_complete_url": "https://video.test/draft/complete"}
                    ),
                    "subtitle": SubtitleSection(url="https://asr.test/generation"),
                    "music": MusicSection(url="https://music.test/SpeechSynthesizer"),
                    "speech": SpeechSection(url="https://tts.test/SpeechSynthesizer"),
                }
            ),
            "shot_video": ShotVideoSection(),
            "iclip_studio": IclipStudioSection(breakdown_concurrency=3),
        }
    )
    with capture_logs() as logs:
        app = build_app(
            full, engine=_engine(), object_store=MemoryObjectStore(), media_codec=SOFTWARE
        )
    return Started(app, logs, 0)


@pytest.mark.parametrize(
    "missing",
    [
        pytest.param("RUNTIME_APP_KEY", id="app-key"),
        pytest.param("RUNTIME_INTERNAL_TOKEN", id="internal-token"),
    ],
)
def test_startup_fails_without_the_runtime_service_keys(
    base_env: None, monkeypatch: pytest.MonkeyPatch, missing: str
) -> None:
    monkeypatch.delenv(missing)

    with pytest.raises(ValidationError, match=missing):
        build_app(_minimal(), engine=_engine())


async def test_without_media_generation_nothing_is_probed_and_the_media_routes_are_absent(
    base_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    def forbid_probe() -> MediaCodec:
        raise AssertionError("不用 ffmpeg 的部署不该跑编解码探测")

    monkeypatch.setattr("iclip.app.bootstrap.detect_codec", forbid_probe)
    app = build_app(
        _minimal().model_copy(update={"shot_video": ShotVideoSection()}), engine=_engine()
    )
    async with _client(app) as client:
        assert (await client.post("/generations", json={})).status_code == 404
        services = await client.get("/internal/runtime/plugins/services", headers=INTERNAL_HEADERS)
        assert services.status_code == 200 and services.json() == {
            "shot_video": None,
            "video_breakdown": False,
        }


BUFFER_OFF = "未配置 Buffer，不能发布交付视频，已发布帖子的数据也不会自动更新"
PUBLISH_OFF = "未配置对象存储，不能发布交付视频到 TikTok"


def test_without_buffer_the_app_starts_without_a_metrics_queue(
    base_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("iclip.app.bootstrap.configure_logging", _keep_logging)
    with capture_logs() as logs:
        app = build_app(_minimal(), engine=_engine())
    assert (app.state.publishing.queue, app.state.publishing.publisher) == (None, None)
    assert BUFFER_OFF in {log["event"] for log in logs}


def test_with_buffer_but_no_object_store_metrics_run_and_publishing_is_off(
    base_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("BUFFER_API_KEY", "buffer-test-key")
    monkeypatch.setattr("iclip.app.bootstrap.configure_logging", _keep_logging)
    with capture_logs() as logs:
        app = build_app(
            _minimal().model_copy(update={"buffer": BufferSection(organization_id="org-fake")}),
            engine=_engine(),
            queue_connector=InMemoryConnector(),
        )
    assert app.state.publishing.queue is not None
    assert app.state.publishing.publisher is None
    events = {log["event"] for log in logs}
    assert BUFFER_OFF not in events and PUBLISH_OFF in events


def test_media_generation_without_ffmpeg_fails_at_startup(
    base_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("VIDEO_API_KEY", "vk")
    monkeypatch.setattr("iclip.app.bootstrap.configure_logging", _keep_logging)
    monkeypatch.setattr("iclip.app.bootstrap.ffmpeg_available", lambda: False)

    with pytest.raises(RuntimeError, match="ffmpeg"):
        build_app(_with_media(), engine=_engine(), object_store=MemoryObjectStore())


def test_without_an_injected_codec_the_startup_probe_chooses_once_with_hardware_defaults(
    video_only_media: Started,
) -> None:
    assert video_only_media.probes == 1
    assert _codec_choices(video_only_media.logs) == [("videotoolbox", True, 4, 4)]


def test_startup_says_which_subfeatures_are_off_and_drafts_stay_off_without_their_address(
    video_only_media: Started,
) -> None:
    assert {"字幕识别未启用", "音乐生成未启用", "配音未启用"} <= {
        log["event"] for log in video_only_media.logs
    }
    assert _draft_models(video_only_media) == []


@pytest.mark.parametrize(
    "path",
    [
        pytest.param("/generations/subtitles", id="subtitles"),
        pytest.param("/generations/music", id="music"),
        pytest.param("/generations/dubbings", id="dubbings"),
    ],
)
async def test_subfeature_routes_are_mounted_even_when_the_subfeature_is_off(
    video_only_media: Started, path: str
) -> None:
    async with _client(video_only_media.app) as client:
        assert (await client.post(path, json={})).status_code == 401


async def test_plugin_services_offer_breakdown_without_shot_video_when_only_studio_is_on(
    video_only_media: Started,
) -> None:
    async with _client(video_only_media.app) as client:
        services = await client.get("/internal/runtime/plugins/services", headers=INTERNAL_HEADERS)
        assert services.json() == {"shot_video": None, "video_breakdown": True}


def test_local_queues_take_the_written_concurrency_with_an_injected_codec(
    full_media: Started,
) -> None:
    assert _codec_choices(full_media.logs) == [("software", False, 1, 3)]


def test_configured_subfeatures_start_without_off_notices_and_drafts_switch_on(
    full_media: Started,
) -> None:
    assert not (
        {log["event"] for log in full_media.logs}
        & {"字幕识别未启用", "音乐生成未启用", "配音未启用"}
    )
    assert _draft_models(full_media) == ["seedance-2-5"]


async def test_plugin_services_offer_shot_video_image_models_and_breakdown_when_all_are_on(
    full_media: Started,
) -> None:
    async with _client(full_media.app) as client:
        services = await client.get("/internal/runtime/plugins/services", headers=INTERNAL_HEADERS)
        assert services.json() == {
            "shot_video": {"image_models": ["nano_banana_pro"]},
            "video_breakdown": True,
        }
