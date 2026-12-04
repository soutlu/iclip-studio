from __future__ import annotations

import pytest

from iclip_video.shot_rules import MAX_PROMPT_CHARS
from tests.helpers.film import FILM, RUN, at, changed, fault, line_of, problems

_SCRIPT = FILM[
    FILM.index('  <script id="lines">') : FILM.index("  </script>\n") + len("  </script>\n")
]
_VIEW01 = FILM[
    FILM.index('  <gpt:Image id="view01"') : FILM.index("  </gpt:Image>\n")
    + len("  </gpt:Image>\n")
]
_S6 = "纽约红砖街区参考 @Image6。</text:Value>"
_BLANK_VIDEO = (
    '  <text:Value id="blankCapture"></text:Value>\n'
    '  <film:Shots id="blankShots"><film:Shot start="0.0" end="4.0">街景。</film:Shot></film:Shots>\n'
    '  <text:Render id="blankPrompt" template={kit.multi-shot-video-v1}>'
    '<text:Set name="capture" text={blankCapture}/>'
    '<text:Set name="shots" text={blankShots}/></text:Render>\n'
    '  <seedance:ReferenceVideo id="blankVideo" model="sd2.5" prompt={blankPrompt}'
    ' duration="4" aspect-ratio="16:9"/>\n'
)


def _emptied(source: str, *names: str) -> str:
    for name in names:
        opening = f'<text:Value id="{name}">'
        start = source.index(opening) + len(opening)
        source = source[:start] + source[source.index("</text:Value>", start) :]
    return source


def _more_photos(source: str, count: int, tag: str) -> tuple[str, str]:
    photos = "".join(
        f'  <media:Image id="多图{n}" src="https://cdn.test/more-{n}.png"/>\n' for n in range(count)
    )
    return (
        changed(source, "\n  <!-- 二、全片设定 -->", f"\n{photos}\n  <!-- 二、全片设定 -->"),
        "".join(f"    <{tag} image={{多图{n}}}/>\n" for n in range(count)),
    )


