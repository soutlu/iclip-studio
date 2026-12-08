from __future__ import annotations

import pytest

from iclip_video.film_view import FilmGroup, FilmLineEdit, FilmTextEdit
from iclip_video.iclip_studio.film.studio import (
    FilmEditRejected,
    TextEdited,
    edit_text,
    film_groups,
)
from tests.helpers.film import FILM, GENERATED, RUN, SHOE_FRONT, changed, changed_lines, checked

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


def _corner_photo_added() -> TextEdited:
    return edit_text(
        FILM, RUN, checked(), [setting("纽约红砖街区参考 @Image7，街角参考 @Image11。", NEW_PHOTO)]
    )


def _photo_into(project: str = BARE) -> str:
    return written(
        [FilmTextEdit("value:场景", text="红砖街区参考 @Image1。", images=(NEW_PHOTO,))],
        project,
        None,
    )


def _empty_video(tail: str) -> str:
    return changed(BARE, '16:9">\n  </seedance:ReferenceVideo>\n</icml>', tail)


def test_a_value_with_image_numbers_is_rewritten_in_place_and_nothing_else_moves() -> None:
    typed = "清晨的纽约红砖街区，参考 @Image7。"

    val_up = written([FilmTextEdit("value:video01Setting", text=typed)])

    assert changed_lines(FILM, val_up) == [
        '-  <text:Value id="video01Setting">纽约红砖街区参考 @Image7。</text:Value>',
        f'+  <text:Value id="video01Setting">{typed}</text:Value>',
    ]
    assert first(val_up).settings[4].text == typed


def test_shot_text_is_written_in_place_and_nothing_else_moves() -> None:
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


def test_multiline_text_keeps_its_indentation() -> None:
    ml = written([FilmTextEdit("value:videoCapture", text="摄影：手机拍摄。\n\n剪辑：硬切。")])

    assert changed_lines(FILM, ml)[3:] == ["+    摄影：手机拍摄。", "+", "+    剪辑：硬切。"]
    assert first(ml).settings[0].text == "摄影：手机拍摄。\n\n剪辑：硬切。"


def test_a_line_and_a_voice_are_rewritten_where_they_are_written() -> None:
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


def test_a_line_written_on_its_own_line_stays_there() -> None:
    own = FILM.replace(
        "<answer><模特A>软，还回弹。</answer>", "<answer><模特A>\n      软，还回弹。\n    </answer>"
    )

    assert changed_lines(
        own,
        written(
            [shot(2, first(own).shots[1].parts, FilmLineEdit("line:answer", "软，而且回弹。"))], own
        ),
    ) == ["-      软，还回弹。", "+      软，而且回弹。"]


def test_a_body_with_a_comment_in_it_cannot_be_edited_on_the_page() -> None:
    c_val = FILM.replace(
        "服装参考 @Image3。</text:Value>", "服装参考 @Image3。<!-- 待定 --></text:Value>", 1
    )

    assert (first(c_val).settings[2].label, first(c_val).settings[2].target) == ("人物", None)
    with pytest.raises(FilmEditRejected):
        written([FilmTextEdit("value:video01ModelB", text="x")], c_val)


def test_a_shot_whose_line_has_a_comment_is_not_offered() -> None:
    c_line = FILM.replace("这一双，走起来很轻。</hook>", "这一双。<!-- 待定 --></hook>")

    assert (
        first(c_line).shots[0].target is None and first(c_line).shots[0].lines[0].text == "这一双。"
    )


