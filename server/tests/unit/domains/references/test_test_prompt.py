from __future__ import annotations

import pytest
from iclip_video.shot_prompt import parse_shot_prompt

from iclip.common.errors import ValidationFailed
from iclip.domains.references.test_prompt import build_test_prompt

ELEMENTS = (
    "# 出场元素\n\n| 类型 | 名字 | 辨识特征 | 首次出现 |\n| :--- | :--- | :--- | :--- |\n"
    "| 人物 | 金色短发女生 | 二十岁白人女性。 | 0.0 |\n"
    "| 产品 | 厚底拖鞋 | 浅卡其麂皮拖鞋。 | 0.0 |\n"
    "| 场景 | 滑板公园 | 露天滑板公园。 | 2.4 |\n"
)
TIMELINE = (
    "# 时间线\n\n## 0.0-6.8 · 引入\n\n### 镜 01 · 0.0-2.4\n"
    "**镜头语言**：开场，手持推近\n**画面**：金色短发女生站墙前。\n"
    "**BGM**：轻快吉他曲\n**音效**：1.2 滑板落地声\n**包装**：\n- 0.4-2.0 白色大字：「周末」\n**关键帧**：0.4\n\n"
    "### 镜 02 · 2.4–6.8\n**镜头语言**：硬切，低机位特写。\n**画面**：右脚踩上滑板。\n"
    "**BGM**：音乐继续\n**音效**：无\n**包装**：无\n**关键帧**：3.0\n\n"
    "## 6.8-9.25 · 收尾\n\n### 镜 03 · 6.8-9.25\n**镜头语言**：硬切近景\n"
    "**画面**：\n- 低头看鞋。\n- 抬头微笑。\n**BGM**：音乐渐弱\n**音效**：\n- 7.0 口哨\n- 8.1 风声\n**包装**：无\n**关键帧**：7.2\n"
)
ANALYSIS = "# 整片分析\n\n## 想达到什么\n记住这双拖鞋。\n"
DOCUMENT = f"{ELEMENTS}\n{TIMELINE}\n{ANALYSIS}"


@pytest.mark.parametrize(
    ("end", "seconds"),
    [pytest.param("9.25", 10, id="fraction-rounds-up"), pytest.param("9.0", 9, id="whole")],
)
def test_seconds_round_the_last_shots_end_up(end: str, seconds: int) -> None:
    assert build_test_prompt(DOCUMENT.replace("6.8-9.25", f"6.8-{end}")).seconds == seconds


def test_takes_elements_and_each_shots_lens_picture_and_sound() -> None:
    prompt = build_test_prompt(DOCUMENT)

    script = parse_shot_prompt(prompt.text)
    assert script is not None
    assert all(
        d in script.global_settings
        for d in ("金色短发女生", "二十岁白人女性。", "厚底拖鞋", "滑板公园")
    )
    assert [s.timestamps for s in script.timeline] == [(0, 2.4), (2.4, 6.8), (6.8, 9.25)]
    expected = (
        ("开场，手持推近", "金色短发女生站墙前。", "1.2 滑板落地声"),
        ("硬切，低机位特写。", "右脚踩上滑板。"),
        ("硬切近景", "低头看鞋。", "抬头微笑。", "7.0 口哨", "8.1 风声"),
    )
    for shot, details in zip(script.timeline, expected, strict=True):
        assert all(d in shot.prompt for d in details)


def test_a_breakdown_with_a_shooting_and_editing_section_still_builds() -> None:
    shooting = "# 拍摄与剪辑\n\n- **摄影**：手持跟拍\n- **剪辑**：快切\n- **影调**：暖色\n"
    prompt = build_test_prompt(f"{ELEMENTS}\n{TIMELINE}\n{shooting}\n{ANALYSIS}")

    script = parse_shot_prompt(prompt.text)
    assert script is not None
    assert [s.timestamps for s in script.timeline] == [(0, 2.4), (2.4, 6.8), (6.8, 9.25)]
    assert all(x not in prompt.text for x in ("手持跟拍", "快切", "暖色"))


def test_leaves_out_bgm_packaging_and_analysis() -> None:
    prompt = build_test_prompt(DOCUMENT)

    assert all(
        x not in prompt.text for x in ("轻快吉他曲", "音乐渐弱", "白色大字", "记住这双拖鞋。")
    )


@pytest.mark.parametrize(
    "document",
    [
        pytest.param(f"{TIMELINE}\n{ANALYSIS}", id="missing-elements"),
        pytest.param(
            "# 出场元素\n\n| 类型 | 名字 | 辨识特征 | 首次出现 |\n| :--- | :--- | :--- | :--- |\n"
            + TIMELINE,
            id="empty-elements",
        ),
        pytest.param(
            f"{ELEMENTS}\n# 时间线\n\n## 0.0-6.8 · 引入\n\n{ANALYSIS}", id="missing-shots"
        ),
        pytest.param(DOCUMENT.replace("**画面**：右脚踩上滑板。\n", ""), id="missing-picture"),
    ],
)
def test_incomplete_breakdowns_cannot_be_built(document: str) -> None:
    with pytest.raises(ValidationFailed):
        build_test_prompt(document)