@pytest.mark.parametrize(
    ("edit", "also", "anchor", "frag"),
    (
        *(
            fault(
                _S6,
                f"纽约红砖街区参考 {w}。</text:Value>",
                f"图号 {w} 写错了",
                anchor='<text:Value id="view01Setting">',
                id=f"图号写成 {w}",
            )
            for w in ("@Image", "@Image0", "@Image06", "@Image 6", "@image6", "@IMAGE6")
        ),
        fault(
            ">参考@Image8，中景",
            ">参考@image8，中景",
            "图号 @image8 写错了",
            anchor='<film:Shot start="0.0" end="6.0"',
            id="镜头正文里的图号写成小写",
        ),
        fault(
            _S6,
            "纽约红砖街区。</text:Value>",
            "没有写 @Image6",
            anchor='<gpt:Image id="view01"',
            id="少写了一个图号",
        ),
        fault(
            _S6,
            "纽约红砖街区参考 @Image7。</text:Value>",
            "@Image7 没有对应的参考图",
            anchor='<gpt:Image id="view01"',
            id="图号超出了列表",
        ),
        fault(
            "神情轻松。</text:Value>",
            "神情轻松，参考 @Image1。</text:Value>",
            "不能写图号",
            anchor='<gpt:Image id="personB"',
            id="没挂参考图却写了图号",
        ),
        fault(
            ">参考@Image10，硬切",
            ">参考@Image11，硬切",
            "@Image11 没有对应的参考图",
            anchor='<seedance:ReferenceVideo id="video01"',
            id="视频的镜头正文也算",
        ),
        fault(
            '<text:Set name="person" text={video02ModelA}/>',
            '<text:Set name="person" text={video01ModelA}/>',
            "现在用在了 2 个",
            anchor='<text:Value id="video01ModelA">',
            id="带图号的文字给两个节点用",
        ),
        fault(
            '<text:Set name="person" text={video02ModelA}/>',
            '<text:Set name="person" text={video01ModelA}/>',
            "现在用在了 0 个",
            anchor='<text:Value id="video02ModelA">',
            id="带图号的文字没用上",
        ),
        fault(
            "  <!-- view02：",
            _VIEW01.replace('id="view01"', 'id="view01Copy"') + "\n  <!-- view02：",
            "现在用在了 2 个：view01、view01Copy",
            anchor='<text:Value id="view01Subject">',
            id="一个 Render 给两个节点用",
        ),
        fault(
            'end="12.0" view={view02.image}>',
            'end="12.0" view={view01.image}>',
            "只给一个镜头用",
            anchor='<film:Shot start="6.0" end="12.0"',
            id="一张机位图给两个镜头用",
        ),
        fault(
            ">参考@Image8，中景，平视，",
            ">中景，平视，参考@Image8，",
            "以「参考@Image8，」开头",
            anchor='<film:Shot start="0.0" end="6.0"',
            id="机位图的引用没写在开头",
        ),
        fault(
            "纽约红砖街区参考 @Image7。</text:Value>",
            "纽约红砖街区参考 @Image7，光线与 @Image8 一致。</text:Value>",
            "只在那一镜开头写一次",
            anchor='<seedance:ReferenceVideo id="video01"',
            id="机位图的图号写在别处",
        ),
        fault(
            '<film:Shot start="0.0" end="6.0"',
            '<film:Shot start="1.0" end="6.0"',
            "从 0.0 开始",
            id="第一镜不从零开始",
        ),
        fault(
            'start="6.0" end="12.0"',
            'start="6.1" end="12.0"',
            "没接上上一个的结束",
            id="镜头没接上",
        ),
        fault(
            '<film:Shot start="12.0" end="18.0"',
            '<film:Shot start="12.0" end="12.0"',
            "结束要晚于开始",
            id="结束不晚于开始",
        ),
        fault(
            ">参考@Image10，硬切，近景，平视。模特B低头看了看模特A的鞋，抬头对着镜头笑。她说：{match}<",
            ">{match}<",
            "镜头正文是空的",
            anchor='<film:Shot start="12.0"',
            id="正文只有台词",
        ),
        fault(
            '  <seedance:ReferenceVideo id="video01"',
            '  <text:Render id="备" template={kit.multi-shot-video-v1}><text:Set name="capture" text={videoCapture}/><text:Set name="shots" text={video01Shots}/></text:Render>\n  <seedance:ReferenceVideo id="备用" model="sd2.5" prompt={备} duration="18" aspect-ratio="16:9"/>\n  <seedance:ReferenceVideo id="video01"',
            "用在了 2 个",
            anchor='<film:Shots id="video01Shots">',
            id="一组镜头用在两个视频里",
        ),
        fault(
            '  <text:Render id="video01Prompt"',
            '  <film:Shots id="备用镜头"><film:Shot start="0.0" end="4.0">空镜。</film:Shot></film:Shots>\n  <text:Render id="video01Prompt"',
            "用在了 0 个",
            anchor='<film:Shots id="备用镜头">',
            id="一组镜头没用在视频里",
        ),
        fault(
            "看鞋说：{hook}",
            "看鞋说：{这一双，走起来很轻。}",
            "要写剧本里的段名",
            anchor='<film:Shot start="0.0"',
            id="花括号里写了台词原文",
        ),
        fault(
            "她笑着说：{close}",
            "她笑着说：好。",
            "没有被任何镜头引用",
            anchor="<close>",
            id="台词没被引用",
        ),
        fault(
            "她说：{answer}",
            "她说：{hook} {answer}",
            "已经引用过",
            anchor='<film:Shot start="6.0"',
            id="台词引用两次",
        ),
        fault(
            _SCRIPT,
            "",
            "写在引用它台词的 film:Shots 之前",
            anchor='<film:Shots id="video01Shots">',
            also=(("  </film:Shots>\n", "  </film:Shots>\n" + _SCRIPT),),
            id="剧本写在镜头之后",
        ),
        fault(
            'duration="18"',
            'duration="17"',
            "这组镜头是 18 秒",
            anchor='<seedance:ReferenceVideo id="video01"',
            id="时长对不上",
        ),
        fault(
            '<gpt:Image id="view01" prompt={view01Prompt} aspect-ratio="16:9"',
            '<gpt:Image id="view01" prompt={view01Prompt} aspect-ratio="9:16"',
            "机位图 view01 的画幅是 9:16",
            anchor='<film:Shot start="0.0"',
            id="机位图画幅和视频不同",
        ),
    ),
)
def test_one_reference_or_shot_fault_is_reported_on_its_line(
    edit: tuple[str, str], also: tuple[tuple[str, str], ...], anchor: str, frag: str
) -> None:
    broken = changed(FILM, *edit)
    for old, new in also:
        broken = changed(broken, old, new)
    prefix = f"film.icml 第 {line_of(broken, anchor)} 行："
    found = problems(broken, None)

    assert any(p.startswith(prefix) and frag in p for p in found), (frag, found)


