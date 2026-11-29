from __future__ import annotations

from iclip_video.shot_rules import MAX_PROMPT_CHARS
from tests.helpers.film import FILM, RUN, at, changed, line_of, problems

_SCRIPT = FILM[
    FILM.index('  <script id="lines">') : FILM.index("  </script>\n") + len("  </script>\n")
]
_VIEW01 = FILM[
    FILM.index('  <gpt:Image id="view01"') : FILM.index("  </gpt:Image>\n")
    + len("  </gpt:Image>\n")
]
_S6 = "纽约红砖街区参考 @Image6。</text:Value>"


def _more_photos(source: str, count: int, tag: str) -> tuple[str, str]:
    photos = "".join(
        f'  <media:Image id="多图{n}" src="https://cdn.test/more-{n}.png"/>\n' for n in range(count)
    )
    return (
        changed(source, "\n  <!-- 二、全片设定 -->", f"\n{photos}\n  <!-- 二、全片设定 -->"),
        "".join(f"    <{tag} image={{多图{n}}}/>\n" for n in range(count)),
    )


def _assert_fault(broken: str, anchor: str, frag: str) -> None:
    prefix = f"film.icml 第 {line_of(broken, anchor)} 行："
    found = problems(broken, None)
    assert any(p.startswith(prefix) and frag in p for p in found), (frag, found)


def test_reference_numbering_shot_timing_and_script_binding_faults() -> None:
    for w in ("@Image", "@Image0", "@Image06", "@Image 6", "@image6", "@IMAGE6"):
        _assert_fault(
            changed(FILM, _S6, f"纽约红砖街区参考 {w}。</text:Value>"),
            '<text:Value id="view01Setting">',
            f"图号 {w} 写错了",
        )

    for old, new, anchor, frag in (
        (
            ">参考@Image8，中景",
            ">参考@image8，中景",
            '<film:Shot start="0.0" end="6.0"',
            "图号 @image8 写错了",
        ),
        (_S6, "纽约红砖街区。</text:Value>", '<gpt:Image id="view01"', "没有写 @Image6"),
        (
            _S6,
            "纽约红砖街区参考 @Image7。</text:Value>",
            '<gpt:Image id="view01"',
            "@Image7 没有对应的参考图",
        ),
        (
            "神情轻松。</text:Value>",
            "神情轻松，参考 @Image1。</text:Value>",
            '<gpt:Image id="personB"',
            "不能写图号",
        ),
        (
            ">参考@Image10，硬切",
            ">参考@Image11，硬切",
            '<seedance:ReferenceVideo id="video01"',
            "@Image11 没有对应的参考图",
        ),
        (
            '<text:Set name="person" text={video02ModelA}/>',
            '<text:Set name="person" text={video01ModelA}/>',
            '<text:Value id="video01ModelA">',
            "现在用在了 2 个",
        ),
        (
            '<text:Set name="person" text={video02ModelA}/>',
            '<text:Set name="person" text={video01ModelA}/>',
            '<text:Value id="video02ModelA">',
            "现在用在了 0 个",
        ),
        (
            "  <!-- view02：",
            _VIEW01.replace('id="view01"', 'id="view01Copy"') + "\n  <!-- view02：",
            '<text:Value id="view01Subject">',
            "现在用在了 2 个：view01、view01Copy",
        ),
        (
            'end="12.0" view={view02.image}>',
            'end="12.0" view={view01.image}>',
            '<film:Shot start="6.0" end="12.0"',
            "只给一个镜头用",
        ),
        (
            ">参考@Image8，中景，平视，",
            ">中景，平视，参考@Image8，",
            '<film:Shot start="0.0" end="6.0"',
            "以「参考@Image8，」开头",
        ),
        (
            "纽约红砖街区参考 @Image7。</text:Value>",
            "纽约红砖街区参考 @Image7，光线与 @Image8 一致。</text:Value>",
            '<seedance:ReferenceVideo id="video01"',
            "只在那一镜开头写一次",
        ),
        (
            '<film:Shot start="0.0" end="6.0"',
            '<film:Shot start="1.0" end="6.0"',
            '<film:Shot start="1.0" end="6.0"',
            "从 0.0 开始",
        ),
        (
            'start="6.0" end="12.0"',
            'start="6.1" end="12.0"',
            'start="6.1" end="12.0"',
            "没接上上一个的结束",
        ),
        (
            '<film:Shot start="12.0" end="18.0"',
            '<film:Shot start="12.0" end="12.0"',
            '<film:Shot start="12.0" end="12.0"',
            "结束要晚于开始",
        ),
        (
            ">参考@Image10，硬切，近景，平视。模特B低头看了看模特A的鞋，抬头对着镜头笑。她说：{match}<",
            ">{match}<",
            '<film:Shot start="12.0"',
            "镜头正文是空的",
        ),
        (
            '  <seedance:ReferenceVideo id="video01"',
            '  <text:Render id="备" template={kit.multi-shot-video-v1}><text:Set name="capture" text={videoCapture}/><text:Set name="shots" text={video01Shots}/></text:Render>\n  <seedance:ReferenceVideo id="备用" model="sd2.5" prompt={备} duration="18" aspect-ratio="16:9"/>\n  <seedance:ReferenceVideo id="video01"',
            '<film:Shots id="video01Shots">',
            "用在了 2 个",
        ),
        (
            '  <text:Render id="video01Prompt"',
            '  <film:Shots id="备用镜头"><film:Shot start="0.0" end="4.0">空镜。</film:Shot></film:Shots>\n  <text:Render id="video01Prompt"',
            '<film:Shots id="备用镜头">',
            "用在了 0 个",
        ),
        (
            "看鞋说：{hook}",
            "看鞋说：{这一双，走起来很轻。}",
            '<film:Shot start="0.0"',
            "要写剧本里的段名",
        ),
        ("她笑着说：{close}", "她笑着说：好。", "<close>", "没有被任何镜头引用"),
        ("她说：{answer}", "她说：{hook} {answer}", '<film:Shot start="6.0"', "已经引用过"),
        (
            'duration="18"',
            'duration="17"',
            '<seedance:ReferenceVideo id="video01"',
            "这组镜头是 18 秒",
        ),
        (
            '<gpt:Image id="view01" prompt={view01Prompt} aspect-ratio="16:9"',
            '<gpt:Image id="view01" prompt={view01Prompt} aspect-ratio="9:16"',
            '<film:Shot start="0.0"',
            "机位图 view01 的画幅是 9:16",
        ),
    ):
        _assert_fault(changed(FILM, old, new), anchor, frag)

    moved_script = changed(
        changed(FILM, _SCRIPT, ""), "  </film:Shots>\n", "  </film:Shots>\n" + _SCRIPT
    )
    _assert_fault(
        moved_script, '<film:Shots id="video01Shots">', "写在引用它台词的 film:Shots 之前"
    )


