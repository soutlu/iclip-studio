from __future__ import annotations

from typing import Any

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


def _shot(global_settings: str, *timeline: dict[str, Any]) -> VideoShotIn:
    return VideoShotIn.model_validate(
        {"global_settings": global_settings, "timeline": list(timeline)}
    )


def test_format_roundtrip_legacy_and_reject_non_shot_prompts() -> None:
    assert format_shot_prompt(VideoShotIn.model_validate(video_shot())) == SHOT_PROMPT
    for v, exp in (
        (0, "0"),
        (4.0, "4"),
        (3.5, "3.5"),
        (8.25, "8.25"),
        (1.0004, "1"),
        (2.0006, "2.001"),
    ):
        assert format_seconds(v) == exp

    gapped = _shot(
        "设定。",
        {"timestamps": [0, 3.5], "prompt": "一。", "image_indexes": []},
        {"timestamps": [4.25, 8.5], "prompt": "二。", "image_indexes": []},
        {"timestamps": [8.5, 9], "prompt": "三。", "image_indexes": []},
    )
    assert (
        format_shot_prompt(gapped)
        == f"{PROMPT_OPENING}\n\n设定。\n\n镜头：\n0–3.5秒 一。\n4.25–8.5秒 二。\n8.5–9秒 三。\n不要生成字幕，不要生成背景音乐。"
    )
    spaced = _shot(
        "  设定。\n",
        {"timestamps": [0, 2.0], "prompt": "  原文 @Image02。\n", "image_indexes": [2]},
    )
    spaced_text = f"{PROMPT_OPENING}\n\n  设定。\n\n\n镜头：\n0–2秒   原文 @Image02。\n\n不要生成字幕，不要生成背景音乐。"
    assert format_shot_prompt(spaced) == spaced_text

    for text in (
        SHOT_PROMPT,
        MULTI_CUT,
        spaced_text,
        f"{PROMPT_OPENING}\n\n\n\n镜头：\n0–2秒 \n2–3秒 一。\n不要生成字幕，不要生成背景音乐。\n不要生成字幕，不要生成背景音乐。",
        f"{PROMPT_OPENING}\n\n{LOOKALIKE}\n\n镜头：\n0–3秒 一。\n不要生成字幕，不要生成背景音乐。",
    ):
        parsed = parse_shot_prompt(text)
        assert parsed is not None and format_shot_prompt(parsed) == text

    assert parse_shot_prompt(MULTI_CUT) == ShotScript(
        global_settings="设定第一行。\n设定第二行。",
        timeline=(
            ShotCut((0, 3.5), "走近 @Image2，再看 @Image1。", (2, 1)),
            ShotCut((4.25, 8.5), "转身。\n第二行接着写。", ()),
            ShotCut((8.5, 9), "收尾。", ()),
        ),
    )
    for settings in (
        "人物：\n金发女生。\n\n场景：\n石阶。",
        "\n设定前面空一行。",
        "",
        PROMPT_OPENING,
        LOOKALIKE,
    ):
        script = ShotScript(settings, (ShotCut((0, 3), "一。", ()),))
        assert parse_shot_prompt(format_shot_prompt(script)) == script

    assert parse_shot_prompt(MULTI_CUT.removeprefix(f"{PROMPT_OPENING}\n\n")) == parse_shot_prompt(
        MULTI_CUT
    )
    bracketed = (
        "设定第一行。\n设定第二行。\n\n[0–3.5秒｜镜头1] 走近 @Image2，再看 @Image1。\n"
        "[4.25–8.5秒｜镜头2] 转身。\n第二行接着写。\n[8.5–9秒｜镜头3] 收尾。\n不要生成字幕，不要生成背景音乐。"
    )
    assert parse_shot_prompt(bracketed) == parse_shot_prompt(MULTI_CUT)
    assert parse_shot_prompt(LEGACY_SHOT_PROMPT) == parse_shot_prompt(SHOT_PROMPT)

    own = parse_shot_prompt(
        "人物保持一致。\n不要生成字幕，不要生成背景音乐。\n\n[0–2.5秒｜镜头1]\n模特走出门厅 @Image2。\n\n[2.5–6秒｜镜头2]\n转身看向鞋面 @Image1。"
    )
    assert own is not None and own.global_settings.strip() == "人物保持一致。"
    assert [(c.timestamps, c.prompt.strip(), c.image_indexes) for c in own.timeline] == [
        ((0, 2.5), "模特走出门厅 @Image2。", (2,)),
        ((2.5, 6), "转身看向鞋面 @Image1。", (1,)),
    ]

    for bad in (
        "模特走向镜头，停下微笑。",
        "设定。\n\n镜头：\n1–3秒 第一镜不从 0 起。",
        "设定。\n\n镜头：\n0–3秒 一。\n2–4秒 和上一镜交叠。",
        "设定。\n\n镜头：\n0–0秒 结束不晚于开始。",
        "设定。\n\n镜头：\n不要生成字幕，不要生成背景音乐。",
        "设定。\n\n镜头：\n先写一句。\n0–3秒 一。",
        "设定。\n\n0–3秒 一。\n不要生成字幕，不要生成背景音乐。",
        "设定。\n\n[1–3秒｜镜头1] 第一镜不从 0 起。",
        "设定。\n\n[0–3秒｜镜头1] 一。\n[2–4秒｜镜头2] 和上一镜交叠。",
        "镜头组 1\n设定。\n\n[0–3秒｜镜头1] 一。\n\n镜头组 2\n设定。\n\n[0–4秒｜镜头1] 二。",
    ):
        assert parse_shot_prompt(bad) is None
