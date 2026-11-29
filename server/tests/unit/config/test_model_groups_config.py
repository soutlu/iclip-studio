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


def test_model_groups_resolve_in_config_order_with_their_keys(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    config = load_runtime_config(write(tmp_path, MEDIA_ON + GROUPS))
    group_env(monkeypatch)

    settings = resolve_settings(config)

    assert settings.model_groups == ("mkt", "ecom"), "default 不是能选给人的组"
    media = settings.media_generation
    assert media is not None
    default = media.default_model_group
    assert (default.name, default.video_api_key, dict(default.video_models)) == (
        "default",
        "vk-default",
        {"seedance": "default-seedance", "seedance-other": "default-seedance-other"},
    )
    mkt, ecom = media.model_groups
    assert (mkt.name, mkt.video_api_key, dict(mkt.video_models)) == (
        "mkt",
        "vk-mkt",
        {"seedance": "mkt-seedance", "seedance-other": "mkt-seedance-other"},
    )
    assert (mkt.subtitle_api_key, mkt.music_api_key, mkt.speech_api_key) == (None, None, None), (
        "字幕、配乐、配音没开通"
    )
    assert (ecom.name, ecom.video_api_key) == ("ecom", "vk-ecom")


def test_the_default_group_is_left_out_of_the_choosable_groups_wherever_it_is_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    content = MEDIA_ON + groups(MKT_GROUP, DEFAULT_GROUP, ECOM_GROUP)
    config = load_runtime_config(write(tmp_path, content))
    group_env(monkeypatch)

    settings = resolve_settings(config)

    assert settings.model_groups == ("mkt", "ecom")
    assert settings.media_generation is not None
    assert [group.name for group in settings.media_generation.model_groups] == ["mkt", "ecom"]


def test_only_the_default_group_leaves_nothing_to_choose(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    config = load_runtime_config(write(tmp_path, MEDIA_ON + DEFAULT))
    media_env(monkeypatch)

    settings = resolve_settings(config)

    assert settings.model_groups == ()
    assert settings.media_generation is not None
    assert settings.media_generation.model_groups == ()


@pytest.mark.parametrize(
    "written",
    ["", groups(MKT_GROUP, ECOM_GROUP)],
    ids=["no_model_groups", "named_groups_only"],
)
def test_media_generation_without_the_default_group_fails_at_startup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, written: str
) -> None:
    config = load_runtime_config(write(tmp_path, MEDIA_ON + written))
    group_env(monkeypatch)

    with pytest.raises(RuntimeError, match="model_groups 中缺少 default"):
        resolve_settings(config)


def test_group_keys_are_not_checked_while_media_generation_is_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    config = load_runtime_config(write(tmp_path, VALID + GROUPS))
    core_env(monkeypatch)

    settings = resolve_settings(config)

    assert settings.media_generation is None
    assert settings.model_groups == ("mkt", "ecom")


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (("  mkt:\n", "  Mkt:\n"), "Mkt"),
        (("  mkt:\n", "  1mkt:\n"), "1mkt"),
        (("  mkt:\n", "  mkt-a:\n"), "mkt-a"),
        (("seedance: ecom-seedance\n", "seedance: ''\n"), "seedance"),
        (("    video_api_key_env: VIDEO_API_KEY_ECOM\n", ""), "video_api_key_env"),
    ],
    ids=["upper_case", "leading_digit", "dash", "empty_model", "no_video_key"],
)
def test_malformed_model_groups_are_refused_naming_what_is_wrong(
    tmp_path: Path, change: tuple[str, str], message: str
) -> None:
    content = MEDIA_ON + GROUPS.replace(*change)

    with pytest.raises(ValidationError, match=message):
        load_runtime_config(write(tmp_path, content))


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (
            ("      seedance-other: ecom-seedance-other\n", ""),
            "model_groups.ecom.video_models 缺少 seedance-other",
        ),
        (
            ("seedance-other: ecom-seedance-other\n", "seedance-other: x\n      wan: y\n"),
            "model_groups.ecom.video_models 包含多余项 wan",
        ),
        (
            ("      seedance-other: default-seedance-other\n", ""),
            "model_groups.default.video_models 缺少 seedance-other",
        ),
        (
            ("seedance-other: default-seedance-other\n", "seedance-other: x\n      wan: y\n"),
            "model_groups.default.video_models 包含多余项 wan",
        ),
    ],
    ids=["missing_model", "unknown_model", "default_missing_model", "default_unknown_model"],
)
def test_video_models_must_cover_exactly_the_allowed_models(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, change: tuple[str, str], message: str
) -> None:
    config = load_runtime_config(write(tmp_path, MEDIA_ON + GROUPS.replace(*change)))
    group_env(monkeypatch)

    with pytest.raises(RuntimeError, match=message):
        resolve_settings(config)


