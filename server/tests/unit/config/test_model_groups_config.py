from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError

from iclip.config import load_runtime_config, resolve_settings
from tests.unit.config.fixtures import (
    DEFAULT,
    DEFAULT_GROUP,
    ECOM_GROUP,
    ENHANCE,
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
    "QWEN_SUBTITLE_API_KEY_MKT": "asr-mkt",
    "QWEN_MUSIC_API_KEY_MKT": "music-mkt",
    "QWEN_SPEECH_API_KEY_MKT": "dub-mkt",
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
    assert (default.name, mkt.name, mkt.subtitle_api_key, ecom.name) == (
        "default",
        "mkt",
        None,
        "ecom",
    )


@pytest.mark.usefixtures("group_env")
def test_only_the_default_group_leaves_nothing_to_choose(tmp_path: Path) -> None:
    default_only = resolve_settings(load_runtime_config(write(tmp_path, MEDIA_ON + DEFAULT)))
    assert default_only.model_groups == () and default_only.media_generation is not None
    assert default_only.media_generation.model_groups == ()


@pytest.mark.usefixtures("group_env")
@pytest.mark.parametrize(
    "written",
    [
        pytest.param("", id="no-model-groups"),
        pytest.param(groups(MKT_GROUP, ECOM_GROUP), id="named-groups-only"),
    ],
)
def test_without_subtitles_music_or_speech_the_default_group_may_be_left_out(
    tmp_path: Path, written: str
) -> None:
    settings = resolve_settings(load_runtime_config(write(tmp_path, MEDIA_ON + written)))
    media = settings.media_generation
    assert media is not None
    default = media.default_model_group
    assert (
        default.name,
        default.subtitle_api_key,
        default.music_api_key,
        default.speech_api_key,
    ) == ("default", None, None, None)
    assert settings.model_groups == tuple(group.name for group in media.model_groups)


@pytest.mark.usefixtures("group_env")
@pytest.mark.parametrize(SERVICE_ARGS, SERVICES)
def test_once_subtitles_music_or_speech_is_on_the_default_group_is_required(
    tmp_path: Path, section: str, field: str, default_env: str, mkt_env: str
) -> None:
    with pytest.raises(RuntimeError, match="model_groups 中缺少 default"):
        resolve_settings(
            load_runtime_config(write(tmp_path, MEDIA_ON + section + groups(MKT_GROUP)))
        )


@pytest.mark.usefixtures("group_env")
def test_the_video_key_is_read_from_its_fixed_variable(tmp_path: Path) -> None:
    media = resolve_settings(load_runtime_config(write(tmp_path, MEDIA_ON))).media_generation
    assert media is not None and media.video_api_key == "vk"


@pytest.mark.usefixtures("group_env")
@pytest.mark.parametrize("value", [pytest.param(None, id="unset"), pytest.param("  ", id="blank")])
def test_media_generation_needs_the_video_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, value: str | None
) -> None:
    if value is None:
        monkeypatch.delenv("VIDEO_API_KEY")
    else:
        monkeypatch.setenv("VIDEO_API_KEY", value)
    with pytest.raises(ValidationError, match="VIDEO_API_KEY"):
        resolve_settings(load_runtime_config(write(tmp_path, MEDIA_ON)))


@pytest.mark.usefixtures("group_env")
def test_enhance_lists_every_enhance_model_in_order(tmp_path: Path) -> None:
    media = resolve_settings(
        load_runtime_config(write(tmp_path, with_enhance() + GROUPS))
    ).media_generation
    assert media is not None and media.video_enhance is not None
    assert media.video_enhance.models == ("video-enhance", "video-enhance-pro")


@pytest.mark.parametrize(
    ("content", "match"),
    [
        pytest.param(
            MEDIA_ON.replace(
                "    allowed_models: [seedance, seedance-other]",
                "    model: seedance\n    allowed_models: [seedance, seedance-other]",
            )
            + GROUPS,
            r"media_generation\.video\.model 已废弃：默认出片模型改在设置页为每个组选择",
            id="video-model",
        ),
        pytest.param(
            with_enhance(
                ENHANCE.replace(
                    "      models: [video-enhance, video-enhance-pro]\n",
                    "      model: video-enhance\n",
                )
            )
            + GROUPS,
            r"media_generation\.video\.enhance\.model 已废弃：改用 "
            r"media_generation\.video\.enhance\.models",
            id="enhance-model",
        ),
        pytest.param(
            MEDIA_ON
            + GROUPS.replace("  mkt:\n", "  mkt:\n    video_api_key_env: VIDEO_API_KEY_MKT\n"),
            r"model_groups\.mkt\.video_api_key_env 已废弃：视频网关密钥统一取自 \.env 的 VIDEO_API_KEY",
            id="group-video-key",
        ),
        pytest.param(
            MEDIA_ON
            + GROUPS.replace(
                "  default:\n", "  default:\n    video_models:\n      seedance: seedance\n"
            ),
            r"model_groups\.default\.video_models 已废弃：接入的出片模型写在 "
            r"media_generation\.video\.allowed_models.*设置页分配",
            id="group-video-models",
        ),
    ],
)
def test_retired_video_settings_are_refused_saying_where_they_moved(
    tmp_path: Path, content: str, match: str
) -> None:
    with pytest.raises(ValidationError, match=match):
        load_runtime_config(write(tmp_path, content))


@pytest.mark.parametrize(
    ("change", "match"),
    [
        pytest.param(("  mkt:\n", "  Mkt:\n"), "Mkt", id="upper-case"),
        pytest.param(("  mkt:\n", "  1mkt:\n"), "1mkt", id="leading-digit"),
        pytest.param(("  mkt:\n", "  mkt-a:\n"), "mkt-a", id="dash"),
    ],
)
def test_malformed_model_groups_are_refused_naming_what_is_wrong(
    tmp_path: Path, change: tuple[str, str], match: str
) -> None:
    with pytest.raises(ValidationError, match=match):
        load_runtime_config(write(tmp_path, MEDIA_ON + GROUPS.replace(*change)))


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
