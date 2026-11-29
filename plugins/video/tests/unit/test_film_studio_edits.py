from __future__ import annotations

import pytest

from iclip_video.film_view import FilmGroup, FilmLineEdit, FilmTextEdit
from iclip_video.iclip_studio.film.studio import FilmEditRejected, edit_text, film_groups
from tests.helpers.film import FILM, GENERATED, RUN, SHOE_FRONT, changed_lines, checked

HOOK = FilmLineEdit("line:hook", "这一双，走起来很轻。")
REPLY = FilmLineEdit("line:reply", "鞋底是软的吗？")
NEW_PHOTO = "https://cdn.test/uploads/corner.jpg"
SETTING_LINE = '  <text:Value id="video01Setting">纽约红砖街区参考 @Image7。</text:Value>\n'

BARE = (
    '<?icml using="@iclip/markup@1"?>\n<icml>\n'
    '  <import as="text" from="@iclip/text@1"/>\n  <import as="film" from="@iclip/director@2"/>\n'
    '  <import as="seedance" from="@iclip/seedance@1"/>\n  <import as="kit" source="@iclip/film-kits"/>\n'
    '  <text:Value id="拍摄">手机拍摄。</text:Value>\n  <text:Value id="场景">红砖街区。</text:Value>\n'
    '  <film:Shots id="镜头"><film:Shot start="0.0" end="5.0">她走过街角。</film:Shot></film:Shots>\n'
    '  <text:Render id="提示词" template={kit.multi-shot-video-v1}>\n'
    '    <text:Set name="capture" text={拍摄}/>\n    <text:Set name="setting" text={场景}/>\n'
    '    <text:Set name="shots" text={镜头}/>\n  </text:Render>\n'
    '  <seedance:ReferenceVideo id="全片" model="sd2.5" prompt={提示词} duration="5" aspect-ratio="16:9">\n'
    "  </seedance:ReferenceVideo>\n</icml>\n"
)


def groups(project: str = FILM, run: str | None = RUN) -> tuple[FilmGroup, ...]:
    return film_groups(checked(project, run), project)


def first(project: str = FILM, run: str | None = RUN) -> FilmGroup:
    return groups(project, run)[0]


def written(edits: list[FilmTextEdit], project: str = FILM, run: str | None = RUN) -> str:
    return edit_text(project, run, checked(project, run), edits).source


def shot(number: int, parts: tuple[str, ...], *lines: FilmLineEdit) -> FilmTextEdit:
    return FilmTextEdit(f"shot:video01Shots:{number}", parts=parts, lines=lines)


def setting(text: str, *images: str, video: str = "video01") -> FilmTextEdit:
    return FilmTextEdit(f"value:{video}Setting", text=text, images=images)


def numbered(group: FilmGroup) -> list[tuple[str, int | None]]:
    return [(frame.node, frame.number) for frame in group.frames]


