from __future__ import annotations

import pytest

from iclip_video.iclip_studio.film.checks import check_project_content, check_run_content
from tests.helpers.film import (
    FILM,
    RUN,
    STATES,
    at,
    changed,
    fault,
    line_of,
    problems,
    project_of,
    run_of,
)

_VIEW03_LINE = line_of(FILM, '<gpt:Image id="view03"')


@pytest.mark.parametrize("state", STATES)
def test_every_state_of_the_example_passes_with_and_without_its_run_file(state: str) -> None:
    assert problems(project_of(state), run_of(state)) == []
    assert problems(project_of(state), None) == []


SYNTAX_FAULTS = [
    fault(
        '<?icml using="@iclip/markup@1"?>\n',
        "",
        '第一行要写 <?icml using="@iclip/markup@1"?>',
        anchor="<icml>",
        id="没有文件头",
    ),
    fault(
        "<icml>\n",
        "<film>\n",
        "只认 @iclip/markup@1 的 <icml>",
        anchor="<?icml",
        also=(("</icml>", "</film>"),),
        id="根标签不对",
    ),
    fault(
        "\n\n  <!-- 二、全片设定 -->",
        '\n  <import as="m2" from="@iclip/media@1"/>\n\n  <!-- 二、全片设定 -->',
        "import 要写在最前面",
        anchor='<import as="m2"',
        id="import 没写在最前面",
    ),
    fault(
        "@iclip/director@2",
        "@iclip/director@1",
        "没有这个包：@iclip/director@1",
        anchor='<import as="film"',
        id="旧写法的包",
    ),
    fault(
        'source="@iclip/film-kits"',
        'source="@iclip/film-kit"',
        "没有这个模板包：@iclip/film-kit",
        anchor='<import as="kit"',
        id="没有的模板包",
    ),
    fault(
        '<import as="kit" source="@iclip/film-kits"/>',
        '<import as="kit" source="@iclip/film-kits" from="@iclip/text@1"/>',
        "import 里 from 和 source 只写一个",
        id="from 和 source 都写了",
    ),
    fault(
        '<import as="kit" source=',
        "<import source=",
        "用 source 引入的模板包要写 as",
        id="模板包没写 as",
    ),
    fault(
        '<import from="@iclip/script@1"/>',
        '<import as="s" from="@iclip/script@1"/>',
        "@iclip/script@1 不写 as",
        id="剧本包写了 as",
    ),
    fault(
        '<import as="media" from="@iclip/media@1"/>',
        '<import from="@iclip/media@1"/>',
        "@iclip/media@1 要写 as，给它的标签起前缀",
        id="标签包没写 as",
    ),
    fault(
        '<import as="seedance" from="@iclip/seedance@1"/>',
        '<import as="gpt" from="@iclip/seedance@1"/>',
        "标签 gpt:Reference 和前面引入的包重名",
        id="引入的标签重名",
    ),
    fault(
        '<text:Set name="setting" text={studioSetting}/>',
        '<text:Put name="setting" text={studioSetting}/>',
        "不认识的标签 text:Put（没有 import 它的包，或包里没有这个标签）",
        id="不认识的标签",
    ),
    fault(
        "<gpt:Reference image={modelAPortraitPhoto}/>",
        "<seedance:Reference image={modelAPortraitPhoto}/>",
        "seedance:Reference 不能写在这里",
        id="写错了位置",
    ),
    fault(
        'aspect-ratio="3:4" resolution="2k"/>',
        'aspect-ratio="3:4" resolution="2k" use="2"/>',
        "gpt:Image 没有属性 use",
        id="没有的属性",
    ),
    fault(
        ' aspect-ratio="3:4" resolution="2k"/>',
        ' aspect-ratio="3:4"/>',
        "gpt:Image 缺属性 resolution",
        anchor='<gpt:Image id="personB"',
        id="缺必填属性",
    ),
    fault(
        '  <film:Shots id="video01Shots">\n',
        '  <film:Shots id="video01Shots"/>\n  <film:Shots id="别的镜头">\n',
        "film:Shots 下的 Shot 要 1–任意 个，写了 0 个",
        anchor='<film:Shots id="video01Shots"/>',
        id="子标签个数不够",
    ),
    fault(
        "<gpt:Reference image={modelAPortraitPhoto}/>",
        "<gpt:Reference image={modelAPortraitPhoto} for={capture}/>",
        "gpt:Reference 没有属性 for",
        id="生图的参考图写了 for",
    ),
    fault(
        "<seedance:Reference image={modelAPortraitPhoto}/>",
        "<seedance:Reference image={modelAPortraitPhoto} for={video01ModelA}/>",
        "seedance:Reference 没有属性 for",
        id="视频的参考图写了 for",
    ),
    fault(
        "<gpt:Reference image={modelAPortraitPhoto}/>",
        "<gpt:Reference image={modelAPortraitPhoto}>半身照</gpt:Reference>",
        "gpt:Reference 不收正文",
        id="生图的参考图写了正文",
    ),
    fault(
        "<seedance:Reference image={modelAPortraitPhoto}/>",
        "<seedance:Reference image={modelAPortraitPhoto}>半身照</seedance:Reference>",
        "seedance:Reference 不收正文",
        id="视频的参考图写了正文",
    ),
    fault(
        '<text:Value id="view04Framing">',
        '<text:Value id="view03Framing">',
        "名字 view03Framing 重复",
        anchor='<text:Value id="view03Framing">低机位',
        id="名字重复",
    ),
    fault(
        '<text:Value id="配乐">',
        '<text:Value id="配 乐">',
        "名字 配 乐 里有不能用的字符",
        id="名字里有空格",
    ),
    fault(
        '<text:Set name="capture" text={capture}/>',
        '<text:Set name="capture" text="{capture}"/>',
        "text 要写引用，如 text={名字}，不加引号",
        id="引用加了引号",
    ),
    fault(
        'aspect-ratio="3:4"',
        "aspect-ratio={capture}",
        "aspect-ratio 是普通值，要加引号，不能写引用",
        id="普通值写成引用",
    ),
    fault(
        'aspect-ratio="3:4" resolution="2k"',
        'aspect-ratio="3:4" resolution="1k"',
        "resolution 只能是 2k，写的是 1k",
        id="没开放的分辨率",
    ),
    fault('duration="18"', 'duration="18.0"', "duration 要写整数，写的是 18.0", id="时长不是整数"),
    fault(
        'start="6.0" end="12.0"',
        'start="6.00" end="12.0"',
        "start 要写秒数，带一位小数，写的是 6.00",
        id="秒数格式不对",
    ),
    fault(
        "<gpt:Reference image={view01.image}/>",
        "<gpt:Reference image={view03.image}/>",
        f"{{view03.image}} 写在第 {_VIEW03_LINE} 行，要挪到这里之前",
        id="先用后定义",
    ),
    fault(
        "<gpt:Reference image={view01.image}/>",
        "<gpt:Reference image={view01}/>",
        "{view01} 写法不对，gpt:Image 的输出是 {view01.image}",
        id="输出路径写错",
    ),
    fault(
        "<gpt:Reference image={modelAPortraitPhoto}/>",
        "<gpt:Reference image={capture}/>",
        "image 要「图」，{capture} 是「文字」",
        id="类型不对",
    ),
    fault(
        '<text:Render id="view04Prompt" template={kit.picture-v1}>',
        '<text:Render id="view04Prompt" template={kit.picture-v2}>',
        "{kit.picture-v2} 不是模板包里的模板，可以写 {kit.picture-v1}、{kit.multi-shot-video-v1}",
        id="没有的模板",
    ),
]

