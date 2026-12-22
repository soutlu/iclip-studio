from __future__ import annotations

import pytest

from iclip.domains.references.breakdown_document import PICTURE, prose_of, shots_of


def timeline(keyframe: str) -> str:
    return (
        "# 时间线\n\n## 0.0-6.0 · 引入\n\n### 镜 01 · 0.0-2.0\n**画面**：站在墙前。\n**关键帧**：0.4\n\n"
        "### 镜 02 · 2.0-6.0\n**画面**：\n- 低头看鞋。\n- 抬头微笑。\n"
        f"{keyframe}\n# 整片分析\n\n### 镜 03 · 6.0-9.0\n"
    )


@pytest.mark.parametrize(
    ("keyframe", "frame_at"),
    [
        ("**关键帧**：2.0", 2.0),
        ("**关键帧**：`5.9`", 5.9),
        # 不落在这一镜里、没写或写成了文字，都取中点
        ("**关键帧**：6.0", 4.0),
        ("**关键帧**：无法确认", 4.0),
        ("", 4.0),
    ],
)
def test_each_shot_carries_its_span_picture_and_frame(keyframe: str, frame_at: float) -> None:
    shots = shots_of(timeline(keyframe))

    assert [(shot.start, shot.end, shot.text(PICTURE), shot.frame_at) for shot in shots] == [
        (0.0, 2.0, "站在墙前。", 0.4),
        (2.0, 6.0, "低头看鞋。；抬头微笑。", frame_at),
    ]


def test_shots_carry_their_scene_and_notes_and_other_sections_stay_as_prose() -> None:
    document = (
        "# 出场元素\n\n一双拖鞋。\n\n# 时间线\n\n## 0.0-2.0 · 场景引入\n\n### 镜 01 · 0.0-1.0\n"
        "**镜头语言**：全景\n**画面**：站在墙前。\n**包装**：无\n**关键帧**：0.4\n\n"
        "## 收尾\n\n### 镜 02 · 1.0-2.0\n**音效**：`1.2 咔哒声`\n\n# 整片分析\n\n## 节奏\n\n先慢后快。\n\n# 备注\n"
    )

    assert [(shot.scene, dict(shot.notes)) for shot in shots_of(document)] == [
        ("场景引入", {"镜头语言": "全景"}),
        (None, {"音效": "1.2 咔哒声"}),
    ]
    assert dict(prose_of(document)) == {
        "出场元素": "一双拖鞋。",
        "整片分析": "## 节奏\n\n先慢后快。",
    }


def test_a_document_without_shot_headings_has_no_shots() -> None:
    assert shots_of("# 时间线\n\n她站在墙前，然后低头看鞋。\n") == ()