def test_in_place_text_shot_multiline_dialogue_and_rejection_guards() -> None:
    typed = "清晨的纽约红砖街区，参考 @Image7。"
    val_up = written([FilmTextEdit("value:video01Setting", text=typed)])
    assert changed_lines(FILM, val_up) == [
        '-  <text:Value id="video01Setting">纽约红砖街区参考 @Image7。</text:Value>',
        f'+  <text:Value id="video01Setting">{typed}</text:Value>',
    ]
    assert first(val_up).settings[4].text == typed

    parts = ("参考@Image8，开场。她把 {鞋} 举到 <镜头> 前 & 说：", " 她问：", " 音效：轻响")
    shot_up = written([shot(1, parts, HOOK, REPLY)])
    assert (
        "她把 ｛鞋｝ 举到 &lt;镜头&gt; 前 &amp; 说：{hook} 她问：{reply} 音效：轻响</film:Shot>"
        in changed_lines(FILM, shot_up)[1]
    )
    assert first(shot_up).shots[0].parts == (
        "参考@Image8，开场。她把 ｛鞋｝ 举到 <镜头> 前 & 说：",
        " 她问：",
        " 音效：轻响",
    )

    ml = written([FilmTextEdit("value:videoCapture", text="摄影：手机拍摄。\n\n剪辑：硬切。")])
    assert changed_lines(FILM, ml)[3:] == ["+    摄影：手机拍摄。", "+", "+    剪辑：硬切。"]
    assert first(ml).settings[0].text == "摄影：手机拍摄。\n\n剪辑：硬切。"

    dl = written(
        [
            shot(
                1, first().shots[0].parts, FilmLineEdit("line:hook", "这一双  &  <很轻>！"), REPLY
            ),
            FilmTextEdit("value:模特B声音", text="模特B：略低的女声。"),
        ]
    )
    assert changed_lines(FILM, dl) == [
        "-    <hook><模特A>这一双，走起来很轻。</hook>",
        "+    <hook><模特A>这一双 &amp; &lt;很轻&gt;！</hook>",
        '-  <text:Value id="模特B声音">模特B：略低的女声，带点好奇。</text:Value>',
        '+  <text:Value id="模特B声音">模特B：略低的女声。</text:Value>',
    ]
    assert first(dl).shots[0].lines[0].text == "这一双 & <很轻>！"

    own = FILM.replace(
        "<answer><模特A>软，还回弹。</answer>", "<answer><模特A>\n      软，还回弹。\n    </answer>"
    )
    assert changed_lines(
        own,
        written(
            [shot(2, first(own).shots[1].parts, FilmLineEdit("line:answer", "软，而且回弹。"))], own
        ),
    ) == ["-      软，还回弹。", "+      软，而且回弹。"]

    c_val = FILM.replace(
        "服装参考 @Image3。</text:Value>", "服装参考 @Image3。<!-- 待定 --></text:Value>", 1
    )
    assert (first(c_val).settings[2].label, first(c_val).settings[2].target) == ("人物", None)
    with pytest.raises(FilmEditRejected):
        written([FilmTextEdit("value:video01ModelB", text="x")], c_val)
    c_line = FILM.replace("这一双，走起来很轻。</hook>", "这一双。<!-- 待定 --></hook>")
    assert (
        first(c_line).shots[0].target is None and first(c_line).shots[0].lines[0].text == "这一双。"
    )

    bad_edits: tuple[list[FilmTextEdit], ...] = (
        [],
        [shot(1, ("只剩一段",), HOOK, REPLY)],
        [FilmTextEdit("shot:video01Shots:1", parts=("x", "y"))],
        [shot(1, (" ", "", ""), HOOK, REPLY)],
        [shot(1, ("x", "", ""), FilmLineEdit("line:hook", "  "), REPLY)],
        [shot(1, ("x", "", ""), REPLY, HOOK)],
        [shot(1, ("x", ""), HOOK)],
        [shot(1, ("x", "", "", ""), HOOK, REPLY, FilmLineEdit("line:answer", "x"))],
        [shot(1, ("参考@Image8，x", "", ""), FilmLineEdit("line:hook", "a | b"), REPLY)],
        [shot(1, ("参考@Image8，x", "", ""), FilmLineEdit("line:hook", "看 @Image1"), REPLY)],
        [shot(1, ("中景，平视。", " ", ""), HOOK, REPLY)],
        [shot(1, ("中景，参考@Image8，平视。", " ", ""), HOOK, REPLY)],
        [FilmTextEdit("value:模特B声音", text="")],
        [shot(9, ("x", ""), HOOK)],
        [FilmTextEdit("line:hook", text="x")],
        [FilmTextEdit("value:video01Shots", text="x")],
        [FilmTextEdit("element:video01ModelA", text="x")],
        [FilmTextEdit("value:模特B声音", text="a"), FilmTextEdit("value:模特B声音", text="b")],
        [FilmTextEdit("value:video01Setting", text="街区参考 @Image11。")],
        [FilmTextEdit("value:video01Setting", text="街区参考 @image7。")],
        [FilmTextEdit("value:view01Framing", text="浅灰色" * 1400)],
        [setting("纽约红砖街区参考 @Image7，与 @Image8 一致。")],
        [setting("纽约红砖街区参考 @Image7，与 @Image11 一致。", GENERATED["view01"])],
        [setting("纽约红砖街区参考 @Image7，@Image11。", GENERATED["view04"])],
        [
            FilmTextEdit(
                "value:videoCapture", text="摄影：手机拍摄，参考 @Image11。", images=(NEW_PHOTO,)
            )
        ],
        [FilmTextEdit("value:模特A声音", text="模特A：年轻女声，参考 @Image1。")],
        [setting("纽约红砖街区参考 @Image7。", NEW_PHOTO)],
        [setting("纽约红砖街区参考 @Image7，@Image12。", NEW_PHOTO)],
        [
            FilmTextEdit(
                "value:view01Setting", text="街区参考 @Image6，@Image7。", images=(NEW_PHOTO,)
            )
        ],
    )
    for edits in bad_edits:
        with pytest.raises(FilmEditRejected) as raised:
            written(edits)
        assert str(raised.value)