SCRIPT_FAULTS = [
    fault(
        '  <text:Value id="模特A声音">',
        '  <script id="另一版">\n    <again><模特A>再来一次。</again>\n  </script>\n'
        '  <text:Value id="模特A声音">',
        "一个文件最多写一份剧本",
        anchor='<script id="另一版">',
        id="两份剧本",
    ),
    fault(
        "<match><模特B>看着也挺百搭。</match>",
        "<Match><模特B>看着也挺百搭。</Match>",
        "段名 Match 不对：小写英文字母开头，后面是小写英文字母、数字、- 和 _，最长 64 个字符",
        id="段名格式不对",
    ),
    fault(
        "<match><模特B>看着也挺百搭。</match>",
        "<hook><模特B>看着也挺百搭。</hook>",
        "段名 hook 重复",
        id="段名重复",
    ),
    fault(
        "    <reply>",
        "    模特B：\n    <reply>",
        "剧本里段与段之间只能有空白和注释，一段写成 <段名>……</段名>",
        anchor="    模特B：\n",
        id="段外写了字",
    ),
    fault(
        "<hook><模特A>这一双",
        "<hook>这一双",
        "段 hook 开头要写说话人，如 <短发女生>",
        id="没写说话人",
    ),
    fault(
        "<hook><模特A>这一双，走起来很轻。</hook>",
        "<hook><模特A> </hook>",
        "段 hook 的台词是空的",
        id="台词是空的",
    ),
    fault(
        "看着也挺百搭。</match>",
        "看着也挺百搭 & 好看。</match>",
        "台词里的 & 要写成 &amp;",
        anchor="<match>",
        id="与号没转义",
    ),
    fault(
        "这一双，走起来很轻。</hook>",
        "这一双，<模特B>走起来很轻。</hook>",
        "剧本里不支持一段里写第二个说话人",
        anchor="<hook>",
        id="第二个说话人",
    ),
    fault(
        "这一双，走起来很轻。</hook>",
        "这一双，<走|zou>起来很轻。</hook>",
        "剧本里不支持 <显示|读法> 的写法",
        anchor="<hook>",
        id="显示和读法",
    ),
    fault(
        "这一双，走起来很轻。</hook>",
        "这一双 | 走起来很轻。</hook>",
        "剧本里不支持单独的 |",
        anchor="<hook>",
        id="单独的竖线",
    ),
    fault(
        "这一双，走起来很轻。</hook>",
        "这一双 || 走起来很轻。</hook>",
        "剧本里不支持 ||",
        anchor="<hook>",
        id="两条竖线",
    ),
    fault(
        "这一双，走起来很轻。</hook>",
        "这一双 @{weight} 走起来很轻。</hook>",
        "剧本里不支持 @{…}",
        anchor="<hook>",
        id="at 花括号",
    ),
    fault(
        "这一双，走起来很轻。</hook>",
        "这一双 {hook} 走起来很轻。</hook>",
        "剧本里不支持花括号",
        anchor="<hook>",
        id="花括号",
    ),
    fault(
        "<hook><模特A>这一双，走起来很轻。</hook>",
        "<hook></hook>",
        "剧本里不支持空的段",
        id="空的段",
    ),
    fault(
        "这一双，走起来很轻。</hook>",
        "这一双参考@Image1，走起来很轻。</hook>",
        "台词 hook 里不能写 @Image",
        anchor="<hook>",
        id="台词里写了图号",
    ),
    fault(
        "这一双，走起来很轻。</hook>",
        "这一双 @image，走起来很轻。</hook>",
        "台词 hook 里不能写 @Image",
        anchor="<hook>",
        id="台词里写了小写的图号",
    ),
]

