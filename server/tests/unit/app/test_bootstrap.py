from __future__ import annotations

import httpx
import pytest
from pydantic import ValidationError
from structlog.testing import capture_logs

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
                    video_api_key_env="VIDEO_API_KEY",
                    subtitle_api_key_env="QWEN_SUBTITLE_API_KEY",
                    music_api_key_env="QWEN_MUSIC_API_KEY",
                    speech_api_key_env="QWEN_SPEECH_API_KEY",
                    video_models={"seedance-2-5": "seedance-2-5"},
                )
            },
            "media_generation": MediaGenerationSection(
                video=VideoGenerationSection(
                    submit_url="https://video.test/generate",
                    status_base_url="https://video.test/tasks",
                    model="seedance-2-5",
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


def _keep_logging(_level: str, _fmt: str, *, token_path_prefixes: tuple[str, ...]) -> None: ...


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


async def test_minimal_startup_checks_keys_skips_codec_probe_and_omits_media(
    base_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    for missing in ("RUNTIME_APP_KEY", "RUNTIME_INTERNAL_TOKEN"):
        with monkeypatch.context() as ctx:
            ctx.delenv(missing)
            with pytest.raises(ValidationError, match=missing):
                build_app(_minimal(), engine=_engine())

    def forbid_probe() -> MediaCodec:
        raise AssertionError("不用 ffmpeg 的部署不该跑编解码探测")

    monkeypatch.setattr("iclip.app.bootstrap.detect_codec", forbid_probe)
    app = build_app(
        _minimal().model_copy(update={"shot_video": ShotVideoSection()}), engine=_engine()
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.post("/generations", json={})).status_code == 404
        services = await client.get("/internal/runtime/plugins/services", headers=INTERNAL_HEADERS)
        assert services.status_code == 200 and services.json() == {
            "shot_video": None,
            "video_breakdown": False,
        }


async def test_media_startup_requires_ffmpeg_probes_codec_and_logs_disabled_subfeatures(
    base_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("VIDEO_API_KEY", "vk")
    monkeypatch.setattr("iclip.app.bootstrap.configure_logging", _keep_logging)
    monkeypatch.setattr("iclip.app.bootstrap.ffmpeg_available", lambda: False)
    with pytest.raises(RuntimeError, match="ffmpeg"):
        build_app(_with_media(), engine=_engine(), object_store=MemoryObjectStore())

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
    assert len(probes) == 1
    assert [
        (log["codec"], log["hardware"], log["compose_concurrency"], log["breakdown_concurrency"])
        for log in logs
        if log["event"] == "本地视频编解码已选定"
    ] == [("videotoolbox", True, 4, 4)]
    assert {"字幕识别未启用", "音乐生成未启用", "配音未启用"} <= {log["event"] for log in logs}
    assert app.state.generation.service.video_models().draft_models == []

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        for path in ("/generations/subtitles", "/generations/music", "/generations/dubbings"):
            assert (await client.post(path, json={})).status_code == 401
        services = await client.get("/internal/runtime/plugins/services", headers=INTERNAL_HEADERS)
        assert services.json() == {"shot_video": None, "video_breakdown": True}


async def test_media_startup_enables_all_subfeatures_and_respects_written_concurrency(
    base_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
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
    assert [
        (log["codec"], log["hardware"], log["compose_concurrency"], log["breakdown_concurrency"])
        for log in logs
        if log["event"] == "本地视频编解码已选定"
    ] == [("software", False, 1, 3)]
    assert not ({log["event"] for log in logs} & {"字幕识别未启用", "音乐生成未启用", "配音未启用"})
    assert app.state.generation.service.video_models().draft_models == ["seedance-2-5"]
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        services = await client.get("/internal/runtime/plugins/services", headers=INTERNAL_HEADERS)
        assert services.json() == {
            "shot_video": {"image_models": ["nano_banana_pro"]},
            "video_breakdown": True,
        }
