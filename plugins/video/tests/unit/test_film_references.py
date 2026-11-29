from __future__ import annotations

import pytest

from iclip_video.shot_rules import MAX_PROMPT_CHARS
from tests.helpers.film import FILM, RUN, at, changed, fault, line_of, problems

_SCRIPT_BLOCK = FILM[
    FILM.index('  <script id="lines">') : FILM.index("  </script>\n") + len("  </script>\n")
]
_VIEW01_BLOCK = FILM[
    FILM.index('  <gpt:Image id="view01"') : FILM.index("  </gpt:Image>\n")
    + len("  </gpt:Image>\n")
]
_MARK_ADVICE = "写错了；要写成 @Image 后面直接跟从 1 起的数字，如 @Image1"

NUMBER_FAULTS = [
    *(
        fault(
            "纽约红砖街区参考 @Image6。</text:Value>",
            f"纽约红砖街区参考 {wrong}。</text:Value>",
            f"图号 {wrong} {_MARK_ADVICE}",
            anchor='<text:Value id="view01Setting">',
            id=f"图号写成 {wrong}",
        )
        for wrong in ("@Image", "@Image0", "@Image06", "@Image 6", "@image6", "@IMAGE6")
    ),
    fault(
        ">参考@Image8，中景",
        ">参考@image8，中景",
        f"图号 @image8 {_MARK_ADVICE}",
        anchor='<film:Shot start="0.0" end="6.0"',
        id="镜头正文里的图号写成小写",
    ),
    fault(
        "纽约红砖街区参考 @Image6。</text:Value>",
        "纽约红砖街区。</text:Value>",
        "view01 挂了 6 张参考图，提示词里的图号要正好是 @Image1–@Image6；没有写 @Image6",
        anchor='<gpt:Image id="view01"',
        id="少写了一个图号",
    ),
    fault(
        "纽约红砖街区参考 @Image6。</text:Value>",
        "纽约红砖街区参考 @Image7。</text:Value>",
        "view01 挂了 6 张参考图，提示词里的图号要正好是 @Image1–@Image6；没有写 @Image6；"
        "@Image7 没有对应的参考图",
        anchor='<gpt:Image id="view01"',
        id="图号超出了列表",
    ),
    fault(
        "神情轻松。</text:Value>",
        "神情轻松，参考 @Image1。</text:Value>",
        "personB 没有挂参考图，提示词里不能写图号，写了 @Image1",
        anchor='<gpt:Image id="personB"',
        id="没挂参考图却写了图号",
    ),
    fault(
        ">参考@Image10，硬切",
        ">参考@Image11，硬切",
        "video01 挂了 10 张参考图，提示词里的图号要正好是 @Image1–@Image10；没有写 @Image10；"
        "@Image11 没有对应的参考图",
        anchor='<seedance:ReferenceVideo id="video01"',
        id="视频的镜头正文也算",
    ),
    fault(
        '<text:Set name="person" text={video02ModelA}/>',
        '<text:Set name="person" text={video01ModelA}/>',
        "video01ModelA 里写了图号，要正好用在一个生成节点里，现在用在了 2 个：video01、video02",
        anchor='<text:Value id="video01ModelA">',
        id="带图号的文字给两个节点用",
    ),
    fault(
        '<text:Set name="person" text={video02ModelA}/>',
        '<text:Set name="person" text={video01ModelA}/>',
        "video02ModelA 里写了图号，要正好用在一个生成节点里，现在用在了 0 个",
        anchor='<text:Value id="video02ModelA">',
        id="带图号的文字没用上",
    ),
    fault(
        "  <!-- view02：",
        _VIEW01_BLOCK.replace('id="view01"', 'id="view01Copy"') + "\n  <!-- view02：",
        "view01Subject 里写了图号，要正好用在一个生成节点里，现在用在了 2 个：view01、view01Copy",
        anchor='<text:Value id="view01Subject">',
        id="一个 Render 给两个节点用",
    ),
    fault(
        'end="12.0" view={view02.image}>',
        'end="12.0" view={view01.image}>',
        "{view01.image} 已经是 video01Shots 第 1 镜的机位图；一张机位图只给一个镜头用",
        anchor='<film:Shot start="6.0" end="12.0"',
        id="一张机位图给两个镜头用",
    ),
    fault(
        ">参考@Image8，中景，平视，",
        ">中景，平视，参考@Image8，",
        "{view01.image} 在视频 video01 的参考图里排第 8，这一镜正文要以「参考@Image8，」开头",
        anchor='<film:Shot start="0.0" end="6.0"',
        id="机位图的引用没写在开头",
    ),
    fault(
        "纽约红砖街区参考 @Image7。</text:Value>",
        "纽约红砖街区参考 @Image7，光线与 @Image8 一致。</text:Value>",
        "@Image8 是第 1 镜的机位图，只在那一镜开头写一次，现在写了 2 次",
        anchor='<seedance:ReferenceVideo id="video01"',
        id="机位图的图号写在别处",
    ),
]