TEMPLATE_FAULTS = [
    fault(
        '<text:Set name="framing" text={view04Framing}/>',
        '<text:Set name="构图" text={view04Framing}/>',
        "模板 picture-v1 没有「构图」这个槽，可以写 capture、subject、framing、setting",
        id="没有的槽",
    ),
    fault(
        '<text:Append name="subject" text={模特B身材}/>',
        '<text:Set name="subject" text={模特B身材}/>',
        "「subject」槽只 Set 一次，后面的用 Append",
        id="一个槽 Set 两次",
    ),
    fault(
        '    <text:Set name="framing" text={sceneFraming}/>\n',
        "",
        "模板 picture-v1 的「framing」槽必填，没有填",
        anchor='<text:Render id="scenePrompt"',
        id="必填的槽没填",
    ),
    fault(
        '<text:Set name="setting" text={sceneSetting}/>',
        '<text:Set name="setting" text={personBPrompt}/>',
        "「setting」槽里填 text:Value，{personBPrompt} 不是",
        id="槽里填了 Render",
    ),
    fault(
        '<text:Set name="shots" text={video01Shots}/>',
        '<text:Set name="shots" text={view01Framing}/>',
        "「shots」槽要 Set 一个 film:Shots，{view01Framing} 不是",
        id="镜头槽填了文字",
    ),
    fault(
        '<text:Set name="shots" text={video01Shots}/>',
        '<text:Set name="shots" text={video01Shots}/>\n'
        '    <text:Append name="shots" text={video01Shots}/>',
        "「shots」槽只 Set 一个 film:Shots，不 Append",
        anchor='<text:Append name="shots"',
        id="镜头槽 Append",
    ),
    fault(
        '<text:Append name="subject" text={模特B身材}/>',
        '<text:Append name="subject" text={personBSubject}/>',
        "{personBSubject} 在这个 Render 里填了两次",
        id="同一段文字填两次",
    ),
]

