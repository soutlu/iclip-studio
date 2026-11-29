from __future__ import annotations

from pathlib import Path

import pytest

DB_URL = "postgresql+asyncpg://x"

MOVED_TO_CONFIG = {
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

MANIFEST = (
    *MOVED_TO_CONFIG,
    "DATABASE_URL",
    "AUTH_SECRET",
    "VIDEO_API_KEY",
    "OSS_ACCESS_KEY_ID",
    "OSS_ACCESS_KEY_SECRET",
    "PRODUCT_CATALOG_DATABASE_URL",
    "QWEN_SUBTITLE_API_KEY",
    "QWEN_MUSIC_API_KEY",
    "QWEN_SPEECH_API_KEY",
    "VIDEO_API_KEY_DEFAULT",
    "ASR_KEY_DEFAULT",
    "MUSIC_KEY_DEFAULT",
    "SPEECH_KEY_DEFAULT",
    "VIDEO_API_KEY_MKT",
    "QWEN_SUBTITLE_API_KEY_MKT",
    "QWEN_MUSIC_API_KEY_MKT",
    "QWEN_SPEECH_API_KEY_MKT",
    "VIDEO_API_KEY_ECOM",
    "RUNTIME_INTERNAL_TOKEN",
    "RUNTIME_APP_KEY",
)

VALID = """
app: {name: t}
db: {schema: iclip}
security: {}
runtime: {url: "http://runtime:7790"}
ops: {log_level: INFO}
"""

RUNTIME_KEY = "runtime-app-key-for-config-tests-0123"
INTERNAL_TOKEN = "runtime-internal-token-for-config-0123"

SSO = """
sso:
  app_name: iclip
  base_url: https://sso.example.test
  redirect_url: https://app.example.test/auth/sso/landing
"""

OBJECT_STORE = """
object_store:
  bucket: iclip
  endpoint: https://oss.example.test
  public_url_base: https://cdn.example.test
"""

OBJECT_STORE_KEYS = {"OSS_ACCESS_KEY_ID": "ak-test", "OSS_ACCESS_KEY_SECRET": "sk-test"}

MEDIA = """
media_generation:
  video:
    submit_url: https://video.example.test/generate
    status_base_url: https://video.example.test/tasks
    model: seedance
    allowed_models: [seedance, seedance-other]
  image:
    api_base: https://image.example.test/gateway
    env: test
    text_to_image_task: text-to-image
    image_edit_task: image-edit
    default: nano_banana_pro
    models:
      nano_banana_pro:
        route: nano-banana-pro
        concurrency: 4
      gpt-image-2.5:
        route: openai/gpt-image-2.5-flare-developer
        concurrency: 2
        text_to_image_task: text-to-image
        image_edit_task: edit
"""

DEFAULT_GROUP = """  default:
    video_api_key_env: VIDEO_API_KEY_DEFAULT
    subtitle_api_key_env: ASR_KEY_DEFAULT
    music_api_key_env: MUSIC_KEY_DEFAULT
    speech_api_key_env: SPEECH_KEY_DEFAULT
    video_models:
      seedance: default-seedance
      seedance-other: default-seedance-other
"""

MKT_GROUP = """  mkt:
    video_api_key_env: VIDEO_API_KEY_MKT
    subtitle_api_key_env: QWEN_SUBTITLE_API_KEY_MKT
    music_api_key_env: QWEN_MUSIC_API_KEY_MKT
    speech_api_key_env: QWEN_SPEECH_API_KEY_MKT
    video_models:
      seedance: mkt-seedance
      seedance-other: mkt-seedance-other
"""

ECOM_GROUP = """  ecom:
    video_api_key_env: VIDEO_API_KEY_ECOM
    video_models:
      seedance: ecom-seedance
      seedance-other: ecom-seedance-other
"""


def groups(*entries: str) -> str:
    return "model_groups:\n" + "".join(entries)


DEFAULT = groups(DEFAULT_GROUP)
GROUPS = groups(DEFAULT_GROUP, MKT_GROUP, ECOM_GROUP)
MEDIA_ON = VALID + OBJECT_STORE + MEDIA
MEDIA_KEYS = {**OBJECT_STORE_KEYS, "VIDEO_API_KEY_DEFAULT": "vk-default"}

ENHANCE = """
    enhance:
      submit_url: https://video.example.test/enhance
      model: video-enhance
      resolutions: [1080p, 720p]
      fps: 30"""

SUBTITLE = """  subtitle:
    url: https://asr.example.test/api/v1/services/aigc/multimodal-generation/generation
"""
MUSIC = """  music:
    url: https://music.example.test/api/v1/services/audio/tts/SpeechSynthesizer
"""
SPEECH = """  speech:
    url: https://tts.example.test/api/v1/services/audio/tts/SpeechSynthesizer
"""


def write(tmp_path: Path, content: str) -> Path:
    path = tmp_path / "config.yaml"
    path.write_text(content, encoding="utf-8")
    return path


def core_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", DB_URL)
    monkeypatch.setenv("AUTH_SECRET", "s" * 32)
    monkeypatch.setenv("RUNTIME_APP_KEY", RUNTIME_KEY)
    monkeypatch.setenv("RUNTIME_INTERNAL_TOKEN", INTERNAL_TOKEN)


def media_env(monkeypatch: pytest.MonkeyPatch) -> None:
    core_env(monkeypatch)
    for name, value in MEDIA_KEYS.items():
        monkeypatch.setenv(name, value)


def with_enhance(enhance: str = ENHANCE) -> str:
    return MEDIA_ON.replace(
        "allowed_models: [seedance, seedance-other]",
        "allowed_models: [seedance, seedance-other]" + enhance,
    )