def test_a_mistyped_view_number_is_not_also_counted_as_unwritten() -> None:
    typo = changed(FILM, "参考@Image8，", "参考@Image88，")
    found = problems(typo, None)

    assert len(found) == 2, found
    assert any(
        p.startswith(f"film.icml 第 {line_of(typo, '<seedance:ReferenceVideo id="video01"')} 行：")
        and "@Image88" in p
        for p in found
    )
    assert any(
        p.startswith(f"film.icml 第 {line_of(typo, '参考@Image88，')} 行：")
        and "参考@Image8，" in p
        for p in found
    )


def test_a_listed_view_must_belong_to_a_shot_of_that_video() -> None:
    moved = changed(
        FILM,
        "    <seedance:Reference image={view06.image}/>\n  </seedance:ReferenceVideo>\n</icml>",
        "    <seedance:Reference image={view03.image}/>\n  </seedance:ReferenceVideo>\n</icml>",
    )

    assert (
        len(problems(moved, None)) == 1 and "那一镜不在视频 video02 里" in problems(moved, None)[0]
    )


def test_the_duration_range_is_checked_against_the_shots_not_the_written_duration() -> None:
    long_shots = changed(
        FILM, '<film:Shot start="10.0" end="15.0"', '<film:Shot start="10.0" end="31.0"'
    )
    v2 = '<seedance:ReferenceVideo id="video02"'

    assert problems(long_shots) == [
        at(long_shots, v2, "duration 写的是 15，这组镜头是 31 秒"),
        at(long_shots, v2, "video02 有 31 秒，超出 sd2.5 的 4–30 秒，按段落重新分组"),
    ]


def test_every_video_in_a_file_has_the_same_aspect_ratio() -> None:
    tall = changed(FILM, 'duration="15" aspect-ratio="16:9"', 'duration="15" aspect-ratio="9:16"')
    for view in ("view04", "view05", "view06"):
        tall = changed(
            tall,
            f'<gpt:Image id="{view}" prompt={{{view}Prompt}} aspect-ratio="16:9"',
            f'<gpt:Image id="{view}" prompt={{{view}Prompt}} aspect-ratio="9:16"',
        )

    assert any("所有视频的画幅要相同" in p for p in problems(tall))


def test_an_image_takes_at_most_ten_references() -> None:
    img11, img_refs = _more_photos(FILM, 5, "gpt:Reference")
    img11 = changed(
        changed(
            img11,
            "    <gpt:Reference image={scene.image}/>\n  </gpt:Image>\n\n  <!-- view02",
            "    <gpt:Reference image={scene.image}/>\n"
            + img_refs
            + "  </gpt:Image>\n\n  <!-- view02",
        ),
        "纽约红砖街区参考 @Image6。",
        "纽约红砖街区参考 @Image6；" + "、".join(f"@Image{n}" for n in range(7, 12)) + "。",
    )

    assert len(problems(img11, None)) == 1 and "超过 10 张" in problems(img11, None)[0]


