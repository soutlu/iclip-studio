from __future__ import annotations

import pytest

from iclip_video.iclip_studio.film.checks import check_project_content, check_run_content
from tests.helpers.film import (
    FILM,
    GENERATED,
    PHOTOS,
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
_SCENE_SETTING_LINE = line_of(FILM, '<text:Value id="sceneSetting">')
_HOOK = "这一双，走起来很轻。</hook>"
_PERSON_B_OPEN = '<gpt:Image id="personB" prompt={personBPrompt} aspect-ratio="3:4" resolution="2k"'
_PERSON_B = _PERSON_B_OPEN + "/>"
_S1_VIEW = 'end="6.0" view={view01.image}>'
_SOLE_SRC = f'src="{PHOTOS["shoeSolePhoto"]}"'
_PERSON_B_SRC = f'src="{GENERATED["personB"]}"'


@pytest.mark.parametrize("state", STATES)
def test_every_state_of_the_example_passes_with_and_without_its_run_file(state: str) -> None:
    assert problems(project_of(state), run_of(state)) == []
    assert problems(project_of(state), None) == []


@pytest.mark.parametrize(
    ("edit", "also", "anchor", "fragment"),
    (
        fault(
            '<import as="kit" source="@iclip/film-kits"/>',
            '<import as="kit" source="@iclip/film-kits" from="@iclip/text@1"/>',
            "from 和 source 只写一个",
            id="from 和 source 都写了",
        ),
        fault('<import as="kit" source=', "<import source=", "模板包要写 as", id="模板包没写 as"),
        fault(
            '<import from="@iclip/script@1"/>',
            '<import as="s" from="@iclip/script@1"/>',
            "不写 as",
            id="剧本包写了 as",
        ),
        fault(
            '<import as="media" from="@iclip/media@1"/>',
            '<import from="@iclip/media@1"/>',
            "要写 as",
            id="标签包没写 as",
        ),
        fault(
            '<import as="seedance" from="@iclip/seedance@2"/>',
            '<import as="seedance" from="@iclip/seedance@2"/>\n  <import as="gpt" from="@iclip/media@1"/>',
            "标签 gpt:Image 和前面引入的包重名",
            anchor='<import as="gpt" from="@iclip/media@1"/>',
            id="引入的标签重名",
        ),
        fault(
            '<text:Set name="setting" text={studioSetting}/>',
            '<text:Put name="setting" text={studioSetting}/>',
            "不认识的标签 text:Put",
            id="不认识的标签",
        ),
        fault(
            _PERSON_B,
            _PERSON_B_OPEN + '><text:Set name="capture" text={capture}/></gpt:Image>',
            "不能写在这里",
            anchor=_PERSON_B_OPEN,
            id="写错了位置",
        ),
        fault(
            'aspect-ratio="3:4" resolution="2k"/>',
            'aspect-ratio="3:4" resolution="2k" use="2"/>',
            "没有属性 use",
            id="没有的属性",
        ),
        fault(
            _PERSON_B,
            _PERSON_B_OPEN + ">半身照</gpt:Image>",
            "不收正文",
            id="生图节点写了正文",
        ),
        fault(
            '<text:Value id="配乐">', '<text:Value id="配 乐">', "不能用的字符", id="名字里有空格"
        ),
        fault(
            '<text:Set name="capture" text={capture}/>',
            '<text:Set name="capture" text="{capture}"/>',
            "不加引号",
            id="引用加了引号",
        ),
        fault('aspect-ratio="3:4"', "aspect-ratio={capture}", "不能写引用", id="普通值写成引用"),
        fault(
            'aspect-ratio="3:4" resolution="2k"',
            'aspect-ratio="3:4" resolution="1k"',
            "只能是 2k",
            id="没开放的分辨率",
        ),
        fault('duration="18"', 'duration="18.0"', "要写整数", id="时长不是整数"),
        fault('start="6.0" end="12.0"', 'start="6.00" end="12.0"', "带一位小数", id="秒数格式不对"),
        fault(
            '<text:Set name="setting" text={studioSetting}/>',
            '<text:Set name="setting" text={sceneSetting}/>',
            f"写在第 {_SCENE_SETTING_LINE} 行",
            id="先用后定义",
        ),
        fault(_S1_VIEW, 'end="6.0" view={view01}>', "输出是 {view01.image}", id="输出路径写错"),
        fault(_S1_VIEW, 'end="6.0" view={capture}>', "view 要「图」", id="类型不对"),
        fault(
            '<text:Render id="view04Prompt" template={kit.picture-v1}>',
            '<text:Render id="view04Prompt" template={kit.picture-v2}>',
            "不是模板包里的模板",
            id="没有的模板",
        ),
        fault(
            "<match><模特B>看着也挺百搭。</match>",
            "<Match><模特B>看着也挺百搭。</Match>",
            "段名 Match 不对",
            id="段名格式不对",
        ),
        fault(
            "<match><模特B>看着也挺百搭。</match>",
            "<hook><模特B>看着也挺百搭。</hook>",
            "段名 hook 重复",
            id="段名重复",
        ),
        fault("<hook><模特A>这一双", "<hook>这一双", "开头要写说话人", id="没写说话人"),
        fault(f"<hook><模特A>{_HOOK}", "<hook><模特A> </hook>", "台词是空的", id="台词是空的"),
        fault(f"<hook><模特A>{_HOOK}", "<hook></hook>", "不支持空的段", id="空的段"),
        fault(
            '<text:Set name="framing" text={view04Framing}/>',
            '<text:Set name="构图" text={view04Framing}/>',
            "没有「构图」这个槽",
            id="没有的槽",
        ),
        fault(
            '<text:Append name="subject" text={模特B身材}/>',
            '<text:Set name="subject" text={模特B身材}/>',
            "只 Set 一次",
            id="一个槽 Set 两次",
        ),
        fault(
            '<text:Set name="setting" text={sceneSetting}/>',
            '<text:Set name="setting" text={personBPrompt}/>',
            "填 text:Value",
            id="槽里填了 Render",
        ),
        fault(
            '<text:Set name="shots" text={video01Shots}/>',
            '<text:Set name="shots" text={view01Framing}/>',
            "Set 一个 film:Shots",
            id="镜头槽填了文字",
        ),
        fault(
            '<text:Append name="subject" text={模特B身材}/>',
            '<text:Append name="subject" text={personBSubject}/>',
            "填了两次",
            id="同一段文字填两次",
        ),
        fault(
            '<gpt:Image id="personB" prompt={personBPrompt}',
            '<gpt:Image id="personB" prompt={personBSubject}',
            "picture-v1",
            id="生图的提示词直接写文字",
        ),
        fault(
            "看着也挺百搭。</match>",
            "看着也挺百搭 & 好看。</match>",
            "写成 &amp;",
            anchor="<match>",
            id="与号没转义",
        ),
        fault(
            _HOOK,
            "这一双，<模特B>走起来很轻。</hook>",
            "第二个说话人",
            anchor="<hook>",
            id="第二个说话人",
        ),
        fault(
            _HOOK,
            "这一双，<走|zou>起来很轻。</hook>",
            "<显示|读法>",
            anchor="<hook>",
            id="显示和读法",
        ),
        fault(_HOOK, "这一双 | 走起来很轻。</hook>", "单独的 |", anchor="<hook>", id="单独的竖线"),
        fault(_HOOK, "这一双 || 走起来很轻。</hook>", "不支持 ||", anchor="<hook>", id="两条竖线"),
        fault(
            _HOOK,
            "这一双 @{personB.image} 走起来很轻。</hook>",
            "台词 hook 里不能引用图片",
            anchor="<hook>",
            id="台词里引用图片",
        ),
        fault(
            _HOOK, "这一双 {hook} 走起来很轻。</hook>", "不支持花括号", anchor="<hook>", id="花括号"
        ),
        fault(
            _HOOK,
            "这一双参考@Image1，走起来很轻。</hook>",
            "台词 hook 里不能引用图片",
            anchor="<hook>",
            id="台词里写了 @Image",
        ),
        fault(
            _HOOK,
            "这一双 @image，走起来很轻。</hook>",
            "台词 hook 里不能引用图片",
            anchor="<hook>",
            id="台词里写了小写的 @image",
        ),
        fault(
            '<?icml using="@iclip/markup@1"?>\n',
            "",
            "第一行要写",
            anchor="<icml>",
            id="没有文件头",
        ),
        fault(
            "<icml>\n",
            "<film>\n",
            "只认 @iclip/markup@1",
            anchor="<?icml",
            also=(("</icml>", "</film>"),),
            id="根标签不对",
        ),
        fault(
            "\n\n  <!-- 二、全片设定 -->",
            '\n  <import as="m2" from="@iclip/media@1"/>\n\n  <!-- 二、全片设定 -->',
            "写在最前面",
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
            ' aspect-ratio="3:4" resolution="2k"/>',
            ' aspect-ratio="3:4"/>',
            "缺属性 resolution",
            anchor='<gpt:Image id="personB"',
            id="缺必填属性",
        ),
        fault(
            '  <film:Shots id="video01Shots">\n',
            '  <film:Shots id="video01Shots"/>\n  <film:Shots id="别的镜头">\n',
            "写了 0 个",
            anchor='<film:Shots id="video01Shots"/>',
            id="子标签个数不够",
        ),
        fault(
            '<text:Value id="view04Framing">',
            '<text:Value id="view03Framing">',
            "名字 view03Framing 重复",
            anchor='<text:Value id="view03Framing">低机位',
            id="名字重复",
        ),
        fault(
            '  <text:Value id="模特A声音">',
            '  <script id="另一版">\n    <again><模特A>再来。</again>\n  </script>\n  <text:Value id="模特A声音">',
            "最多写一份剧本",
            anchor='<script id="另一版">',
            id="两份剧本",
        ),
        fault(
            "    <reply>",
            "    模特B：\n    <reply>",
            "只能有空白和注释",
            anchor="    模特B：\n",
            id="段外写了字",
        ),
        fault(
            '    <text:Set name="framing" text={sceneFraming}/>\n',
            "",
            "「framing」槽必填",
            anchor='<text:Render id="scenePrompt"',
            id="必填的槽没填",
        ),
        fault(
            '<text:Set name="shots" text={video01Shots}/>',
            '<text:Set name="shots" text={video01Shots}/>\n    <text:Append name="shots" text={video01Shots}/>',
            "不 Append",
            anchor='<text:Append name="shots"',
            id="镜头槽 Append",
        ),
        fault(
            "prompt={video01Prompt}",
            "prompt={view03Prompt}",
            "multi-shot-video-v1",
            anchor='<seedance:ReferenceVideo id="video01"',
            id="视频的提示词是画面模板",
        ),
    ),
)
def test_one_fault_in_the_project_file_is_reported_on_its_line(
    edit: tuple[str, str], also: tuple[tuple[str, str], ...], anchor: str, fragment: str
) -> None:
    broken = changed(FILM, *edit)
    for old, new in also:
        broken = changed(broken, old, new)
    prefix = f"film.icml 第 {line_of(broken, anchor)} 行："
    found = problems(broken, None)

    assert any(p.startswith(prefix) and fragment in p for p in found), (fragment, found)


def test_an_append_written_before_its_set_is_one_problem() -> None:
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


def test_lines_must_be_spoken_in_script_order() -> None:
    swapped_lines = (
        FILM.replace("看鞋说：{hook}", "看鞋说：{T}")
        .replace("侧头问：{reply}", "侧头问：{hook}")
        .replace("看鞋说：{T}", "看鞋说：{reply}")
    )

    assert any("先后要和镜头里一致" in p for p in problems(swapped_lines))


def test_comments_between_script_segments_are_allowed() -> None:
    assert problems(changed(FILM, "    <reply>", "    <!-- 注释 -->\n    <reply>")) == []


def test_entities_that_xml_knows_are_allowed() -> None:
    assert (
        problems(
            changed(
                FILM,
                "纽约红砖街区参考 @{scene.image}。",
                "纽约&amp;红砖&#39;街区&#x41;参考 @{scene.image}。",
            )
        )
        == []
    )


@pytest.mark.parametrize(
    ("old", "new", "anchor", "frag"),
    (
        pytest.param(
            "纽约红砖街区参考 @{scene.image}。",
            "R&D纽约红砖街区参考 @{scene.image}。",
            "R&D",
            "&amp;",
            id="正文里的与号",
        ),
        pytest.param(
            "shoeFrontPhoto.jpg",
            "shoeFrontPhoto.jpg?a=1&b=2",
            "&b=2",
            "&amp;",
            id="属性值里的与号",
        ),
        pytest.param(
            "纽约红砖街区参考 @{scene.image}。",
            "纽约红砖街区&nbsp;参考 @{scene.image}。",
            "&nbsp;",
            "&amp;",
            id="XML 不认的实体",
        ),
        pytest.param(
            "纽约红砖街区参考 @{scene.image}。",
            "纽约红砖街区 < 5 公里参考 @{scene.image}。",
            "< 5",
            "&lt;",
            id="正文里的小于号",
        ),
        pytest.param(
            'aspect-ratio="3:4"',
            "aspect-ratio=3:4",
            "aspect-ratio=3:4",
            "英文双引号",
            id="属性值没加引号",
        ),
    ),
)
def test_markup_mistakes_are_reported_in_words_on_their_line(
    old: str, new: str, anchor: str, frag: str
) -> None:
    b = changed(FILM, old, new)

    assert (
        len(problems(b)) == 1
        and frag in problems(b)[0]
        and f"第 {line_of(b, anchor)} 行" in problems(b)[0]
    )


def test_an_element_left_open_is_reported_where_it_opens() -> None:
    assert (
        "没有正确闭合"
        in problems(
            changed(
                FILM,
                "纽约红砖街区参考 @{scene.image}。</text:Value>",
                "纽约红砖街区参考 @{scene.image}。",
            )
        )[0]
    )


def test_a_file_that_stops_early_asks_for_the_rest() -> None:
    assert "把文件写完整" in problems(FILM[: FILM.index("  <!-- view02")])[0]


def test_nothing_may_follow_the_root_element() -> None:
    assert "后面不能再写内容" in problems(FILM + "多写\n")[0]
    assert "后面不能再写内容" in check_run_content(RUN + "<use/>\n")[0]


def test_an_image_cited_before_its_node_is_reported_once_at_its_first_citation() -> None:
    # view02 先引用了后面才写的 view03，view03 自己的文字又引用了一次：只在第一处报
    # 「光线与 @{view01.image}」第一处在 view02Setting，换掉后下一处在 view03Setting
    early = changed(
        changed(FILM, "光线与 @{view01.image}", "光线与 @{view03.image}"),
        "光线与 @{view01.image}",
        "光线与 @{view03}",
    )

    assert problems(early) == [
        at(
            early,
            '<text:Value id="view02Setting">',
            f"{{view03.image}} 写在第 {_VIEW03_LINE} 行，要挪到这里之前",
        )
    ]


def test_an_image_cited_by_a_name_defined_nowhere_is_reported_as_missing() -> None:
    missing = changed(FILM, "人行道参考 @{scene.image}", "人行道参考 @{场景.image}")

    assert problems(missing) == [
        at(missing, '<text:Value id="view02Setting">', "没有叫 场景 的节点")
    ]


@pytest.mark.parametrize(
    ("cite", "message"),
    (
        pytest.param(
            "@{scene}",
            "{scene} 写法不对，gpt:Image 的输出是 {scene.image}",
            id="生成的图没写 .image",
        ),
        pytest.param(
            "@{shoeSolePhoto.image}",
            "{shoeSolePhoto.image} 写法不对，media:Image 的输出是 {shoeSolePhoto}",
            id="照片写了 .image",
        ),
        pytest.param(
            "@{capture}", "@{capture} 要「图」，{capture} 是「文字」", id="引用的不是图片"
        ),
    ),
)
def test_an_image_citation_is_checked_like_an_attribute_reference(cite: str, message: str) -> None:
    wrong = changed(FILM, "纽约红砖街区参考 @{scene.image}。", f"纽约红砖街区参考 {cite}。")

    assert problems(wrong) == [at(wrong, '<text:Value id="view01Setting">', message)]


def test_tags_whose_prefix_is_not_imported_are_reported_once_per_tag() -> None:
    no_gpt = changed(FILM, '  <import as="gpt" from="@iclip/gpt-image@2"/>\n', "")

    assert len(problems(no_gpt)) == 1 and all(
        "行等：" in p and "gpt:Image" in p and "没有 import" in p for p in problems(no_gpt)
    )


def test_an_unknown_tag_of_an_imported_prefix_lists_every_line() -> None:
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


@pytest.mark.parametrize("address", ("not a url", "ftp://x.invalid/a.png", "https://:443/a.png"))
def test_an_image_address_must_be_a_full_http_address(address: str) -> None:
    film = changed(FILM, _SOLE_SRC, f'src="{address}"')
    run = changed(RUN, _PERSON_B_SRC, f'src="{address}"')
    film_at = f"film.icml 第 {line_of(film, address)} 行："
    run_at = f"film.icrun 第 {line_of(run, address)} 行："

    for found, prefix in (
        (check_project_content(film), film_at),
        (check_run_content(run), run_at),
        (problems(film, RUN), film_at),
        (problems(FILM, run), run_at),
    ):
        assert len(found) == 1 and found[0].startswith(prefix) and "src" in found[0], found


def test_a_long_http_image_address_is_accepted() -> None:
    film = changed(FILM, _SOLE_SRC, f'src="https://cdn.test/{"a" * 2000}.jpg"')
    run = changed(RUN, _PERSON_B_SRC, f'src="https://cdn.test/{"b" * 2000}.png"')

    assert check_project_content(film) == [] and check_run_content(run) == []
    assert problems(film, run) == []


def test_saving_the_project_file_checks_that_file_alone() -> None:
    assert check_project_content(FILM) == []
    assert any(
        "duration 写的是 17" in p
        for p in check_project_content(changed(FILM, 'duration="18"', 'duration="17"'))
    )
    assert "把文件写完整" in check_project_content('<?icml using="@iclip/markup@1"?>\n<icml>')[0]
