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

SERVICES = [
    pytest.param(
        SUBTITLE,
        "subtitle_api_key_env",
        "ASR_KEY_DEFAULT",
        "QWEN_SUBTITLE_API_KEY_MKT",
        id="subtitle",
    ),
    pytest.param(
        MUSIC, "music_api_key_env", "MUSIC_KEY_DEFAULT", "QWEN_MUSIC_API_KEY_MKT", id="music"
    ),
    pytest.param(
        SPEECH, "speech_api_key_env", "SPEECH_KEY_DEFAULT", "QWEN_SPEECH_API_KEY_MKT", id="speech"
    ),
]
SERVICE_ARGS = ("section", "field", "default_env", "mkt_env")


@pytest.fixture
def group_env(monkeypatch: pytest.MonkeyPatch) -> None:
    media_env(monkeypatch)
    for name, value in GROUP_KEYS.items():
        monkeypatch.setenv(name, value)


def test_group_keys_are_not_checked_while_media_generation_is_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core_env(monkeypatch)
    off = resolve_settings(load_runtime_config(write(tmp_path, VALID + GROUPS)))
    assert off.media_generation is None and off.model_groups == ("mkt", "ecom")


@pytest.mark.usefixtures("group_env")
def test_the_default_group_is_left_out_of_the_choosable_groups_wherever_it_is_written(
    tmp_path: Path,
) -> None:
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


@pytest.mark.usefixtures("group_env")
def test_only_the_default_group_leaves_nothing_to_choose(tmp_path: Path) -> None:
    default_only = resolve_settings(load_runtime_config(write(tmp_path, MEDIA_ON + DEFAULT)))
    assert default_only.model_groups == () and default_only.media_generation is not None
    assert default_only.media_generation.model_groups == ()


@pytest.mark.usefixtures("group_env")
def test_every_group_maps_the_enhance_model(tmp_path: Path) -> None:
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


@pytest.mark.parametrize(
    ("change", "match"),
    [
        pytest.param(("  mkt:\n", "  Mkt:\n"), "Mkt", id="upper-case"),
        pytest.param(("  mkt:\n", "  1mkt:\n"), "1mkt", id="leading-digit"),
        pytest.param(("  mkt:\n", "  mkt-a:\n"), "mkt-a", id="dash"),
        pytest.param(("seedance: ecom-seedance\n", "seedance: ''\n"), "seedance", id="empty-model"),
        pytest.param(
            ("    video_api_key_env: VIDEO_API_KEY_ECOM\n", ""),
            "video_api_key_env",
            id="no-video-key",
        ),
    ],
)
def test_malformed_model_groups_are_refused_naming_what_is_wrong(
    tmp_path: Path, change: tuple[str, str], match: str
) -> None:
    with pytest.raises(ValidationError, match=match):
        load_runtime_config(write(tmp_path, MEDIA_ON + GROUPS.replace(*change)))


@pytest.mark.usefixtures("group_env")
@pytest.mark.parametrize(
    ("content", "match"),
    [
        pytest.param(MEDIA_ON, "model_groups 中缺少 default", id="no-model-groups"),
        pytest.param(
            MEDIA_ON + groups(MKT_GROUP, ECOM_GROUP),
            "model_groups 中缺少 default",
            id="named-groups-only",
        ),
        pytest.param(
            MEDIA_ON + GROUPS.replace("      seedance-other: ecom-seedance-other\n", ""),
            "ecom.video_models 缺少 seedance-other",
            id="missing-model",
        ),
        pytest.param(
            MEDIA_ON + GROUPS.replace("default-seedance-other\n", "x\n      wan: y\n"),
            "default.video_models 包含多余项 wan",
            id="default-unknown-model",
        ),
        pytest.param(
            with_enhance() + GROUPS,
            r"default\.video_models 缺少 video-enhance",
            id="enhance-model-missing",
        ),
    ],
)
def test_incomplete_model_groups_fail_at_startup(tmp_path: Path, content: str, match: str) -> None:
    with pytest.raises(RuntimeError, match=match):
        resolve_settings(load_runtime_config(write(tmp_path, content)))


@pytest.mark.usefixtures("group_env")
def test_a_group_video_key_must_have_a_value(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("VIDEO_API_KEY_ECOM", "  ")
    with pytest.raises(RuntimeError, match=r"ecom\.video_api_key_env.*VIDEO_API_KEY_ECOM"):
        resolve_settings(load_runtime_config(write(tmp_path, MEDIA_ON + GROUPS)))


@pytest.mark.usefixtures("group_env")
@pytest.mark.parametrize(SERVICE_ARGS, SERVICES)
def test_a_qwen_service_needs_its_key_env_in_the_default_group(
    tmp_path: Path, section: str, field: str, default_env: str, mkt_env: str
) -> None:
    with pytest.raises(RuntimeError, match=f"default.{field} 未配置"):
        resolve_settings(
            load_runtime_config(
                write(
                    tmp_path,
                    MEDIA_ON
                    + section
                    + groups(DEFAULT_GROUP.replace(f"    {field}: {default_env}\n", "")),
                )
            )
        )


@pytest.mark.usefixtures("group_env")
@pytest.mark.parametrize(SERVICE_ARGS, SERVICES)
def test_a_qwen_service_needs_a_value_for_the_default_group_key(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    section: str,
    field: str,
    default_env: str,
    mkt_env: str,
) -> None:
    monkeypatch.setenv(default_env, " ")
    with pytest.raises(RuntimeError, match=f"default.{field}.*{default_env}"):
        resolve_settings(
            load_runtime_config(write(tmp_path, MEDIA_ON + section + groups(DEFAULT_GROUP)))
        )


@pytest.mark.usefixtures("group_env")
@pytest.mark.parametrize(SERVICE_ARGS, SERVICES)
def test_a_qwen_service_needs_its_key_env_in_every_named_group(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    section: str,
    field: str,
    default_env: str,
    mkt_env: str,
) -> None:
    monkeypatch.setenv(default_env, "sk-default")
    with pytest.raises(RuntimeError, match=f"ecom.{field} 未配置"):
        resolve_settings(load_runtime_config(write(tmp_path, MEDIA_ON + section + GROUPS)))


@pytest.mark.usefixtures("group_env")
@pytest.mark.parametrize(SERVICE_ARGS, SERVICES)
def test_a_qwen_service_needs_a_value_for_every_named_group_key(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    section: str,
    field: str,
    default_env: str,
    mkt_env: str,
) -> None:
    monkeypatch.setenv(default_env, "sk-default")
    monkeypatch.setenv(mkt_env, " ")
    two = load_runtime_config(
        write(tmp_path, MEDIA_ON + section + groups(DEFAULT_GROUP, MKT_GROUP))
    )
    with pytest.raises(RuntimeError, match=f"mkt.{field}.*{mkt_env}"):
        resolve_settings(two)


@pytest.mark.usefixtures("group_env")
@pytest.mark.parametrize(SERVICE_ARGS, SERVICES)
def test_once_a_qwen_service_is_on_every_group_reads_its_key(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    section: str,
    field: str,
    default_env: str,
    mkt_env: str,
) -> None:
    monkeypatch.setenv(default_env, "sk-default")
    monkeypatch.setenv(mkt_env, "sk-mkt")
    two = load_runtime_config(
        write(tmp_path, MEDIA_ON + section + groups(DEFAULT_GROUP, MKT_GROUP))
    )
    media = resolve_settings(two).media_generation
    assert media is not None
    attr = field.removesuffix("_env")
    assert (getattr(media.default_model_group, attr), getattr(media.model_groups[0], attr)) == (
        "sk-default",
        "sk-mkt",
    )
