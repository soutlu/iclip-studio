from __future__ import annotations

from typing import Any

import pytest
from iclip_video.shot_prompt import (
    PROMPT_OPENING,
    ShotCut,
    ShotScript,
    format_seconds,
    format_shot_prompt,
    parse_shot_prompt,
)

from iclip.domains.generation.schemas import VideoShotIn
from tests.helpers.generation import LEGACY_SHOT_PROMPT, SHOT_PROMPT, video_shot

MULTI_CUT = (
    f"{PROMPT_OPENING}\n\n设定第一行。\n设定第二行。\n\n镜头：\n"
    "0–3.5秒 走近 @Image2，再看 @Image1。\n4.25–8.5秒 转身。\n第二行接着写。\n8.5–9秒 收尾。\n不要生成字幕，不要生成背景音乐。"
)
LOOKALIKE = "0–2秒 这一行是设定，不是镜头。\n镜头语言统一用手持。"
SPACED_TEXT = f"{PROMPT_OPENING}\n\n  设定。\n\n\n镜头：\n0–2秒   原文 @Image02。\n\n不要生成字幕，不要生成背景音乐。"


def _shot(global_settings: str, *timeline: dict[str, Any]) -> VideoShotIn:
    return VideoShotIn.model_validate(
        {"global_settings": global_settings, "timeline": list(timeline)}
    )


def test_single_shot_matches_the_frontend_fixture() -> None:
    assert format_shot_prompt(VideoShotIn.model_validate(video_shot())) == SHOT_PROMPT


@pytest.mark.parametrize(
    ("value", "text"),
    [
        pytest.param(0, "0", id="zero"),
        pytest.param(4.0, "4", id="whole-float"),
        pytest.param(3.5, "3.5", id="one-decimal"),
        pytest.param(8.25, "8.25", id="two-decimals"),
        pytest.param(1.0004, "1", id="rounds-down"),
        pytest.param(2.0006, "2.001", id="rounds-up"),
    ],
)
def test_format_seconds(value: float, text: str) -> None:
    assert format_seconds(value) == text


@pytest.mark.parametrize(
    ("shot", "text"),
    [
        pytest.param(
            _shot(
                "设定。",
                {"timestamps": [0, 3.5], "prompt": "一。", "image_indexes": []},
                {"timestamps": [4.25, 8.5], "prompt": "二。", "image_indexes": []},
                {"timestamps": [8.5, 9], "prompt": "三。", "image_indexes": []},
            ),
            f"{PROMPT_OPENING}\n\n设定。\n\n镜头：\n0–3.5秒 一。\n4.25–8.5秒 二。\n8.5–9秒 三。\n不要生成字幕，不要生成背景音乐。",
            id="gaps-and-decimals",
        ),
        pytest.param(
            _shot(
                "  设定。\n",
                {"timestamps": [0, 2.0], "prompt": "  原文 @Image02。\n", "image_indexes": [2]},
            ),
            SPACED_TEXT,
            id="whitespace-kept",
        ),
    ],
)
def test_formatting_prints_timestamps_and_texts_as_given(shot: VideoShotIn, text: str) -> None:
    assert format_shot_prompt(shot) == text


@pytest.mark.parametrize(
    "text",
    [
        pytest.param(SHOT_PROMPT, id="single-shot"),
        pytest.param(MULTI_CUT, id="multi-cut"),
        pytest.param(SPACED_TEXT, id="whitespace"),
        pytest.param(
            f"{PROMPT_OPENING}\n\n\n\n镜头：\n0–2秒 \n2–3秒 一。\n不要生成字幕，不要生成背景音乐。\n不要生成字幕，不要生成背景音乐。",
            id="empty-settings-and-prompt",
        ),
        pytest.param(
            f"{PROMPT_OPENING}\n\n{LOOKALIKE}\n\n镜头：\n0–3秒 一。\n不要生成字幕，不要生成背景音乐。",
            id="settings-line-looks-like-a-shot",
        ),
    ],
)
def test_parsing_then_formatting_gives_back_the_same_text(text: str) -> None:
    parsed = parse_shot_prompt(text)
    assert parsed is not None and format_shot_prompt(parsed) == text