GENERATION_FAULTS = [
    fault(
        '  <text:Render id="video01Prompt"',
        '  <gpt:Image id="多余" prompt={video01Shots} aspect-ratio="16:9" resolution="2k"/>\n'
        '  <text:Render id="video01Prompt"',
        "生图的 prompt 要写 picture-v1 模板的 text:Render",
        anchor='<gpt:Image id="多余"',
        id="生图的提示词是镜头",
    ),
    fault(
        '<gpt:Image id="personB" prompt={personBPrompt}',
        '<gpt:Image id="personB" prompt={personBSubject}',
        "生图的 prompt 要写 picture-v1 模板的 text:Render",
        id="生图的提示词直接写文字",
    ),
    fault(
        "prompt={video01Prompt}",
        "prompt={view03Prompt}",
        "视频的 prompt 要写 multi-shot-video-v1 模板的 text:Render",
        anchor='<seedance:ReferenceVideo id="video01"',
        id="视频的提示词是画面模板",
    ),
    fault(
        "    <gpt:Reference image={shoeSolePhoto}/>\n",
        "    <gpt:Reference image={shoeSidePhoto}/><!-- 又一张 -->\n",
        "第 3 张参考图 {shoeSidePhoto} 和第 2 张重复了，去掉第 3 张，并修正其它受影响的图片编号",
        anchor="<gpt:Reference image={shoeSidePhoto}/><!-- 又一张 -->",
        id="同一张图列两次",
    ),
]


@pytest.mark.parametrize(
    ("edit", "also", "anchor", "message"),
    SYNTAX_FAULTS + SCRIPT_FAULTS + TEMPLATE_FAULTS + GENERATION_FAULTS,
)
def test_one_fault_in_the_project_file_is_reported_on_its_line(
    edit: tuple[str, str], also: tuple[tuple[str, str], ...], anchor: str, message: str
) -> None:
    broken = changed(FILM, *edit)
    for old, new in also:
        broken = changed(broken, old, new)

    found = problems(broken, None)

    assert at(broken, anchor, message) in found, found


def test_an_append_written_before_its_set_is_one_problem() -> None:
    swapped = changed(
        FILM,
        '    <text:Set name="subject" text={personBSubject}/>\n'
        '    <text:Append name="subject" text={模特B身材}/>',
        '    <text:Append name="subject" text={模特B身材}/>\n'
        '    <text:Set name="subject" text={personBSubject}/>',
    )

    assert problems(swapped) == [
        at(
            swapped,
            '<text:Append name="subject" text={模特B身材}/>',
            "「subject」槽要先 Set 再 Append",
        )
    ]


def test_lines_must_be_spoken_in_script_order() -> None:
    swapped = (
        FILM.replace("看鞋说：{hook}", "看鞋说：{TEMP}")
        .replace("侧头问：{reply}", "侧头问：{hook}")
        .replace("看鞋说：{TEMP}", "看鞋说：{reply}")
    )

    assert problems(swapped) == [
        at(
            swapped,
            '<script id="lines">',
            "剧本里台词的先后要和镜头里一致，"
            "镜头里依次是 reply、hook、answer、match、stride、daily、close",
        )
    ]


def test_comments_between_script_segments_are_allowed() -> None:
    commented = changed(FILM, "    <reply>", "    <!-- 第二句 -->\n    <reply>")

    assert problems(commented) == []


MARKUP_FAULTS = [
    pytest.param(
        "纽约红砖街区参考 @Image6。",
        "R&D纽约红砖街区参考 @Image6。",
        "R&D",
        "& 要写成 &amp;",
        id="正文里的与号",
    ),
    pytest.param(
        "https://preview.invalid/uploads/shoeFrontPhoto.jpg",
        "https://preview.invalid/uploads/shoeFrontPhoto.jpg?a=1&b=2",
        "&b=2",
        "& 要写成 &amp;",
        id="属性值里的与号",
    ),
    pytest.param(
        "纽约红砖街区参考 @Image6。",
        "纽约红砖街区&nbsp;参考 @Image6。",
        "&nbsp;",
        "& 要写成 &amp;",
        id="XML 不认的实体",
    ),
    pytest.param(
        "纽约红砖街区参考 @Image6。",
        "纽约红砖街区 < 5 公里参考 @Image6。",
        "< 5",
        "正文里的 < 要写成 &lt;",
        id="正文里的小于号",
    ),
    pytest.param(
        'aspect-ratio="3:4"',
        "aspect-ratio=3:4",
        "aspect-ratio=3:4",
        "属性值要加英文双引号，引用要写成 {名字}",
        id="属性值没加引号",
    ),
]


@pytest.mark.parametrize(("old", "new", "anchor", "message"), MARKUP_FAULTS)
def test_markup_mistakes_are_reported_in_words_on_their_line(
    old: str, new: str, anchor: str, message: str
) -> None:
    broken = changed(FILM, old, new)

    assert problems(broken) == [at(broken, anchor, message)]


