from __future__ import annotations

import httpx
import pytest
from fastapi import FastAPI

from iclip.app.bootstrap import build_app
from iclip.config import (
    AppSection,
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
from iclip.platform.media.codec import SOFTWARE, MediaCodec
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


def _draft_models(app: FastAPI) -> list[str]:
    """一个分到了 seedance-2-5 的组在出片栏里看到的样片模型。"""

    assigned = GroupVideoModels(
        group="default", models=("seedance-2-5",), default="seedance-2-5", enhance=None
    )
    return app.state.generation.service.video_models_of(assigned).draft_models


def _client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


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
        "QWEN_SUBTITLE_API_KEY",
        "QWEN_MUSIC_API_KEY",
        "QWEN_SPEECH_API_KEY",
    ):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def video_only_media(base_env: None, monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    monkeypatch.setenv("VIDEO_API_KEY", "vk")
    monkeypatch.setattr("iclip.app.bootstrap.configure_logging", _keep_logging)
    monkeypatch.setattr("iclip.app.bootstrap.ffmpeg_available", lambda: True)
    return build_app(
        _with_media().model_copy(update={"iclip_studio": IclipStudioSection()}),
        engine=_engine(),
        object_store=MemoryObjectStore(),
        media_codec=SOFTWARE,
    )


@pytest.fixture
def full_media(base_env: None, monkeypatch: pytest.MonkeyPatch) -> FastAPI:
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
                    "video": base.media_generation.video.model_copy(
                        update={"draft_complete_url": "https://video.test/draft/complete"}
                    ),
                    "subtitle": SubtitleSection(url="https://asr.test/generation"),
                    "music": MusicSection(url="https://music.test/SpeechSynthesizer"),
                    "speech": SpeechSection(url="https://tts.test/SpeechSynthesizer"),
                }
            ),
            "shot_video": ShotVideoSection(),
            "iclip_studio": IclipStudioSection(),
        }
    )
    return build_app(full, engine=_engine(), object_store=MemoryObjectStore(), media_codec=SOFTWARE)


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


def test_media_generation_without_ffmpeg_fails_at_startup(
    base_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("VIDEO_API_KEY", "vk")
    monkeypatch.setattr("iclip.app.bootstrap.configure_logging", _keep_logging)
    monkeypatch.setattr("iclip.app.bootstrap.ffmpeg_available", lambda: False)

    with pytest.raises(RuntimeError, match="ffmpeg"):
        build_app(_with_media(), engine=_engine(), object_store=MemoryObjectStore())


def test_drafts_stay_off_without_their_address(video_only_media: FastAPI) -> None:
    assert _draft_models(video_only_media) == []


async def test_plugin_services_offer_breakdown_without_shot_video_when_only_studio_is_on(
    video_only_media: FastAPI,
) -> None:
    async with _client(video_only_media) as client:
        services = await client.get("/internal/runtime/plugins/services", headers=INTERNAL_HEADERS)
        assert services.json() == {"shot_video": None, "video_breakdown": True}


def test_drafts_switch_on_with_their_address(full_media: FastAPI) -> None:
    assert _draft_models(full_media) == ["seedance-2-5"]


async def test_plugin_services_offer_shot_video_image_models_and_breakdown_when_all_are_on(
    full_media: FastAPI,
) -> None:
    async with _client(full_media) as client:
        services = await client.get("/internal/runtime/plugins/services", headers=INTERNAL_HEADERS)
        assert services.json() == {
            "shot_video": {"image_models": ["nano_banana_pro"]},
            "video_breakdown": True,
        }