def test_shared_settings_image_insertion_reuse_removal_and_renumbering() -> None:
    shared_body = FILM.replace(
        '    <text:Append name="person" text={video01ModelB}/>\n',
        '    <text:Append name="person" text={video01ModelB}/>\n    <text:Append name="person" text={模特B身材}/>\n',
    )
    made, later = groups(shared_body)
    assert [(i.target, i.shared) for i in made.settings] == [
        ("value:videoCapture", True),
        ("value:video01ModelA", False),
        ("value:video01ModelB", False),
        ("value:模特B身材", True),
        ("value:video01Shoe", False),
        ("value:video01Setting", False),
        ("value:模特A声音", True),
        ("value:模特B声音", False),
    ]
    assert [i.shared for i in later.settings] == [True, False, False, False, True]
    with pytest.raises(FilmEditRejected):
        written(
            [
                FilmTextEdit(
                    "value:模特B身材", text="身材匀称，参考 @Image11。", images=(NEW_PHOTO,)
                )
            ],
            shared_body,
        )

    reused = edit_text(
        FILM, RUN, checked(), [setting("纽约红砖街区参考 @Image7，鞋头参考 @Image11。", SHOE_FRONT)]
    )
    assert reused.inserted == () and "鞋头参考 @Image5。" in reused.source

    added = edit_text(
        FILM, RUN, checked(), [setting("纽约红砖街区参考 @Image7，街角参考 @Image11。", NEW_PHOTO)]
    )
    assert added.inserted == (NEW_PHOTO,)
    m_add, l_add = groups(added.source)
    assert numbered(m_add)[6:] == [
        ("scene", 7),
        ("素材照片1", 8),
        ("view01", 9),
        ("view02", 10),
        ("view03", 11),
    ]
    assert m_add.frames[7].url == NEW_PHOTO and numbered(l_add) == numbered(groups()[1])

    second = edit_text(
        added.source,
        RUN,
        checked(added.source),
        [setting("纽约红砖街区参考 @Image6，街角参考 @Image10。", NEW_PHOTO, video="video02")],
    )
    assert numbered(groups(second.source)[1])[5:7] == [("scene", 6), ("素材照片1", 7)]

    both = edit_text(
        FILM,
        RUN,
        checked(),
        [
            setting("纽约红砖街区参考 @Image7，街角参考 @Image11。", NEW_PHOTO),
            setting("纽约红砖街区参考 @Image6，街角参考 @Image10。", NEW_PHOTO, video="video02"),
        ],
    )
    assert both.source.count(f'src="{NEW_PHOTO}"') == 1 and both.inserted == (NEW_PHOTO,)

    gen_ref = edit_text(
        FILM,
        RUN,
        checked(),
        [
            setting(
                "纽约红砖街区参考 @Image6，路人参考 @Image10。",
                GENERATED["personB"],
                video="video02",
            )
        ],
    )
    assert "素材照片" not in gen_ref.source and numbered(groups(gen_ref.source)[1])[5:8] == [
        ("scene", 6),
        ("personB", 7),
        ("view04", 8),
    ]
    v2 = "https://preview.invalid/generated/personB-v2.png"
    rechosen = RUN.replace(
        '<use output="personB.image" image={personB-v1}/>',
        f'<media:Image id="personB-v2" src="{v2}"/>\n  <use output="personB.image" image={{personB-v2}}/>',
    )
    assert groups(gen_ref.source, rechosen)[1].frames[6].url == v2

    bare_up = written(
        [FilmTextEdit("value:场景", text="红砖街区参考 @Image1。", images=(NEW_PHOTO,))], BARE, None
    )
    assert changed_lines(BARE, bare_up)[:2] == [
        '+  <import as="media" from="@iclip/media@1"/>',
        f'+  <media:Image id="素材照片1" src="{NEW_PHOTO}"/>',
    ]
    assert [(f.node, f.number, f.url) for f in groups(bare_up, None)[0].frames] == [
        ("素材照片1", 1, NEW_PHOTO)
    ]

    removed = written([FilmTextEdit("value:video01ModelB", text="模特B，短发。")])
    assert [n for n, _ in numbered(first(removed))] == [
        "modelAPortraitPhoto",
        "modelAFullBodyPhoto",
        "shoeSidePhoto",
        "shoeFrontPhoto",
        "shoeSolePhoto",
        "scene",
        "view01",
        "view02",
        "view03",
    ]
    assert "personB" in checked(removed).project.nodes

    extra_ref = FILM.replace(
        SETTING_LINE, SETTING_LINE.replace("@Image7。", "@Image7，人行道参考 @Image4。")
    )
    assert changed_lines(
        extra_ref, written([setting("纽约红砖街区参考 @Image7。")], extra_ref)
    ) == [
        '-  <text:Value id="video01Setting">纽约红砖街区参考 @Image7，人行道参考 @Image4。</text:Value>',
        f"+{SETTING_LINE.rstrip()}",
    ]

    combo = written(
        [
            FilmTextEdit("value:video01ModelB", text="模特B，短发。"),
            setting("纽约红砖街区参考 @Image7，街角参考 @Image11。", NEW_PHOTO),
        ]
    )
    cm = first(combo)
    assert numbered(cm)[5:] == [
        ("scene", 6),
        ("素材照片1", 7),
        ("view01", 8),
        ("view02", 9),
        ("view03", 10),
    ]
    assert cm.settings[4].text == "纽约红砖街区参考 @Image6，街角参考 @Image7。"
    assert [s.parts[0].partition("，")[0] for s in cm.shots] == [
        "参考@Image8",
        "参考@Image9",
        "参考@Image10",
    ]