def test_entities_that_xml_knows_are_allowed() -> None:
    escaped = changed(
        FILM, "纽约红砖街区参考 @Image6。", "纽约&amp;红砖&#39;街区&#x41;参考 @Image6。"
    )

    assert problems(escaped) == []


def test_an_element_left_open_is_reported_where_it_opens() -> None:
    broken = changed(FILM, "纽约红砖街区参考 @Image6。</text:Value>", "纽约红砖街区参考 @Image6。")

    assert problems(broken) == [
        at(
            broken,
            '<text:Value id="view01Setting">',
            f"<text:Value> 没有正确闭合，到第 {line_of(broken, '</icml>')} 行遇到了 </icml>",
        )
    ]


def test_a_file_that_stops_early_asks_for_the_rest() -> None:
    cut = FILM[: FILM.index("  <!-- view02")]

    assert problems(cut) == [
        f"film.icml 第 {cut.count(chr(10)) + 1} 行："
        "文件到这里就结束了，<icml> 没有闭合；把文件写完整"
    ]


def test_nothing_may_follow_the_root_element() -> None:
    project = FILM + "多写的一行\n"
    run = RUN + "<use/>\n"

    assert problems(project) == [
        f"film.icml 第 {line_of(project, '多写的一行')} 行：</icml> 后面不能再写内容"
    ]
    assert check_run_content(run) == [
        f"film.icrun 第 {run.count(chr(10))} 行：</icrun> 后面不能再写内容"
    ]


def test_a_name_defined_later_is_reported_once_at_its_first_reference() -> None:
    early = changed(
        changed(
            FILM, "<gpt:Reference image={scene.image}/>", "<gpt:Reference image={view03.image}/>"
        ),
        "<gpt:Reference image={view01.image}/>",
        "<gpt:Reference image={view03}/>",
    )

    assert problems(early) == [
        at(
            early,
            "<gpt:Reference image={view03.image}/>",
            f"{{view03.image}} 写在第 {_VIEW03_LINE} 行，要挪到这里之前",
        )
    ]


def test_a_name_defined_nowhere_is_reported_as_missing() -> None:
    missing = changed(
        FILM, "<gpt:Reference image={scene.image}/>", "<gpt:Reference image={场景.image}/>"
    )

    assert problems(missing) == [
        at(missing, "<gpt:Reference image={场景.image}/>", "没有叫 场景 的节点")
    ]


def lines_with(source: str, needle: str) -> list[int]:
    return [number for number, line in enumerate(source.splitlines(), start=1) if needle in line]


def test_tags_whose_prefix_is_not_imported_are_reported_once_per_tag() -> None:
    broken = changed(FILM, '  <import as="gpt" from="@iclip/gpt-image@1"/>\n', "")
    images, references = lines_with(broken, "<gpt:Image "), lines_with(broken, "<gpt:Reference ")
    assert len(images) > 3 and len(references) > 3

    assert problems(broken) == [
        f"film.icml 第 {'、'.join(map(str, images[:3]))} 行等：gpt:Image 的前缀 gpt 没有 import",
        f"film.icml 第 {'、'.join(map(str, references[:3]))} 行等："
        "gpt:Reference 的前缀 gpt 没有 import",
    ]


@pytest.mark.parametrize("count", [1, 2])
def test_an_unknown_tag_of_an_imported_prefix_lists_every_line(count: int) -> None:
    note = "  <text:Note>备注</text:Note>\n"
    broken = changed(FILM, "  <!-- 二、全片设定 -->\n", note + "  <!-- 二、全片设定 -->\n")
    if count == 2:
        broken = changed(broken, "  <!-- view02", note + "  <!-- view02")
    listed = "、".join(map(str, lines_with(broken, "<text:Note>")))

    assert problems(broken) == [
        f"film.icml 第 {listed} 行："
        "不认识的标签 text:Note（没有 import 它的包，或包里没有这个标签）"
    ]


def test_saving_the_project_file_checks_that_file_alone() -> None:
    assert check_project_content(FILM) == []
    assert check_project_content(changed(FILM, 'duration="18"', 'duration="17"')) == [
        at(FILM, '<seedance:ReferenceVideo id="video01"', "duration 写的是 17，这组镜头是 18 秒")
    ]
    assert check_project_content('<?icml using="@iclip/markup@1"?>\n<icml>') == [
        "film.icml 第 2 行：文件到这里就结束了，<icml> 没有闭合；把文件写完整"
    ]