def test_video_models_must_also_name_the_enhance_model_once_enhance_is_on(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    group_env(monkeypatch)
    config = load_runtime_config(write(tmp_path, MEDIA_ON + GROUPS))
    assert resolve_settings(config).media_generation is not None, "高清版没开，不要求"

    config = load_runtime_config(write(tmp_path, with_enhance() + GROUPS))
    with pytest.raises(
        RuntimeError, match=r"model_groups\.default\.video_models 缺少 video-enhance"
    ):
        resolve_settings(config)

    default_with_enhance = GROUPS.replace(
        "seedance-other: default-seedance-other\n",
        "seedance-other: default-seedance-other\n      video-enhance: default-enhance\n",
    )
    config = load_runtime_config(write(tmp_path, with_enhance() + default_with_enhance))
    with pytest.raises(RuntimeError, match=r"model_groups\.mkt\.video_models 缺少 video-enhance"):
        resolve_settings(config)

    with_enhance_all = default_with_enhance.replace(
        "seedance-other: mkt-seedance-other\n",
        "seedance-other: mkt-seedance-other\n      video-enhance: mkt-enhance\n",
    ).replace(
        "seedance-other: ecom-seedance-other\n",
        "seedance-other: ecom-seedance-other\n      video-enhance: ecom-enhance\n",
    )
    config = load_runtime_config(write(tmp_path, with_enhance() + with_enhance_all))
    media = resolve_settings(config).media_generation
    assert media is not None
    assert media.default_model_group.video_models["video-enhance"] == "default-enhance"
    assert media.model_groups[0].video_models["video-enhance"] == "mkt-enhance"


@pytest.mark.parametrize("value", [None, "", "  "], ids=["unset", "empty", "blank"])
@pytest.mark.parametrize(
    ("group", "env"),
    [("ecom", "VIDEO_API_KEY_ECOM"), ("default", "VIDEO_API_KEY_DEFAULT")],
    ids=["ecom", "default"],
)
def test_a_group_video_key_must_have_a_value(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, group: str, env: str, value: str | None
) -> None:
    config = load_runtime_config(write(tmp_path, MEDIA_ON + GROUPS))
    group_env(monkeypatch)
    monkeypatch.delenv(env)
    if value is not None:
        monkeypatch.setenv(env, value)

    with pytest.raises(RuntimeError, match=rf"model_groups\.{group}\.video_api_key_env.*{env}"):
        resolve_settings(config)


@pytest.mark.parametrize(
    ("section", "field", "default_env", "group_env_var"),
    [
        (SUBTITLE, "subtitle_api_key_env", "ASR_KEY_DEFAULT", "QWEN_SUBTITLE_API_KEY_MKT"),
        (MUSIC, "music_api_key_env", "MUSIC_KEY_DEFAULT", "QWEN_MUSIC_API_KEY_MKT"),
        (SPEECH, "speech_api_key_env", "SPEECH_KEY_DEFAULT", "QWEN_SPEECH_API_KEY_MKT"),
    ],
    ids=["subtitle", "music", "speech"],
)
def test_once_a_qwen_service_is_on_every_group_needs_its_key(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    section: str,
    field: str,
    default_env: str,
    group_env_var: str,
) -> None:
    group_env(monkeypatch)
    media_on = MEDIA_ON + section

    no_default_key = DEFAULT_GROUP.replace(f"    {field}: {default_env}\n", "")
    config = load_runtime_config(write(tmp_path, media_on + groups(no_default_key)))
    with pytest.raises(RuntimeError, match=f"model_groups.default.{field} 未配置"):
        resolve_settings(config)

    config = load_runtime_config(write(tmp_path, media_on + groups(DEFAULT_GROUP)))
    monkeypatch.setenv(default_env, " ")
    with pytest.raises(RuntimeError, match=f"model_groups.default.{field}.*{default_env}"):
        resolve_settings(config)

    monkeypatch.setenv(default_env, "sk-default")
    config = load_runtime_config(write(tmp_path, media_on + GROUPS))
    with pytest.raises(RuntimeError, match=f"model_groups.ecom.{field} 未配置"):
        resolve_settings(config)

    config = load_runtime_config(write(tmp_path, media_on + groups(DEFAULT_GROUP, MKT_GROUP)))
    monkeypatch.setenv(group_env_var, " ")
    with pytest.raises(RuntimeError, match=f"model_groups.mkt.{field}.*{group_env_var}"):
        resolve_settings(config)

    monkeypatch.setenv(group_env_var, "sk-mkt")
    media = resolve_settings(config).media_generation
    assert media is not None
    (mkt,) = media.model_groups
    for group, key in ((media.default_model_group, "sk-default"), (mkt, "sk-mkt")):
        keys = {
            "subtitle_api_key_env": group.subtitle_api_key,
            "music_api_key_env": group.music_api_key,
            "speech_api_key_env": group.speech_api_key,
        }
        assert keys == {name: key if name == field else None for name in keys}
