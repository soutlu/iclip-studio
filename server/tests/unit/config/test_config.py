from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError

from iclip.config import RuntimeConfig, load_runtime_config, resolve_settings
from tests.unit.config.fixtures import (
    DB_URL,
    DEFAULT,
    DEFAULT_GROUP,
    ENHANCE,
    MEDIA,
    MEDIA_ON,
    MOVED_TO_CONFIG,
    MUSIC,
    OBJECT_STORE,
    OBJECT_STORE_KEYS,
    RUNTIME_KEY,
    SPEECH,
    SSO,
    SUBTITLE,
    VALID,
    core_env,
    groups,
    media_env,
    with_enhance,
    write,
)

FULL = (
    VALID.replace('"http://runtime:7790"', '"http://runtime:7790/"')
    + SSO
    + "  pms_base_url: https://pms.example.test\n  root_email: root@example.test\n  oauth_name: corp_sso\n"
    + OBJECT_STORE
    + "  internal_endpoint: https://oss-internal.example.test\n"
    + MEDIA.replace(
        "allowed_models: [seedance, seedance-other]",
        "allowed_models: [seedance, seedance-other]\n    draft_complete_url: https://video.example.test/draft/complete\n"
        "    enhance:\n      submit_url: https://video.example.test/enhance\n      models: [video-enhance]\n      resolutions: [1080p]",
    )
    + groups(DEFAULT_GROUP)
    + "\nfinal_cut:\n  render_url: http://render:8080/\n  preview_origin: https://preview.example.test/\n"
)
RENDER_YAML = "\nfinal_cut:\n  render_url: http://render:8080\n"


@pytest.fixture
def cfg(tmp_path: Path) -> RuntimeConfig:
    return load_runtime_config(write(tmp_path, VALID))