def test_a_video_takes_at_most_thirty_references() -> None:
    vid31, vid_refs = _more_photos(FILM, 21, "seedance:Reference")
    vid31 = changed(
        changed(
            vid31,
            "    <seedance:Reference image={view03.image}/>\n",
            "    <seedance:Reference image={view03.image}/>\n" + vid_refs,
        ),
        "纽约红砖街区参考 @Image7。",
        "纽约红砖街区参考 @Image7；" + "、".join(f"@Image{n}" for n in range(11, 32)) + "。",
    )

    assert len(problems(vid31, None)) == 1 and "超过 30 张" in problems(vid31, None)[0]


def test_two_given_photos_with_one_address_are_reported_on_the_later_reference() -> None:
    doubled, dbl_refs = _more_photos(FILM, 2, "seedance:Reference")
    doubled = changed(
        changed(
            changed(doubled, "https://cdn.test/more-1.png", "https://cdn.test/more-0.png"),
            "    <seedance:Reference image={view03.image}/>\n",
            "    <seedance:Reference image={view03.image}/>\n" + dbl_refs,
        ),
        "纽约红砖街区参考 @Image7。",
        "纽约红砖街区参考 @Image7；@Image11、@Image12。",
    )

    assert (
        len(problems(doubled, None)) == 1
        and "第 12 张参考图 {多图1} 和第 11 张 {多图0} 重复" in problems(doubled, None)[0]
    )


def test_references_that_share_an_address_only_through_the_run_file_are_reported_with_it() -> None:
    dup_run = changed(
        RUN,
        '<use output="view02.image" image={view02-v1}/>',
        '<use output="view02.image" image={view01-v1}/>',
    )

    assert (
        len(problems(FILM, dup_run)) == 1
        and "第 9 张参考图 {view02.image} 和第 8 张 {view01.image} 重复"
        in problems(FILM, dup_run)[0]
        and problems(FILM, None) == []
    )


def test_a_picture_prompt_longer_than_the_model_takes_is_reported() -> None:
    long_img = changed(FILM, "双臂自然下垂。<", "双臂自然下垂" + "。浅灰色" * 1000 + "<")

    assert (
        len(problems(long_img, None)) == 1
        and f"超过 {MAX_PROMPT_CHARS} 字" in problems(long_img, None)[0]
    )


def test_a_picture_whose_whole_description_is_blank_is_reported() -> None:
    blank = _emptied(FILM, "capture", "sceneFraming", "sceneSetting")
    found = problems(blank, None)

    assert problems(_emptied(FILM, "sceneFraming", "sceneSetting"), None) == []
    assert (
        len(found) == 1
        and found[0].startswith(f"film.icml 第 {line_of(blank, '<gpt:Image id="scene"')} 行：")
        and "是空的" in found[0]
    ), found


def test_a_video_whose_whole_setting_is_blank_is_reported() -> None:
    blank = changed(FILM, "</icml>", _BLANK_VIDEO + "</icml>")
    found = problems(blank, None)

    assert (
        problems(
            changed(
                blank,
                '<text:Set name="shots" text={blankShots}/>',
                '<text:Set name="audio" text={配乐}/><text:Set name="shots" text={blankShots}/>',
            ),
            None,
        )
        == []
    )
    assert (
        len(found) == 1
        and found[0].startswith(
            f"film.icml 第 {line_of(blank, '<seedance:ReferenceVideo id="blankVideo"')} 行："
        )
        and "是空的" in found[0]
    ), found


def test_a_video_prompt_is_counted_with_its_shots_and_reported_per_request() -> None:
    found = problems(
        changed(FILM, "不做风格化调色。\n", "不做风格化调色" + "。低对比" * 1000 + "\n"), None
    )

    assert len(found) == 2 and all(f"超过 {MAX_PROMPT_CHARS} 字" in p for p in found)