@pytest.mark.parametrize(
    "edits",
    (
        pytest.param([], id="empty-edits"),
        pytest.param([shot(1, ("只剩一段",), HOOK, REPLY)], id="parts-count-mismatch"),
        pytest.param([FilmTextEdit("shot:video01Shots:1", parts=("x", "y"))], id="missing-lines"),
        pytest.param([shot(1, (" ", "", ""), HOOK, REPLY)], id="empty-shot-text"),
        pytest.param(
            [shot(1, ("x", "", ""), FilmLineEdit("line:hook", "  "), REPLY)], id="empty-line"
        ),
        pytest.param([shot(1, ("x", "", ""), REPLY, HOOK)], id="lines-reordered"),
        pytest.param([shot(1, ("x", ""), HOOK)], id="line-dropped"),
        pytest.param(
            [shot(1, ("x", "", "", ""), HOOK, REPLY, FilmLineEdit("line:answer", "x"))],
            id="line-added",
        ),
        pytest.param(
            [shot(1, ("参考@Image8，x", "", ""), FilmLineEdit("line:hook", "a | b"), REPLY)],
            id="invalid-line-separator",
        ),
        pytest.param(
            [shot(1, ("参考@Image8，x", "", ""), FilmLineEdit("line:hook", "看 @Image1"), REPLY)],
            id="image-tag-in-line",
        ),
        pytest.param(
            [shot(1, ("中景，平视。", " ", ""), HOOK, REPLY)], id="view-reference-dropped"
        ),
        pytest.param(
            [shot(1, ("中景，参考@Image8，平视。", " ", ""), HOOK, REPLY)],
            id="view-reference-moved",
        ),
        pytest.param([FilmTextEdit("value:模特B声音", text="")], id="empty-value"),
        pytest.param([shot(9, ("x", ""), HOOK)], id="unknown-shot"),
        pytest.param([FilmTextEdit("line:hook", text="x")], id="line-target"),
        pytest.param([FilmTextEdit("value:video01Shots", text="x")], id="non-text-node"),
        pytest.param([FilmTextEdit("element:video01ModelA", text="x")], id="unknown-prefix"),
        pytest.param(
            [FilmTextEdit("value:模特B声音", text="a"), FilmTextEdit("value:模特B声音", text="b")],
            id="duplicate-target",
        ),
        pytest.param(
            [FilmTextEdit("value:video01Setting", text="街区参考 @Image11。")],
            id="out-of-range-image-number",
        ),
        pytest.param(
            [FilmTextEdit("value:video01Setting", text="街区参考 @image7。")],
            id="lowercase-image-tag",
        ),
        pytest.param(
            [FilmTextEdit("value:view01Framing", text="浅灰色" * 1400)],
            id="exceeds-max-prompt-chars",
        ),
        pytest.param(
            [setting("纽约红砖街区参考 @Image7，与 @Image8 一致。")], id="view-number-in-setting"
        ),
        pytest.param(
            [setting("纽约红砖街区参考 @Image7，与 @Image11 一致。", GENERATED["view01"])],
            id="view-image-inserted",
        ),
        pytest.param(
            [setting("纽约红砖街区参考 @Image7，@Image11。", GENERATED["view04"])],
            id="view-image-from-another-group",
        ),
        pytest.param(
            [
                FilmTextEdit(
                    "value:videoCapture",
                    text="摄影：手机拍摄，参考 @Image11。",
                    images=(NEW_PHOTO,),
                )
            ],
            id="shared-text-takes-images",
        ),
        pytest.param(
            [FilmTextEdit("value:模特A声音", text="模特A：年轻女声，参考 @Image1。")],
            id="shared-text-takes-image-number",
        ),
        pytest.param(
            [setting("纽约红砖街区参考 @Image7。", NEW_PHOTO)], id="unused-inserted-image"
        ),
        pytest.param(
            [setting("纽约红砖街区参考 @Image7，@Image12。", NEW_PHOTO)],
            id="unmatched-image-number",
        ),
        pytest.param(
            [
                FilmTextEdit(
                    "value:view01Setting", text="街区参考 @Image6，@Image7。", images=(NEW_PHOTO,)
                )
            ],
            id="non-video-text",
        ),
    ),
)
def test_an_edit_that_would_break_the_film_is_not_written(edits: list[FilmTextEdit]) -> None:
    with pytest.raises(FilmEditRejected) as raised:
        written(edits)
    assert str(raised.value)


def test_a_setting_is_shared_when_another_generation_node_uses_it() -> None:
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


def test_inserting_an_image_already_in_the_list_uses_its_number() -> None:
    reused = edit_text(
        FILM, RUN, checked(), [setting("纽约红砖街区参考 @Image7，鞋头参考 @Image11。", SHOE_FRONT)]
    )

    assert reused.inserted == () and "鞋头参考 @Image5。" in reused.source


def test_inserting_a_new_photo_puts_it_before_the_views_and_moves_their_numbers() -> None:
    added = _corner_photo_added()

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


def test_a_photo_already_in_the_materials_is_reused_for_another_group() -> None:
    added = _corner_photo_added()

    second = edit_text(
        added.source,
        RUN,
        checked(added.source),
        [setting("纽约红砖街区参考 @Image6，街角参考 @Image10。", NEW_PHOTO, video="video02")],
    )

    assert numbered(groups(second.source)[1])[5:7] == [("scene", 6), ("素材照片1", 7)]