def test_optional_features_are_off_when_their_sections_are_absent(
    cfg: RuntimeConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    core_env(monkeypatch)
    minimal = resolve_settings(cfg)
    assert (
        all(
            v is None
            for v in (
                minimal.sso,
                minimal.media_generation,
                minimal.object_store,
                minimal.iclip_studio,
                minimal.product_catalog,
                minimal.catalog_images,
                minimal.catalog_style,
                minimal.buffer,
                minimal.final_cut_render,
                minimal.final_cut_preview_origin,
            )
        )
        and not minimal.shot_tools_enabled
        and not minimal.ffmpeg_required
    )


def test_every_address_and_name_is_read_from_the_config_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    media_env(monkeypatch)
    full = resolve_settings(load_runtime_config(write(tmp_path, FULL)))
    assert full.sso is not None and (
        full.sso.base_url,
        full.sso.pms_base_url,
        full.sso.oauth_name,
    ) == ("https://sso.example.test", "https://pms.example.test", "corp_sso")
    assert full.object_store is not None and (
        full.object_store.bucket,
        full.object_store.internal_endpoint,
        full.object_store.access_key_id,
    ) == ("iclip", "https://oss-internal.example.test", "ak-test")
    assert full.media_generation is not None and full.media_generation.video_enhance is not None
    assert (
        full.media_generation.video_submit_url,
        full.media_generation.video_draft_complete_url,
        full.media_generation.video_enhance.submit_url,
        full.media_generation.video_allowed_models,
        full.media_generation.video_enhance.models,
        full.media_generation.video_api_key,
    ) == (
        "https://video.example.test/generate",
        "https://video.example.test/draft/complete",
        "https://video.example.test/enhance",
        ("seedance", "seedance-other"),
        ("video-enhance",),
        "vk",
    )
    assert [m.api_base for m in full.media_generation.image_models] == [
        "https://image.example.test/gateway/nano-banana-pro",
        "https://image.example.test/gateway/openai/gpt-image-2.5-flare-developer",
    ]
    assert full.final_cut_render is not None and (
        full.final_cut_render.url,
        full.final_cut_preview_origin,
        full.runtime_service.url,
        full.runtime_service.app_key,
    ) == (
        "http://render:8080",
        "https://preview.example.test",
        "http://runtime:7790",
        RUNTIME_KEY,
    )


@pytest.mark.parametrize(
    ("content", "match"),
    [
        pytest.param(VALID + "\nextra_section: {}\n", "extra_section", id="unknown-top-level-key"),
        pytest.param(
            VALID.replace("db: {schema: iclip}", "db: {schema: iclip, retries: 3}"),
            "retries",
            id="unknown-key-in-section",
        ),
        pytest.param(
            VALID.replace("security: {}", 'security: {cors_allow_origins: ["*"]}'),
            "cors",
            id="cors-wildcard",
        ),
        pytest.param(
            VALID.replace('"http://runtime:7790"', "ftp://runtime"),
            r"runtime\.url",
            id="runtime-url-not-http",
        ),
        pytest.param(
            VALID + MEDIA.replace("[seedance, seedance-other]", "[]"),
            "allowed_models",
            id="no-allowed-models",
        ),
        pytest.param(
            VALID + MEDIA.replace("[seedance, seedance-other]", "[seedance, seedance]"),
            r"video\.allowed_models 不能重复",
            id="duplicate-allowed-models",
        ),
        pytest.param(
            VALID + MEDIA.replace("[seedance, seedance-other]", "[seedance, '   ']"),
            "allowed_models",
            id="blank-allowed-model",
        ),
        pytest.param(
            MEDIA_ON.replace(
                "allowed_models: [seedance, seedance-other]",
                "allowed_models: [seedance, seedance-other]\n    draft_complete_url: '  '",
            ),
            "draft_complete_url",
            id="blank-draft-address",
        ),
        pytest.param(
            with_enhance(ENHANCE.replace("[1080p, 720p]", "[]")),
            "resolutions",
            id="enhance-no-resolutions",
        ),
        pytest.param(
            with_enhance(ENHANCE.replace("[1080p, 720p]", "[1080p, 1080p]")),
            "resolutions",
            id="enhance-duplicate-resolutions",
        ),
        pytest.param(
            with_enhance(ENHANCE.replace("[1080p, 720p]", "[4k]")),
            "resolutions",
            id="enhance-unknown-resolution",
        ),
        pytest.param(
            with_enhance(ENHANCE.replace("fps: 30", "fps: 90")), "fps", id="enhance-fps-too-high"
        ),
        pytest.param(
            with_enhance(ENHANCE.replace("[video-enhance, video-enhance-pro]", "[]")),
            "models",
            id="enhance-no-models",
        ),
        pytest.param(
            with_enhance(
                ENHANCE.replace("[video-enhance, video-enhance-pro]", "[video-enhance, '']")
            ),
            "models",
            id="enhance-blank-model",
        ),
        pytest.param(
            with_enhance(
                ENHANCE.replace(
                    "[video-enhance, video-enhance-pro]", "[video-enhance, video-enhance]"
                )
            ),
            r"enhance\.models 不能重复",
            id="enhance-duplicate-models",
        ),
        pytest.param(MEDIA_ON + "  speech: {url: ''}\n", "url", id="speech-blank-url"),
        pytest.param(
            MEDIA_ON + SPEECH + "    concurrency: 0\n", "concurrency", id="speech-zero-concurrency"
        ),
        pytest.param(
            VALID + "final_cut:\n  render_url: ftp://render\n",
            r"final_cut\.render_url",
            id="render-url-not-http",
        ),
        pytest.param(
            VALID + 'final_cut:\n  preview_origin: "https://preview.app.example.com/api"\n',
            "origin",
            id="preview-origin-with-path",
        ),
        pytest.param(
            VALID + 'final_cut:\n  preview_origin: "https://user@preview.app.example.com"\n',
            "origin",
            id="preview-origin-with-user",
        ),
        pytest.param(
            VALID + 'final_cut:\n  preview_origin: "null"\n', "origin", id="preview-origin-null"
        ),
        pytest.param(
            VALID + "video:\n  understanding_model: seed-vision\n",
            r"video 配置段已废弃",
            id="old-video-section",
        ),
        pytest.param(
            VALID + "iclip_studio:\n  breakdown_model: seed-omni\n",
            "breakdown_model",
            id="breakdown-model-no-longer-configured",
        ),
    ],
)
def test_invalid_configuration_is_refused_naming_the_field(
    tmp_path: Path, content: str, match: str
) -> None:
    with pytest.raises(ValidationError, match=match):
        load_runtime_config(write(tmp_path, content))


def test_resolve_names_every_missing_variable_at_once(cfg: RuntimeConfig) -> None:
    with pytest.raises(ValidationError) as missing_all:
        resolve_settings(cfg)
    assert "DATABASE_URL" in str(missing_all.value) and "AUTH_SECRET" in str(missing_all.value)


def test_resolve_rejects_non_asyncpg_url_without_echoing_it(
    cfg: RuntimeConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgresql://user:hunter2@db.test/iclip")
    monkeypatch.setenv("AUTH_SECRET", "s" * 32)
    with pytest.raises(ValidationError, match="asyncpg") as bad_db:
        resolve_settings(cfg)
    assert "hunter2" not in str(bad_db.value)


@pytest.mark.parametrize(
    ("bad_secret", "match"),
    [
        pytest.param("short", "32", id="short"),
        pytest.param("   ", "AUTH_SECRET", id="blank-counts-as-missing"),
    ],
)
def test_resolve_rejects_unusable_auth_secret(
    cfg: RuntimeConfig, monkeypatch: pytest.MonkeyPatch, bad_secret: str, match: str
) -> None:
    monkeypatch.setenv("DATABASE_URL", DB_URL)
    monkeypatch.setenv("AUTH_SECRET", bad_secret)
    with pytest.raises(ValidationError, match=match):
        resolve_settings(cfg)


RUNTIME_KEYS = [
    pytest.param("RUNTIME_APP_KEY", id="app-key"),
    pytest.param("RUNTIME_INTERNAL_TOKEN", id="internal-token"),
]


@pytest.mark.parametrize("name", RUNTIME_KEYS)
def test_startup_fails_naming_a_missing_runtime_key(
    cfg: RuntimeConfig, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    core_env(monkeypatch)
    monkeypatch.delenv(name)
    with pytest.raises(ValidationError, match=name):
        resolve_settings(cfg)


@pytest.mark.parametrize("name", RUNTIME_KEYS)
def test_a_short_runtime_key_fails_startup_without_echoing_it(
    cfg: RuntimeConfig, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    core_env(monkeypatch)
    monkeypatch.setenv(name, "too-short-runtime-key")
    with pytest.raises(ValidationError, match=name) as short:
        resolve_settings(cfg)
    assert "32" in str(short.value) and "too-short-runtime-key" not in str(short.value)


def test_the_object_store_section_turns_it_on_and_needs_both_keys(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core_env(monkeypatch)
    oss_cfg = load_runtime_config(write(tmp_path, VALID + OBJECT_STORE))
    with pytest.raises(ValidationError) as no_oss:
        resolve_settings(oss_cfg)
    assert "OSS_ACCESS_KEY_ID" in str(no_oss.value) and "OSS_ACCESS_KEY_SECRET" in str(no_oss.value)
    for k, v in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(k, v)
    assert resolve_settings(oss_cfg).object_store is not None


@pytest.mark.parametrize(
    ("content", "match"),
    [
        pytest.param(VALID + MEDIA + DEFAULT, "object_store", id="media-without-object-store"),
        pytest.param(
            VALID + "iclip_studio: {}\n", "object_store", id="studio-without-object-store"
        ),
        pytest.param(
            VALID + "catalog_images:\n  url: https://catalog.example.test/images\n",
            "object_store",
            id="catalog-images-without-object-store",
        ),
        pytest.param(
            VALID + RENDER_YAML,
            r"object_store.*media_generation|media_generation.*object_store",
            id="render-without-either",
        ),
        pytest.param(
            VALID + OBJECT_STORE + RENDER_YAML, "media_generation", id="render-without-media"
        ),
    ],
)
def test_a_section_without_the_sections_it_needs_fails_loudly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, content: str, match: str
) -> None:
    media_env(monkeypatch)
    with pytest.raises(RuntimeError, match=match):
        resolve_settings(load_runtime_config(write(tmp_path, content)))


def test_shot_video_without_media_generation_names_what_it_lacks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    media_env(monkeypatch)
    shot_only = resolve_settings(
        load_runtime_config(write(tmp_path, VALID + OBJECT_STORE + "\nshot_video: {}\n"))
    )
    assert (
        shot_only.shot_tools_missing == ("media_generation",) and not shot_only.shot_tools_enabled
    )


def test_preview_origin_is_read_as_a_bare_origin(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core_env(monkeypatch)
    settings = resolve_settings(
        load_runtime_config(
            write(tmp_path, VALID + 'final_cut:\n  preview_origin: " http://p.test:3014/ "\n')
        )
    )
    assert settings.final_cut_preview_origin == "http://p.test:3014"


def test_breakdown_concurrency_is_read_as_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    media_env(monkeypatch)
    settings = resolve_settings(
        load_runtime_config(
            write(tmp_path, VALID + OBJECT_STORE + "iclip_studio:\n  breakdown_concurrency: 3\n")
        )
    )
    assert settings.iclip_studio is not None and settings.iclip_studio.breakdown_concurrency == 3


def test_the_product_catalog_section_turns_it_on_and_needs_its_database_url(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core_env(monkeypatch)
    pc_cfg = load_runtime_config(write(tmp_path, VALID + "\nproduct_catalog: {}\n"))
    with pytest.raises(ValidationError, match="PRODUCT_CATALOG_DATABASE_URL"):
        resolve_settings(pc_cfg)
    monkeypatch.setenv("PRODUCT_CATALOG_DATABASE_URL", "postgresql+asyncpg://pdm.test/pdm")
    assert resolve_settings(pc_cfg).product_catalog is not None


def test_a_product_catalog_url_without_its_section_fails_startup(
    cfg: RuntimeConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    core_env(monkeypatch)
    monkeypatch.setenv("PRODUCT_CATALOG_DATABASE_URL", "postgresql+asyncpg://pdm.test/pdm")
    with pytest.raises(RuntimeError, match=r"PRODUCT_CATALOG_DATABASE_URL.*product_catalog: \{\}"):
        resolve_settings(cfg)


def test_the_buffer_section_turns_it_on_and_needs_its_api_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core_env(monkeypatch)
    buffer_cfg = load_runtime_config(
        write(tmp_path, VALID + "\nbuffer: {organization_id: ' org-fake-1 '}\n")
    )
    with pytest.raises(ValidationError, match="BUFFER_API_KEY"):
        resolve_settings(buffer_cfg)
    monkeypatch.setenv("BUFFER_API_KEY", " buffer-test-key ")
    settings = resolve_settings(buffer_cfg)
    assert settings.buffer is not None
    assert (settings.buffer.api_key, settings.buffer.organization_id) == (
        "buffer-test-key",
        "org-fake-1",
    )


def test_the_buffer_section_needs_its_organization(tmp_path: Path) -> None:
    for section in ("buffer: {}", "buffer: {organization_id: '  '}"):
        with pytest.raises(ValidationError, match="organization_id"):
            load_runtime_config(write(tmp_path, f"{VALID}\n{section}\n"))


def test_without_the_buffer_section_its_api_key_is_not_read(
    cfg: RuntimeConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    core_env(monkeypatch)
    monkeypatch.setenv("BUFFER_API_KEY", "buffer-test-key")
    assert resolve_settings(cfg).buffer is None


@pytest.mark.parametrize("missing", ["FEISHU_FEEDBACK_WEBHOOK_URL", "FEISHU_FEEDBACK_SECRET"])
def test_the_feishu_feedback_section_needs_its_webhook_and_secret(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, missing: str
) -> None:
    core_env(monkeypatch)
    feishu_cfg = load_runtime_config(write(tmp_path, VALID + "\nfeishu_feedback: {}\n"))
    monkeypatch.setenv("FEISHU_FEEDBACK_WEBHOOK_URL", "https://open.feishu.example/hook/test-token")
    monkeypatch.setenv("FEISHU_FEEDBACK_SECRET", " test-secret ")
    settings = resolve_settings(feishu_cfg)
    assert settings.feishu_feedback is not None
    assert (settings.feishu_feedback.webhook_url, settings.feishu_feedback.secret) == (
        "https://open.feishu.example/hook/test-token",
        "test-secret",
    )
    monkeypatch.delenv(missing)
    with pytest.raises(ValidationError, match=missing):
        resolve_settings(feishu_cfg)


def test_without_the_feishu_feedback_section_it_is_off(
    cfg: RuntimeConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    core_env(monkeypatch)
    monkeypatch.setenv("FEISHU_FEEDBACK_WEBHOOK_URL", "https://open.feishu.example/hook/test-token")
    monkeypatch.setenv("FEISHU_FEEDBACK_SECRET", "test-secret")
    assert resolve_settings(cfg).feishu_feedback is None


@pytest.mark.parametrize(
    ("secs", "exp"),
    [
        pytest.param("", (None, None, None), id="none"),
        pytest.param(SUBTITLE, ("asr-default", None, None), id="subtitle"),
        pytest.param(MUSIC, (None, "music-default", None), id="music"),
        pytest.param(SPEECH, (None, None, "dub-default"), id="speech"),
        pytest.param(
            SUBTITLE + MUSIC + SPEECH,
            ("asr-default", "music-default", "dub-default"),
            id="all-three",
        ),
    ],
)
def test_subtitles_music_and_speech_each_turn_on_with_their_section(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    secs: str,
    exp: tuple[str | None, str | None, str | None],
) -> None:
    media_env(monkeypatch)
    for k, v in (
        ("ASR_KEY_DEFAULT", "asr-default"),
        ("MUSIC_KEY_DEFAULT", " music-default "),
        ("SPEECH_KEY_DEFAULT", "dub-default"),
    ):
        monkeypatch.setenv(k, v)
    media = resolve_settings(
        load_runtime_config(write(tmp_path, MEDIA_ON + secs + DEFAULT))
    ).media_generation
    assert media is not None
    d = media.default_model_group
    assert (d.subtitle_api_key, d.music_api_key, d.speech_api_key) == exp


@pytest.mark.parametrize("blank", [pytest.param("", id="empty"), pytest.param("  ", id="blank")])
def test_an_empty_moved_variable_is_ignored(
    cfg: RuntimeConfig, monkeypatch: pytest.MonkeyPatch, blank: str
) -> None:
    core_env(monkeypatch)
    for name in MOVED_TO_CONFIG:
        monkeypatch.setenv(name, blank)
    assert resolve_settings(cfg).runtime_service.url == "http://runtime:7790"


def test_every_variable_moved_into_the_config_file_is_listed_at_once(
    cfg: RuntimeConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    core_env(monkeypatch)
    for name in MOVED_TO_CONFIG:
        monkeypatch.setenv(name, "https://left-over.example.test")
    with pytest.raises(RuntimeError) as moved:
        resolve_settings(cfg)
    lines = str(moved.value).splitlines()
    assert len(lines) == len(MOVED_TO_CONFIG) and all(
        name in line and path in line
        for line, (name, path) in zip(lines, MOVED_TO_CONFIG.items(), strict=True)
    )