def test_parsing_recovers_the_structure() -> None:
    assert parse_shot_prompt(MULTI_CUT) == ShotScript(
        global_settings="设定第一行。\n设定第二行。",
        timeline=(
            ShotCut((0, 3.5), "走近 @Image2，再看 @Image1。", (2, 1)),
            ShotCut((4.25, 8.5), "转身。\n第二行接着写。", ()),
            ShotCut((8.5, 9), "收尾。", ()),
        ),
    )


@pytest.mark.parametrize(
    "settings",
    [
        pytest.param("人物：\n金发女生。\n\n场景：\n石阶。", id="multi-paragraph"),
        pytest.param("\n设定前面空一行。", id="leading-blank-line"),
        pytest.param("", id="empty"),
        pytest.param(PROMPT_OPENING, id="opening-sentence"),
        pytest.param(LOOKALIKE, id="looks-like-a-shot"),
    ],
)
def test_formatted_settings_parse_back_unchanged(settings: str) -> None:
    script = ShotScript(settings, (ShotCut((0, 3), "一。", ()),))
    assert parse_shot_prompt(format_shot_prompt(script)) == script


@pytest.mark.parametrize(
    ("older", "current"),
    [
        pytest.param(
            MULTI_CUT.removeprefix(f"{PROMPT_OPENING}\n\n"), MULTI_CUT, id="without-opening"
        ),
        pytest.param(
            "设定第一行。\n设定第二行。\n\n[0–3.5秒｜镜头1] 走近 @Image2，再看 @Image1。\n"
            "[4.25–8.5秒｜镜头2] 转身。\n第二行接着写。\n[8.5–9秒｜镜头3] 收尾。\n不要生成字幕，不要生成背景音乐。",
            MULTI_CUT,
            id="bracketed-one-line-per-shot",
        ),
        pytest.param(LEGACY_SHOT_PROMPT, SHOT_PROMPT, id="legacy-fixture"),
    ],
)
def test_older_layouts_parse_to_the_same_script(older: str, current: str) -> None:
    assert parse_shot_prompt(older) == parse_shot_prompt(current)


def test_the_old_layout_with_markers_on_their_own_line_still_parses() -> None:
    own = parse_shot_prompt(
        "人物保持一致。\n不要生成字幕，不要生成背景音乐。\n\n[0–2.5秒｜镜头1]\n模特走出门厅 @Image2。\n\n[2.5–6秒｜镜头2]\n转身看向鞋面 @Image1。"
    )
    assert own is not None and own.global_settings.strip() == "人物保持一致。"
    assert [(c.timestamps, c.prompt.strip(), c.image_indexes) for c in own.timeline] == [
        ((0, 2.5), "模特走出门厅 @Image2。", (2,)),
        ((2.5, 6), "转身看向鞋面 @Image1。", (1,)),
    ]


@pytest.mark.parametrize(
    "text",
    [
        pytest.param("模特走向镜头，停下微笑。", id="plain-text"),
        pytest.param("设定。\n\n镜头：\n1–3秒 第一镜不从 0 起。", id="first-cut-not-at-zero"),
        pytest.param("设定。\n\n镜头：\n0–3秒 一。\n2–4秒 和上一镜交叠。", id="overlapping-cuts"),
        pytest.param("设定。\n\n镜头：\n0–0秒 结束不晚于开始。", id="empty-span"),
        pytest.param("设定。\n\n镜头：\n不要生成字幕，不要生成背景音乐。", id="no-cuts"),
        pytest.param("设定。\n\n镜头：\n先写一句。\n0–3秒 一。", id="text-before-first-cut"),
        pytest.param(
            "设定。\n\n0–3秒 一。\n不要生成字幕，不要生成背景音乐。", id="cuts-without-heading"
        ),
        pytest.param("设定。\n\n[1–3秒｜镜头1] 第一镜不从 0 起。", id="bracketed-not-at-zero"),
        pytest.param(
            "设定。\n\n[0–3秒｜镜头1] 一。\n[2–4秒｜镜头2] 和上一镜交叠。",
            id="bracketed-overlapping",
        ),
        pytest.param(
            "镜头组 1\n设定。\n\n[0–3秒｜镜头1] 一。\n\n镜头组 2\n设定。\n\n[0–4秒｜镜头1] 二。",
            id="several-shot-groups",
        ),
    ],
)
def test_text_that_is_not_a_shot_group_is_left_as_plain_text(text: str) -> None:
    assert parse_shot_prompt(text) is None
