from __future__ import annotations

from iclip_video.iclip_studio.film.checks import check_project_content, check_run_content
from tests.helpers.film import FILM, RUN, STATES, at, changed, line_of, problems, project_of, run_of

_VIEW03_LINE = line_of(FILM, '<gpt:Image id="view03"')
_HOOK = "这一双，走起来很轻。</hook>"
_MREF = "<gpt:Reference image={modelAPortraitPhoto}/>"
_V1REF = "<gpt:Reference image={view01.image}/>"


def _assert_fault(broken: str, anchor: str, fragment: str) -> None:
    prefix = f"film.icml 第 {line_of(broken, anchor)} 行："
    found = problems(broken, None)
    assert any(p.startswith(prefix) and fragment in p for p in found), (fragment, found)


def test_every_example_state_passes_with_and_without_run_file() -> None:
    for state in STATES:
        assert problems(project_of(state), run_of(state)) == []
        assert problems(project_of(state), None) == []


def test_project_syntax_script_template_and_generation_faults_are_reported_on_their_line() -> None:
    # Standard single-replacement faults anchored on `new`
    for old, new, frag in (
        (
            '<import as="kit" source="@iclip/film-kits"/>',
            '<import as="kit" source="@iclip/film-kits" from="@iclip/text@1"/>',
            "from 和 source 只写一个",
        ),
        ('<import as="kit" source=', "<import source=", "模板包要写 as"),
        ('<import from="@iclip/script@1"/>', '<import as="s" from="@iclip/script@1"/>', "不写 as"),
        (
            '<import as="media" from="@iclip/media@1"/>',
            '<import from="@iclip/media@1"/>',
            "要写 as",
        ),
        (
            '<import as="seedance" from="@iclip/seedance@1"/>',
            '<import as="gpt" from="@iclip/seedance@1"/>',
            "和前面引入的包重名",
        ),
        (
            '<text:Set name="setting" text={studioSetting}/>',
            '<text:Put name="setting" text={studioSetting}/>',
            "不认识的标签 text:Put",
        ),
        (_MREF, "<seedance:Reference image={modelAPortraitPhoto}/>", "不能写在这里"),
        (
            'aspect-ratio="3:4" resolution="2k"/>',
            'aspect-ratio="3:4" resolution="2k" use="2"/>',
            "没有属性 use",
        ),
        (_MREF, "<gpt:Reference image={modelAPortraitPhoto} for={capture}/>", "没有属性 for"),
        (_MREF, "<gpt:Reference image={modelAPortraitPhoto}>半身照</gpt:Reference>", "不收正文"),
        ('<text:Value id="配乐">', '<text:Value id="配 乐">', "不能用的字符"),
        (
            '<text:Set name="capture" text={capture}/>',
            '<text:Set name="capture" text="{capture}"/>',
            "不加引号",
        ),
        ('aspect-ratio="3:4"', "aspect-ratio={capture}", "不能写引用"),
        ('aspect-ratio="3:4" resolution="2k"', 'aspect-ratio="3:4" resolution="1k"', "只能是 2k"),
        ('duration="18"', 'duration="18.0"', "要写整数"),
        ('start="6.0" end="12.0"', 'start="6.00" end="12.0"', "带一位小数"),
        (_V1REF, "<gpt:Reference image={view03.image}/>", f"写在第 {_VIEW03_LINE} 行"),
        (_V1REF, "<gpt:Reference image={view01}/>", "输出是 {view01.image}"),
        (_MREF, "<gpt:Reference image={capture}/>", "image 要「图」"),
        (
            '<text:Render id="view04Prompt" template={kit.picture-v1}>',
            '<text:Render id="view04Prompt" template={kit.picture-v2}>',
            "不是模板包里的模板",
        ),
        (
            "<match><模特B>看着也挺百搭。</match>",
            "<Match><模特B>看着也挺百搭。</Match>",
            "段名 Match 不对",
        ),
        (
            "<match><模特B>看着也挺百搭。</match>",
            "<hook><模特B>看着也挺百搭。</hook>",
            "段名 hook 重复",
        ),
        ("<hook><模特A>这一双", "<hook>这一双", "开头要写说话人"),
        (f"<hook><模特A>{_HOOK}", "<hook><模特A> </hook>", "台词是空的"),
        (f"<hook><模特A>{_HOOK}", "<hook></hook>", "不支持空的段"),
        (
            '<text:Set name="framing" text={view04Framing}/>',
            '<text:Set name="构图" text={view04Framing}/>',
            "没有「构图」这个槽",
        ),
        (
            '<text:Append name="subject" text={模特B身材}/>',
            '<text:Set name="subject" text={模特B身材}/>',
            "只 Set 一次",
        ),
        (
            '<text:Set name="setting" text={sceneSetting}/>',
            '<text:Set name="setting" text={personBPrompt}/>',
            "填 text:Value",
        ),
        (
            '<text:Set name="shots" text={video01Shots}/>',
            '<text:Set name="shots" text={view01Framing}/>',
            "Set 一个 film:Shots",
        ),
        (
            '<text:Append name="subject" text={模特B身材}/>',
            '<text:Append name="subject" text={personBSubject}/>',
            "填了两次",
        ),
        (
            '<gpt:Image id="personB" prompt={personBPrompt}',
            '<gpt:Image id="personB" prompt={personBSubject}',
            "picture-v1",
        ),
    ):
        _assert_fault(changed(FILM, old, new), new, frag)

    # Script inline syntax faults anchored on <hook> / <match>
    for old, new, anchor, frag in (
        ("看着也挺百搭。</match>", "看着也挺百搭 & 好看。</match>", "<match>", "写成 &amp;"),
        (_HOOK, "这一双，<模特B>走起来很轻。</hook>", "<hook>", "第二个说话人"),
        (_HOOK, "这一双，<走|zou>起来很轻。</hook>", "<hook>", "<显示|读法>"),
        (_HOOK, "这一双 | 走起来很轻。</hook>", "<hook>", "单独的 |"),
        (_HOOK, "这一双 || 走起来很轻。</hook>", "<hook>", "不支持 ||"),
        (_HOOK, "这一双 @{weight} 走起来很轻。</hook>", "<hook>", "不支持 @{"),
        (_HOOK, "这一双 {hook} 走起来很轻。</hook>", "<hook>", "不支持花括号"),
        (_HOOK, "这一双参考@Image1，走起来很轻。</hook>", "<hook>", "不能写 @Image"),
        (_HOOK, "这一双 @image，走起来很轻。</hook>", "<hook>", "不能写 @Image"),
        ('<?icml using="@iclip/markup@1"?>\n', "", "<icml>", "第一行要写"),
        (
            "\n\n  <!-- 二、全片设定 -->",
            '\n  <import as="m2" from="@iclip/media@1"/>\n\n  <!-- 二、全片设定 -->',
            '<import as="m2"',
            "写在最前面",
        ),
        (
            "@iclip/director@2",
            "@iclip/director@1",
            '<import as="film"',
            "没有这个包：@iclip/director@1",
        ),
        (
            'source="@iclip/film-kits"',
            'source="@iclip/film-kit"',
            '<import as="kit"',
            "没有这个模板包：@iclip/film-kit",
        ),
        (
            ' aspect-ratio="3:4" resolution="2k"/>',
            ' aspect-ratio="3:4"/>',
            '<gpt:Image id="personB"',
            "缺属性 resolution",
        ),
        (
            '  <film:Shots id="video01Shots">\n',
            '  <film:Shots id="video01Shots"/>\n  <film:Shots id="别的镜头">\n',
            '<film:Shots id="video01Shots"/>',
            "写了 0 个",
        ),
        (
            '<text:Value id="view04Framing">',
            '<text:Value id="view03Framing">',
            '<text:Value id="view03Framing">低机位',
            "名字 view03Framing 重复",
        ),
        (
            '  <text:Value id="模特A声音">',
            '  <script id="另一版">\n    <again><模特A>再来。</again>\n  </script>\n  <text:Value id="模特A声音">',
            '<script id="另一版">',
            "最多写一份剧本",
        ),
        ("    <reply>", "    模特B：\n    <reply>", "    模特B：\n", "只能有空白和注释"),
        (
            '    <text:Set name="framing" text={sceneFraming}/>\n',
            "",
            '<text:Render id="scenePrompt"',
            "「framing」槽必填",
        ),
        (
            '<text:Set name="shots" text={video01Shots}/>',
            '<text:Set name="shots" text={video01Shots}/>\n    <text:Append name="shots" text={video01Shots}/>',
            '<text:Append name="shots"',
            "不 Append",
        ),
        (
            "prompt={video01Prompt}",
            "prompt={view03Prompt}",
            '<seedance:ReferenceVideo id="video01"',
            "multi-shot-video-v1",
        ),
        (
            "    <gpt:Reference image={shoeSolePhoto}/>\n",
            "    <gpt:Reference image={shoeSidePhoto}/><!-- 2 -->\n",
            "<gpt:Reference image={shoeSidePhoto}/><!-- 2 -->",
            "和第 2 张重复",
        ),
    ):
        _assert_fault(changed(FILM, old, new), anchor, frag)
    _assert_fault(
        changed(changed(FILM, "<icml>\n", "<film>\n"), "</icml>", "</film>"),
        "<?icml",
        "只认 @iclip/markup@1",
    )