SHOT_FAULTS = [
    fault(
        '<film:Shot start="0.0" end="6.0"',
        '<film:Shot start="1.0" end="6.0"',
        "每组镜头的第一个从 0.0 开始，写的是 1.0",
        id="第一镜不从零开始",
    ),
    fault(
        'start="6.0" end="12.0"',
        'start="6.1" end="12.0"',
        "镜头从 6.1 开始，没接上上一个的结束 6.0",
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
        '  <text:Render id="备用提示词" template={kit.multi-shot-video-v1}>\n'
        '    <text:Set name="capture" text={videoCapture}/>\n'
        '    <text:Set name="shots" text={video01Shots}/>\n'
        "  </text:Render>\n"
        '  <seedance:ReferenceVideo id="备用" model="sd2.5" prompt={备用提示词} duration="18"'
        ' aspect-ratio="16:9"/>\n'
        '  <seedance:ReferenceVideo id="video01"',
        "film:Shots video01Shots 要正好用在一个视频里，现在用在了 2 个",
        anchor='<film:Shots id="video01Shots">',
        id="一组镜头用在两个视频里",
    ),
    fault(
        '  <text:Render id="video01Prompt"',
        '  <film:Shots id="备用镜头">\n'
        '    <film:Shot start="0.0" end="4.0">空镜。</film:Shot>\n'
        "  </film:Shots>\n"
        '  <text:Render id="video01Prompt"',
        "film:Shots 备用镜头 要正好用在一个视频里，现在用在了 0 个",
        anchor='<film:Shots id="备用镜头">',
        id="一组镜头没用在视频里",
    ),
    fault(
        "看鞋说：{hook}",
        "看鞋说：{这一双，走起来很轻。}",
        "花括号里要写剧本里的段名，「这一双，走起来很轻。」不是",
        anchor='<film:Shot start="0.0"',
        id="花括号里写了台词原文",
    ),
    fault(
        "她笑着说：{close}",
        "她笑着说：好。",
        "台词 close 没有被任何镜头引用",
        anchor="<close>",
        id="台词没被引用",
    ),
    fault(
        "她说：{answer}",
        "她说：{hook} {answer}",
        "台词 hook 在前面的镜头里已经引用过",
        anchor='<film:Shot start="6.0"',
        id="台词引用两次",
    ),
    fault(
        _SCRIPT_BLOCK,
        "",
        "剧本 lines 要写在引用它台词的 film:Shots 之前",
        anchor='<film:Shots id="video01Shots">',
        also=(("  </film:Shots>\n", "  </film:Shots>\n" + _SCRIPT_BLOCK),),
        id="剧本写在镜头之后",
    ),
]

VIDEO_FAULTS = [
    fault(
        'duration="18"',
        'duration="17"',
        "duration 写的是 17，这组镜头是 18 秒",
        anchor='<seedance:ReferenceVideo id="video01"',
        id="时长对不上",
    ),
    fault(
        '<gpt:Image id="view01" prompt={view01Prompt} aspect-ratio="16:9"',
        '<gpt:Image id="view01" prompt={view01Prompt} aspect-ratio="9:16"',
        "机位图 view01 的画幅是 9:16，视频是 16:9",
        anchor='<film:Shot start="0.0"',
        id="机位图画幅和视频不同",
    ),
]


