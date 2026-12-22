from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError

from iclip.config import (
    ResolvedFeishuFeedback,
    RuntimeConfig,
    load_runtime_config,
    resolve_settings,
)
from tests.unit.config.fixtures import (
    DB_URL,
    DEFAULT,
    ENHANCE,
    MEDIA,
    OBJECT_STORE,
    OBJECT_STORE_KEYS,
    VALID,
    core_env,
    media_env,
    with_enhance,
    write,
)

RENDER_YAML = "\nfinal_cut:\n  render_url: http://render:8080\n"


@pytest.fixture
def cfg(tmp_path: Path) -> RuntimeConfig:
    return load_runtime_config(write(tmp_path, VALID))


def test_image_addresses_are_joined_and_trailing_slashes_are_dropped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    media_env(monkeypatch)
    content = (
        VALID.replace('"http://runtime:7790"', '"http://runtime:7790/"')
        + OBJECT_STORE
        + MEDIA
        + "\nfinal_cut:\n  render_url: http://render:8080/\n  preview_origin: https://preview.example.test/\n"
    )
    settings = resolve_settings(load_runtime_config(write(tmp_path, content)))
    assert settings.media_generation is not None
    assert [m.api_base for m in settings.media_generation.image_models] == [
        "https://image.example.test/gateway/nano-banana-pro",
        "https://image.example.test/gateway/openai/gpt-image-2.5-flare-developer",
    ]
    assert settings.final_cut_render is not None and (
        settings.final_cut_render.url,
        settings.final_cut_preview_origin,
        settings.runtime_service.url,
    ) == ("http://render:8080", "https://preview.example.test", "http://runtime:7790")


@pytest.mark.parametrize(
    ("content", "match"),
    [
        pytest.param(VALID + "\nextra_section: {}\n", "extra_section", id="unknown-top-level-key"),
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
            VALID + MEDIA.replace("[seedance, seedance-other]", "[seedance, seedance]"),
            r"video\.allowed_models 不能重复",
            id="duplicate-allowed-models",
        ),
        pytest.param(
            with_enhance(ENHANCE.replace("[1080p, 720p]", "[1080p, 1080p]")),
            "resolutions",
            id="enhance-duplicate-resolutions",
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


@pytest.mark.parametrize(
    "missing",
    [
        "FEISHU_FEEDBACK_WEBHOOK_URL",
        "FEISHU_FEEDBACK_SECRET",
        "FEISHU_APP_ID",
        "FEISHU_APP_SECRET",
    ],
)
def test_the_feishu_feedback_section_needs_its_webhook_and_app_keys(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, missing: str
) -> None:
    core_env(monkeypatch)
    feishu_cfg = load_runtime_config(write(tmp_path, VALID + "\nfeishu_feedback: {}\n"))
    monkeypatch.setenv("FEISHU_FEEDBACK_WEBHOOK_URL", "https://open.feishu.example/hook/test-token")
    monkeypatch.setenv("FEISHU_FEEDBACK_SECRET", " test-secret ")
    monkeypatch.setenv("FEISHU_APP_ID", "test-app-id")
    monkeypatch.setenv("FEISHU_APP_SECRET", " test-app-secret ")
    settings = resolve_settings(feishu_cfg)
    assert settings.feishu_feedback is not None
    assert settings.feishu_feedback == ResolvedFeishuFeedback(
        webhook_url="https://open.feishu.example/hook/test-token",
        secret="test-secret",
        app_id="test-app-id",
        app_secret="test-app-secret",
    )
    monkeypatch.delenv(missing)
    with pytest.raises(ValidationError, match=missing):
        resolve_settings(feishu_cfg)