def test_one_new_photo_inserted_into_two_groups_is_added_once() -> None:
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


def test_inserting_a_generated_image_references_its_node() -> None:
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


def test_a_photo_inserted_without_media_imported_brings_the_import() -> None:
    assert changed_lines(BARE, _photo_into())[:2] == [
        '+  <import as="media" from="@iclip/media@1"/>',
        f'+  <media:Image id="素材照片1" src="{NEW_PHOTO}"/>',
    ]


@pytest.mark.parametrize(
    "project",
    (
        pytest.param(BARE, id="open-and-close-on-two-lines"),
        pytest.param(_empty_video('16:9"/>\n</icml>'), id="self-closing"),
        pytest.param(_empty_video('16:9"/></icml>'), id="self-closing-before-root-close"),
        pytest.param(
            _empty_video('16:9"></seedance:ReferenceVideo>\n</icml>'),
            id="open-and-close-on-one-line",
        ),
    ),
)
def test_a_photo_inserted_into_an_empty_list_goes_inside_the_video(project: str) -> None:
    assert [(f.node, f.number, f.url) for f in groups(_photo_into(project), None)[0].frames] == [
        ("素材照片1", 1, NEW_PHOTO)
    ]


@pytest.mark.parametrize(
    "tail",
    (
        pytest.param('16:9"/>\n</icml>', id="self-closing"),
        pytest.param('16:9"></seedance:ReferenceVideo>\n</icml>', id="open-and-close-on-one-line"),
    ),
)
def test_an_empty_video_on_its_own_line_opens_up_like_the_two_line_form(tail: str) -> None:
    assert _photo_into(_empty_video(tail)) == _photo_into()


def test_a_photo_inserted_after_a_reference_on_the_video_line_stays_inside_the_video() -> None:
    street = "https://cdn.test/uploads/street.jpg"
    one_line = changed(
        changed(
            _empty_video(
                '16:9"><seedance:Reference image={街景}/></seedance:ReferenceVideo>\n</icml>'
            ),
            '  <import as="kit" source="@iclip/film-kits"/>\n',
            '  <import as="kit" source="@iclip/film-kits"/>\n'
            '  <import as="media" from="@iclip/media@1"/>\n'
            f'  <media:Image id="街景" src="{street}"/>\n',
        ),
        "红砖街区。</text:Value>",
        "红砖街区参考 @Image1。</text:Value>",
    )

    added = written(
        [
            FilmTextEdit(
                "value:场景", text="红砖街区参考 @Image1，街角参考 @Image2。", images=(NEW_PHOTO,)
            )
        ],
        one_line,
        None,
    )

    assert [(f.node, f.number, f.url) for f in groups(added, None)[0].frames] == [
        ("街景", 1, street),
        ("素材照片1", 2, NEW_PHOTO),
    ]


def test_removing_the_only_reference_to_an_image_takes_it_out_of_the_list() -> None:
    removed = written([FilmTextEdit("value:video01ModelB", text="模特B，短发。")])

    assert numbered(first(removed)) == [
        ("modelAPortraitPhoto", 1),
        ("modelAFullBodyPhoto", 2),
        ("shoeSidePhoto", 3),
        ("shoeFrontPhoto", 4),
        ("shoeSolePhoto", 5),
        ("scene", 6),
        ("view01", 7),
        ("view02", 8),
        ("view03", 9),
        ("personB", None),
    ]
    assert "personB" in checked(removed).project.nodes


def test_removing_one_of_two_references_keeps_the_list() -> None:
    extra_ref = FILM.replace(
        SETTING_LINE, SETTING_LINE.replace("@Image7。", "@Image7，人行道参考 @Image4。")
    )

    assert changed_lines(
        extra_ref, written([setting("纽约红砖街区参考 @Image7。")], extra_ref)
    ) == [
        '-  <text:Value id="video01Setting">纽约红砖街区参考 @Image7，人行道参考 @Image4。</text:Value>',
        f"+{SETTING_LINE.rstrip()}",
    ]


def test_inserting_and_removing_in_one_edit_renumbers_once() -> None:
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
        ("personB", None),
    ]
    assert cm.settings[4].text == "纽约红砖街区参考 @Image6，街角参考 @Image7。"
    assert [s.parts[0].partition("，")[0] for s in cm.shots] == [
        "参考@Image8",
        "参考@Image9",
        "参考@Image10",
    ]