def test_ordering_markup_deduped_prefixes_and_standalone_checks() -> None:
    swapped = changed(
        FILM,
        '    <text:Set name="subject" text={personBSubject}/>\n    <text:Append name="subject" text={模特B身材}/>',
        '    <text:Append name="subject" text={模特B身材}/>\n    <text:Set name="subject" text={personBSubject}/>',
    )
    assert problems(swapped) == [
        at(
            swapped,
            '<text:Append name="subject" text={模特B身材}/>',
            "「subject」槽要先 Set 再 Append",
        )
    ]

    swapped_lines = (
        FILM.replace("看鞋说：{hook}", "看鞋说：{T}")
        .replace("侧头问：{reply}", "侧头问：{hook}")
        .replace("看鞋说：{T}", "看鞋说：{reply}")
    )
    assert any("先后要和镜头里一致" in p for p in problems(swapped_lines))
    assert problems(changed(FILM, "    <reply>", "    <!-- 注释 -->\n    <reply>")) == []
    assert (
        problems(
            changed(
                FILM, "纽约红砖街区参考 @Image6。", "纽约&amp;红砖&#39;街区&#x41;参考 @Image6。"
            )
        )
        == []
    )

    for old, new, anchor, frag in (
        ("纽约红砖街区参考 @Image6。", "R&D纽约红砖街区参考 @Image6。", "R&D", "&amp;"),
        ("shoeFrontPhoto.jpg", "shoeFrontPhoto.jpg?a=1&b=2", "&b=2", "&amp;"),
        ("纽约红砖街区参考 @Image6。", "纽约红砖街区&nbsp;参考 @Image6。", "&nbsp;", "&amp;"),
        ("纽约红砖街区参考 @Image6。", "纽约红砖街区 < 5 公里参考 @Image6。", "< 5", "&lt;"),
        ('aspect-ratio="3:4"', "aspect-ratio=3:4", "aspect-ratio=3:4", "英文双引号"),
    ):
        b = changed(FILM, old, new)
        assert (
            len(problems(b)) == 1
            and frag in problems(b)[0]
            and f"第 {line_of(b, anchor)} 行" in problems(b)[0]
        )

    assert (
        "没有正确闭合"
        in problems(
            changed(FILM, "纽约红砖街区参考 @Image6。</text:Value>", "纽约红砖街区参考 @Image6。")
        )[0]
    )
    assert "把文件写完整" in problems(FILM[: FILM.index("  <!-- view02")])[0]
    assert "后面不能再写内容" in problems(FILM + "多写\n")[0]
    assert "后面不能再写内容" in check_run_content(RUN + "<use/>\n")[0]

    early = changed(
        changed(
            FILM, "<gpt:Reference image={scene.image}/>", "<gpt:Reference image={view03.image}/>"
        ),
        _V1REF,
        "<gpt:Reference image={view03}/>",
    )
    assert problems(early) == [
        at(
            early,
            "<gpt:Reference image={view03.image}/>",
            f"{{view03.image}} 写在第 {_VIEW03_LINE} 行，要挪到这里之前",
        )
    ]
    missing = changed(
        FILM, "<gpt:Reference image={scene.image}/>", "<gpt:Reference image={场景.image}/>"
    )
    assert problems(missing) == [
        at(missing, "<gpt:Reference image={场景.image}/>", "没有叫 场景 的节点")
    ]

    no_gpt = changed(FILM, '  <import as="gpt" from="@iclip/gpt-image@1"/>\n', "")
    assert len(problems(no_gpt)) == 2 and all(
        "行等：" in p and "没有 import" in p for p in problems(no_gpt)
    )
    note = "  <text:Note>备注</text:Note>\n"
    two_notes = changed(
        changed(FILM, "  <!-- 二、全片设定 -->\n", note + "  <!-- 二、全片设定 -->\n"),
        "  <!-- view02",
        note + "  <!-- view02",
    )
    assert (
        len(problems(two_notes)) == 1
        and "、" in problems(two_notes)[0]
        and "text:Note" in problems(two_notes)[0]
    )

    assert check_project_content(FILM) == []
    assert any(
        "duration 写的是 17" in p
        for p in check_project_content(changed(FILM, 'duration="18"', 'duration="17"'))
    )
    assert "把文件写完整" in check_project_content('<?icml using="@iclip/markup@1"?>\n<icml>')[0]