@pytest.mark.parametrize(
    ("edit", "also", "anchor", "message"),
    NUMBER_FAULTS + SHOT_FAULTS + VIDEO_FAULTS,
)
def test_one_reference_or_shot_fault_is_reported_on_its_line(
    edit: tuple[str, str], also: tuple[tuple[str, str], ...], anchor: str, message: str
) -> None:
    broken = changed(FILM, *edit)
    for old, new in also:
        broken = changed(broken, old, new)

    found = problems(broken, None)

    assert at(broken, anchor, message) in found, found


def test_a_listed_view_must_belong_to_a_shot_of_that_video() -> None:
    moved = changed(
        FILM,
        "    <seedance:Reference image={view06.image}/>\n  </seedance:ReferenceVideo>\n</icml>",
        "    <seedance:Reference image={view03.image}/>\n  </seedance:ReferenceVideo>\n</icml>",
    )
    line = moved.count("\n", 0, moved.rindex("<seedance:Reference image={view03.image}/>")) + 1

    assert problems(moved, None) == [
        f"film.icml 第 {line} 行：{{view03.image}} 是 video01Shots 第 3 镜的机位图，"
        "那一镜不在视频 video02 里"
    ]


def test_a_model_takes_only_the_durations_it_offers() -> None:
    long = changed(
        changed(FILM, '<film:Shot start="10.0" end="15.0"', '<film:Shot start="10.0" end="31.0"'),
        'duration="15"',
        'duration="31"',
    )

    assert at(
        long,
        '<seedance:ReferenceVideo id="video02"',
        "video02 有 31 秒，超出 sd2.5 的 4–30 秒，按段落重新分组",
    ) in problems(long)


def test_the_duration_range_is_checked_against_the_shots_not_the_written_duration() -> None:
    long = changed(FILM, '<film:Shot start="10.0" end="15.0"', '<film:Shot start="10.0" end="31.0"')
    video = '<seedance:ReferenceVideo id="video02"'

    assert problems(long) == [
        at(long, video, "duration 写的是 15，这组镜头是 31 秒"),
        at(long, video, "video02 有 31 秒，超出 sd2.5 的 4–30 秒，按段落重新分组"),
    ]


def test_every_video_in_a_file_has_the_same_aspect_ratio() -> None:
    tall = changed(FILM, 'duration="15" aspect-ratio="16:9"', 'duration="15" aspect-ratio="9:16"')
    for view in ("view04", "view05", "view06"):
        tall = changed(
            tall,
            f'<gpt:Image id="{view}" prompt={{{view}Prompt}} aspect-ratio="16:9"',
            f'<gpt:Image id="{view}" prompt={{{view}Prompt}} aspect-ratio="9:16"',
        )

    assert problems(tall) == [
        at(
            tall,
            '<seedance:ReferenceVideo id="video02"',
            "画幅是 9:16，前面的视频 video01 是 16:9；一个文件里所有视频的画幅要相同",
        )
    ]


def more_photos(source: str, count: int, tag: str) -> tuple[str, str]:
    photos = "".join(
        f'  <media:Image id="多图{n}" src="https://cdn.test/more-{n}.png"/>\n' for n in range(count)
    )
    return (
        changed(source, "\n  <!-- 二、全片设定 -->", f"\n{photos}\n  <!-- 二、全片设定 -->"),
        "".join(f"    <{tag} image={{多图{n}}}/>\n" for n in range(count)),
    )


