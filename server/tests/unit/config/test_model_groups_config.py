from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError

from iclip.config import load_runtime_config, resolve_settings
from tests.unit.config.fixtures import (
    DEFAULT,
    DEFAULT_GROUP,
    ECOM_GROUP,
    GROUPS,
    MEDIA_ON,
    MKT_GROUP,
    MUSIC,
    SPEECH,
    SUBTITLE,
    VALID,
    core_env,
    groups,
    media_env,
    with_enhance,
    write,
)

GROUP_KEYS = {
    "VIDEO_API_KEY_MKT": "vk-mkt",
    "QWEN_SUBTITLE_API_KEY_MKT": "asr-mkt",
    "QWEN_MUSIC_API_KEY_MKT": "music-mkt",
    "QWEN_SPEECH_API_KEY_MKT": "dub-mkt",
    "VIDEO_API_KEY_ECOM": "vk-ecom",
}


def group_env(monkeypatch: pytest.MonkeyPatch) -> None:
    media_env(monkeypatch)
    for name, value in GROUP_KEYS.items():
        monkeypatch.setenv(name, value)


def test_model_groups_resolution_order_default_exclusion_and_enhance_mapping(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core_env(monkeypatch)
    off = resolve_settings(load_runtime_config(write(tmp_path, VALID + GROUPS)))
    assert off.media_generation is None and off.model_groups == ("mkt", "ecom")

    group_env(monkeypatch)
    reordered = resolve_settings(
        load_runtime_config(
            write(tmp_path, MEDIA_ON + groups(MKT_GROUP, DEFAULT_GROUP, ECOM_GROUP))
        )
    )
    assert reordered.model_groups == ("mkt", "ecom") and reordered.media_generation is not None
    default = reordered.media_generation.default_model_group
    mkt, ecom = reordered.media_generation.model_groups
    assert (
        default.name,
        default.video_api_key,
        mkt.name,
        mkt.video_api_key,
        mkt.subtitle_api_key,
        ecom.name,
    ) == ("default", "vk-default", "mkt", "vk-mkt", None, "ecom")

    default_only = resolve_settings(load_runtime_config(write(tmp_path, MEDIA_ON + DEFAULT)))
    assert default_only.model_groups == () and default_only.media_generation is not None
    assert default_only.media_generation.model_groups == ()

    mapped = (
        GROUPS.replace(
            "default-seedance-other\n",
            "default-seedance-other\n      video-enhance: default-enhance\n",
        )
        .replace("mkt-seedance-other\n", "mkt-seedance-other\n      video-enhance: mkt-enhance\n")
        .replace(
            "ecom-seedance-other\n", "ecom-seedance-other\n      video-enhance: ecom-enhance\n"
        )
    )
    media = resolve_settings(
        load_runtime_config(write(tmp_path, with_enhance() + mapped))
    ).media_generation
    assert (
        media is not None
        and media.default_model_group.video_models["video-enhance"] == "default-enhance"
    )
    assert media.model_groups[0].video_models["video-enhance"] == "mkt-enhance"


def test_model_groups_schema_completeness_and_service_key_requirements(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for change, match in (
        (("  mkt:\n", "  Mkt:\n"), "Mkt"),
        (("  mkt:\n", "  1mkt:\n"), "1mkt"),
        (("  mkt:\n", "  mkt-a:\n"), "mkt-a"),
        (("seedance: ecom-seedance\n", "seedance: ''\n"), "seedance"),
        (("    video_api_key_env: VIDEO_API_KEY_ECOM\n", ""), "video_api_key_env"),
    ):
        with pytest.raises(ValidationError, match=match):
            load_runtime_config(write(tmp_path, MEDIA_ON + GROUPS.replace(*change)))

    group_env(monkeypatch)
    for content, match in (
        (MEDIA_ON, "model_groups 中缺少 default"),
        (MEDIA_ON + groups(MKT_GROUP, ECOM_GROUP), "model_groups 中缺少 default"),
        (
            MEDIA_ON + GROUPS.replace("      seedance-other: ecom-seedance-other\n", ""),
            "ecom.video_models 缺少 seedance-other",
        ),
        (
            MEDIA_ON + GROUPS.replace("default-seedance-other\n", "x\n      wan: y\n"),
            "default.video_models 包含多余项 wan",
        ),
        (with_enhance() + GROUPS, r"default\.video_models 缺少 video-enhance"),
    ):
        with pytest.raises(RuntimeError, match=match):
            resolve_settings(load_runtime_config(write(tmp_path, content)))

    with monkeypatch.context() as ctx:
        ctx.setenv("VIDEO_API_KEY_ECOM", "  ")
        with pytest.raises(RuntimeError, match=r"ecom\.video_api_key_env.*VIDEO_API_KEY_ECOM"):
            resolve_settings(load_runtime_config(write(tmp_path, MEDIA_ON + GROUPS)))

    for section, field, default_env, mkt_env in (
        (SUBTITLE, "subtitle_api_key_env", "ASR_KEY_DEFAULT", "QWEN_SUBTITLE_API_KEY_MKT"),
        (MUSIC, "music_api_key_env", "MUSIC_KEY_DEFAULT", "QWEN_MUSIC_API_KEY_MKT"),
        (SPEECH, "speech_api_key_env", "SPEECH_KEY_DEFAULT", "QWEN_SPEECH_API_KEY_MKT"),
    ):
        media_on = MEDIA_ON + section
        with pytest.raises(RuntimeError, match=f"default.{field} 未配置"):
            resolve_settings(
                load_runtime_config(
                    write(
                        tmp_path,
                        media_on
                        + groups(DEFAULT_GROUP.replace(f"    {field}: {default_env}\n", "")),
                    )
                )
            )
        monkeypatch.setenv(default_env, " ")
        with pytest.raises(RuntimeError, match=f"default.{field}.*{default_env}"):
            resolve_settings(load_runtime_config(write(tmp_path, media_on + groups(DEFAULT_GROUP))))
        monkeypatch.setenv(default_env, "sk-default")
        with pytest.raises(RuntimeError, match=f"ecom.{field} 未配置"):
            resolve_settings(load_runtime_config(write(tmp_path, media_on + GROUPS)))
        two = load_runtime_config(write(tmp_path, media_on + groups(DEFAULT_GROUP, MKT_GROUP)))
        monkeypatch.setenv(mkt_env, " ")
        with pytest.raises(RuntimeError, match=f"mkt.{field}.*{mkt_env}"):
            resolve_settings(two)
        monkeypatch.setenv(mkt_env, "sk-mkt")
        media = resolve_settings(two).media_generation
        assert media is not None
        attr = field.removesuffix("_env")
        assert (getattr(media.default_model_group, attr), getattr(media.model_groups[0], attr)) == (
            "sk-default",
            "sk-mkt",
        )
