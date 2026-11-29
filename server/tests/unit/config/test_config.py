from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError

from iclip.config import load_runtime_config, resolve_settings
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
        "    enhance:\n      submit_url: https://video.example.test/enhance\n      model: video-enhance\n      resolutions: [1080p]",
    )
    + groups(
        DEFAULT_GROUP.replace(
            "seedance-other: default-seedance-other\n",
            "seedance-other: default-seedance-other\n      video-enhance: default-enhance\n",
        )
    )
    + "\nfinal_cut:\n  render_url: http://render:8080/\n  preview_origin: https://preview.example.test/\n"
)


def test_full_minimal_and_schema_validation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core_env(monkeypatch)
    minimal = resolve_settings(load_runtime_config(write(tmp_path, VALID)))
    assert (
        all(
            v is None
            for v in (
                minimal.sso,
                minimal.media_generation,
                minimal.object_store,
                minimal.iclip_studio,
                minimal.product_catalog,
                minimal.final_cut_render,
                minimal.final_cut_preview_origin,
            )
        )
        and not minimal.shot_tools_enabled
        and not minimal.ffmpeg_required
    )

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
    ) == (
        "https://video.example.test/generate",
        "https://video.example.test/draft/complete",
        "https://video.example.test/enhance",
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

    for content, match in (
        (VALID + "\nextra_section: {}\n", "extra_section"),
        (VALID.replace("db: {schema: iclip}", "db: {schema: iclip, retries: 3}"), "retries"),
        (VALID.replace("security: {}", 'security: {cors_allow_origins: ["*"]}'), "cors"),
        (VALID.replace('"http://runtime:7790"', "ftp://runtime"), r"runtime\.url"),
        (VALID + MEDIA.replace("[seedance, seedance-other]", "[]"), "allowed_models"),
        (VALID + MEDIA.replace("[seedance, seedance-other]", "[other]"), "model"),
        (
            VALID + MEDIA.replace("[seedance, seedance-other]", "[seedance, '   ']"),
            "allowed_models",
        ),
        (
            MEDIA_ON.replace(
                "allowed_models: [seedance, seedance-other]",
                "allowed_models: [seedance, seedance-other]\n    draft_complete_url: '  '",
            ),
            "draft_complete_url",
        ),
        (with_enhance(ENHANCE.replace("[1080p, 720p]", "[]")), "resolutions"),
        (with_enhance(ENHANCE.replace("[1080p, 720p]", "[1080p, 1080p]")), "resolutions"),
        (with_enhance(ENHANCE.replace("[1080p, 720p]", "[4k]")), "resolutions"),
        (with_enhance(ENHANCE.replace("fps: 30", "fps: 90")), "fps"),
        (with_enhance(ENHANCE.replace("model: video-enhance", "model: ''")), "model"),
        (MEDIA_ON + "  speech: {url: ''}\n", "url"),
        (MEDIA_ON + SPEECH + "    concurrency: 0\n", "concurrency"),
        (VALID + "final_cut:\n  render_url: ftp://render\n", r"final_cut\.render_url"),
        (VALID + 'final_cut:\n  preview_origin: "https://preview.app.example.com/api"\n', "origin"),
        (
            VALID + 'final_cut:\n  preview_origin: "https://user@preview.app.example.com"\n',
            "origin",
        ),
        (VALID + 'final_cut:\n  preview_origin: "null"\n', "origin"),
        (VALID + "video:\n  understanding_model: seed-vision\n", r"video 配置段已废弃"),
        (VALID + "iclip_studio:\n  breakdown_model: seed-omni\n", "breakdown_model"),
    ):
        with pytest.raises(ValidationError, match=match):
            load_runtime_config(write(tmp_path, content))


def test_secret_masking_cross_section_guards_qwen_toggles_and_moved_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = load_runtime_config(write(tmp_path, VALID))
    with pytest.raises(ValidationError) as missing_all:
        resolve_settings(cfg)
    assert "DATABASE_URL" in str(missing_all.value) and "AUTH_SECRET" in str(missing_all.value)

    monkeypatch.setenv("DATABASE_URL", "postgresql://user:hunter2@db.test/iclip")
    monkeypatch.setenv("AUTH_SECRET", "s" * 32)
    with pytest.raises(ValidationError, match="asyncpg") as bad_db:
        resolve_settings(cfg)
    assert "hunter2" not in str(bad_db.value)

    monkeypatch.setenv("DATABASE_URL", DB_URL)
    for bad_secret, match in (("short", "32"), ("   ", "AUTH_SECRET")):
        monkeypatch.setenv("AUTH_SECRET", bad_secret)
        with pytest.raises(ValidationError, match=match):
            resolve_settings(cfg)

    core_env(monkeypatch)
    for name in ("RUNTIME_APP_KEY", "RUNTIME_INTERNAL_TOKEN"):
        with monkeypatch.context() as ctx:
            ctx.delenv(name)
            with pytest.raises(ValidationError, match=name):
                resolve_settings(cfg)
        with monkeypatch.context() as ctx:
            ctx.setenv(name, "too-short-runtime-key")
            with pytest.raises(ValidationError, match=name) as short:
                resolve_settings(cfg)
            assert "32" in str(short.value) and "too-short-runtime-key" not in str(short.value)

    oss_cfg = load_runtime_config(write(tmp_path, VALID + OBJECT_STORE))
    with pytest.raises(ValidationError) as no_oss:
        resolve_settings(oss_cfg)
    assert "OSS_ACCESS_KEY_ID" in str(no_oss.value) and "OSS_ACCESS_KEY_SECRET" in str(no_oss.value)
    for k, v in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(k, v)
    assert resolve_settings(oss_cfg).object_store is not None

    media_env(monkeypatch)
    render_yaml = "\nfinal_cut:\n  render_url: http://render:8080\n"
    for content, match in (
        (VALID + MEDIA + DEFAULT, "object_store"),
        (VALID + render_yaml, r"object_store.*media_generation|media_generation.*object_store"),
        (VALID + OBJECT_STORE + render_yaml, "media_generation"),
    ):
        with pytest.raises(RuntimeError, match=match):
            resolve_settings(load_runtime_config(write(tmp_path, content)))

    shot_only = resolve_settings(
        load_runtime_config(write(tmp_path, VALID + OBJECT_STORE + "\nshot_video: {}\n"))
    )
    assert (
        shot_only.shot_tools_missing == ("media_generation",) and not shot_only.shot_tools_enabled
    )

    preview = resolve_settings(
        load_runtime_config(
            write(
                tmp_path,
                VALID
                + 'final_cut:\n  preview_origin: " http://p.test:3014/ "\niclip_studio:\n  breakdown_concurrency: 3\n',
            )
        )
    )
    assert (
        preview.final_cut_preview_origin == "http://p.test:3014"
        and preview.iclip_studio is not None
        and preview.iclip_studio.breakdown_concurrency == 3
    )

    pc_cfg = load_runtime_config(write(tmp_path, VALID + "\nproduct_catalog: {}\n"))
    with pytest.raises(ValidationError, match="PRODUCT_CATALOG_DATABASE_URL"):
        resolve_settings(pc_cfg)
    monkeypatch.setenv("PRODUCT_CATALOG_DATABASE_URL", "postgresql+asyncpg://pdm.test/pdm")
    assert resolve_settings(pc_cfg).product_catalog is not None
    with pytest.raises(RuntimeError, match=r"PRODUCT_CATALOG_DATABASE_URL.*product_catalog: \{\}"):
        resolve_settings(cfg)
    monkeypatch.delenv("PRODUCT_CATALOG_DATABASE_URL")

    for k, v in (
        ("ASR_KEY_DEFAULT", "asr-default"),
        ("MUSIC_KEY_DEFAULT", " music-default "),
        ("SPEECH_KEY_DEFAULT", "dub-default"),
    ):
        monkeypatch.setenv(k, v)
    for secs, exp in (
        ("", (None, None, None)),
        (SUBTITLE, ("asr-default", None, None)),
        (MUSIC, (None, "music-default", None)),
        (SPEECH, (None, None, "dub-default")),
        (SUBTITLE + MUSIC + SPEECH, ("asr-default", "music-default", "dub-default")),
    ):
        media = resolve_settings(
            load_runtime_config(write(tmp_path, MEDIA_ON + secs + DEFAULT))
        ).media_generation
        assert media is not None
        d = media.default_model_group
        assert (d.subtitle_api_key, d.music_api_key, d.speech_api_key) == exp

    for blank in ("", "  "):
        for name in MOVED_TO_CONFIG:
            monkeypatch.setenv(name, blank)
        assert resolve_settings(cfg).runtime_service.url == "http://runtime:7790"
    for name in MOVED_TO_CONFIG:
        monkeypatch.setenv(name, "https://left-over.example.test")
    with pytest.raises(RuntimeError) as moved:
        resolve_settings(cfg)
    lines = str(moved.value).splitlines()
    assert len(lines) == len(MOVED_TO_CONFIG) and all(
        name in line and path in line
        for line, (name, path) in zip(lines, MOVED_TO_CONFIG.items(), strict=True)
    )