def test_an_image_takes_at_most_ten_references_whether_or_not_they_have_images() -> None:
    crowded, listed = more_photos(FILM, 5, "gpt:Reference")
    crowded = changed(
        crowded,
        "    <gpt:Reference image={scene.image}/>\n  </gpt:Image>\n\n  <!-- view02",
        "    <gpt:Reference image={scene.image}/>\n" + listed + "  </gpt:Image>\n\n  <!-- view02",
    )
    crowded = changed(
        crowded,
        "纽约红砖街区参考 @Image6。",
        "纽约红砖街区参考 @Image6；另参考 @Image7、@Image8、@Image9、@Image10、@Image11。",
    )

    assert problems(crowded, None) == [
        at(
            crowded,
            '<gpt:Image id="view01"',
            "view01 的参考图有 11 张，超过 10 张，减到 10 张以内，并修正其它受影响的图片编号",
        )
    ]


def test_a_video_takes_at_most_thirty_references() -> None:
    crowded, listed = more_photos(FILM, 21, "seedance:Reference")
    crowded = changed(
        crowded,
        "    <seedance:Reference image={view03.image}/>\n",
        "    <seedance:Reference image={view03.image}/>\n" + listed,
    )
    marks = "、".join(f"@Image{n}" for n in range(11, 32))
    crowded = changed(
        crowded, "纽约红砖街区参考 @Image7。", f"纽约红砖街区参考 @Image7；另参考 {marks}。"
    )

    assert problems(crowded, None) == [
        at(
            crowded,
            '<seedance:ReferenceVideo id="video01"',
            "video01 的参考图有 31 张，超过 30 张，减到 30 张以内，并修正其它受影响的图片编号",
        )
    ]


def same_address(later: int, later_ref: str, earlier: int, earlier_ref: str) -> str:
    return (
        f"第 {later} 张参考图 {{{later_ref}}} 和第 {earlier} 张 {{{earlier_ref}}} 重复了，"
        f"去掉第 {later} 张，并修正其它受影响的图片编号"
    )


def test_two_given_photos_with_one_address_are_reported_on_the_later_reference() -> None:
    doubled, listed = more_photos(FILM, 2, "seedance:Reference")
    doubled = changed(doubled, "https://cdn.test/more-1.png", "https://cdn.test/more-0.png")
    doubled = changed(
        doubled,
        "    <seedance:Reference image={view03.image}/>\n",
        "    <seedance:Reference image={view03.image}/>\n" + listed,
    )
    doubled = changed(
        doubled,
        "纽约红砖街区参考 @Image7。",
        "纽约红砖街区参考 @Image7；另参考 @Image11、@Image12。",
    )

    assert problems(doubled, None) == [
        at(doubled, "<seedance:Reference image={多图1}/>", same_address(12, "多图1", 11, "多图0"))
    ]


def test_references_that_share_an_address_only_through_the_run_file_are_reported_with_it() -> None:
    run = changed(
        RUN,
        '<use output="view02.image" image={view02-v1}/>',
        '<use output="view02.image" image={view01-v1}/>',
    )

    assert problems(FILM, run) == [
        at(
            FILM,
            "<seedance:Reference image={view02.image}/>",
            same_address(9, "view02.image", 8, "view01.image"),
        )
    ]
    assert problems(FILM, None) == []


def test_a_picture_prompt_longer_than_the_model_takes_is_reported() -> None:
    long = changed(FILM, "双臂自然下垂。<", "双臂自然下垂" + "。浅灰色" * 1000 + "<")

    (only,) = problems(long, None)
    assert only.startswith(at(long, '<gpt:Image id="view01"', "view01 的提示词有 "))
    assert only.endswith(f"字，超过 {MAX_PROMPT_CHARS} 字，请精简它的描述")


def test_a_video_prompt_is_counted_with_its_shots_and_reported_per_request() -> None:
    long = changed(FILM, "不做风格化调色。\n", "不做风格化调色" + "。低对比" * 1000 + "\n")

    found = problems(long, None)

    assert [problem.split("：", 1)[0] for problem in found] == [
        f"film.icml 第 {line_of(long, '<seedance:ReferenceVideo id="video01"')} 行",
        f"film.icml 第 {line_of(long, '<seedance:ReferenceVideo id="video02"')} 行",
    ]
    assert all(
        "的提示词有 " in problem and f"超过 {MAX_PROMPT_CHARS} 字，请精简它的设定" in problem
        for problem in found
    )