def test_cross_video_rules_reference_caps_duplicate_urls_and_prompt_limits() -> None:
    moved = changed(
        FILM,
        "    <seedance:Reference image={view06.image}/>\n  </seedance:ReferenceVideo>\n</icml>",
        "    <seedance:Reference image={view03.image}/>\n  </seedance:ReferenceVideo>\n</icml>",
    )
    assert (
        len(problems(moved, None)) == 1 and "那一镜不在视频 video02 里" in problems(moved, None)[0]
    )

    long_shots = changed(
        FILM, '<film:Shot start="10.0" end="15.0"', '<film:Shot start="10.0" end="31.0"'
    )
    v2 = '<seedance:ReferenceVideo id="video02"'
    assert problems(long_shots) == [
        at(long_shots, v2, "duration 写的是 15，这组镜头是 31 秒"),
        at(long_shots, v2, "video02 有 31 秒，超出 sd2.5 的 4–30 秒，按段落重新分组"),
    ]
    tall = changed(FILM, 'duration="15" aspect-ratio="16:9"', 'duration="15" aspect-ratio="9:16"')
    for view in ("view04", "view05", "view06"):
        tall = changed(
            tall,
            f'<gpt:Image id="{view}" prompt={{{view}Prompt}} aspect-ratio="16:9"',
            f'<gpt:Image id="{view}" prompt={{{view}Prompt}} aspect-ratio="9:16"',
        )
    assert any("所有视频的画幅要相同" in p for p in problems(tall))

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

    long_img = changed(FILM, "双臂自然下垂。<", "双臂自然下垂" + "。浅灰色" * 1000 + "<")
    assert (
        len(problems(long_img, None)) == 1
        and f"超过 {MAX_PROMPT_CHARS} 字" in problems(long_img, None)[0]
    )
    found = problems(
        changed(FILM, "不做风格化调色。\n", "不做风格化调色" + "。低对比" * 1000 + "\n"), None
    )
    assert len(found) == 2 and all(f"超过 {MAX_PROMPT_CHARS} 字" in p for p in found)
