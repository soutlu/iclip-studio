from __future__ import annotations

import pytest

from iclip_video.film_view import FilmGroup, FilmLineEdit, FilmTextEdit
from iclip_video.iclip_studio.film.studio import FilmEditRejected, edit_text, film_groups
from tests.helpers.film import (
    FILM,
    GENERATED,
    RUN,
    SHOE_FRONT,
    changed_lines,
    checked,
)

HOOK = FilmLineEdit("line:hook", "这一双，走起来很轻。")
REPLY = FilmLineEdit("line:reply", "鞋底是软的吗？")
NEW_PHOTO = "https://cdn.test/uploads/corner.jpg"
SETTING_LINE = '  <text:Value id="video01Setting">纽约红砖街区参考 @Image7。</text:Value>\n'
FIRST_VIEW = "    <seedance:Reference image={view01.image}/>\n"


def groups(project: str = FILM, run: str | None = RUN) -> tuple[FilmGroup, ...]:
    return film_groups(checked(project, run), project)


def first(project: str = FILM, run: str | None = RUN) -> FilmGroup:
    return groups(project, run)[0]


def written(edits: list[FilmTextEdit], project: str = FILM, run: str | None = RUN) -> str:
    return edit_text(project, run, checked(project, run), edits).source


def shot(number: int, parts: tuple[str, ...], *lines: FilmLineEdit) -> FilmTextEdit:
    return FilmTextEdit(f"shot:video01Shots:{number}", parts=parts, lines=lines)


def parts_of(number: int, project: str = FILM) -> tuple[str, ...]:
    return first(project).shots[number - 1].parts


def setting(text: str, *images: str, video: str = "video01") -> FilmTextEdit:
    return FilmTextEdit(f"value:{video}Setting", text=text, images=images)


def numbered(group: FilmGroup) -> list[tuple[str, int | None]]:
    return [(frame.node, frame.number) for frame in group.frames]


def test_a_body_with_a_comment_in_it_cannot_be_edited_on_the_page() -> None:
    project = FILM.replace(
        "服装参考 @Image3。</text:Value>", "服装参考 @Image3。<!-- 待定 --></text:Value>", 1
    )

    person = first(project).settings[2]

    assert (person.label, person.target) == ("人物", None)
    with pytest.raises(FilmEditRejected):
        written([FilmTextEdit("value:video01ModelB", text="x")], project)


def test_a_value_with_image_numbers_is_rewritten_in_place_and_nothing_else_moves() -> None:
    typed = "清晨的纽约红砖街区，参考 @Image7。"

    updated = written([FilmTextEdit("value:video01Setting", text=typed)])

    assert changed_lines(FILM, updated) == [
        '-  <text:Value id="video01Setting">纽约红砖街区参考 @Image7。</text:Value>',
        f'+  <text:Value id="video01Setting">{typed}</text:Value>',
    ]
    assert first(updated).settings[4].text == typed


def test_shot_text_is_written_in_place_and_nothing_else_moves() -> None:
    parts = ("参考@Image8，开场。她把 {鞋} 举到 <镜头> 前 & 说：", " 她问：", " 音效：轻响")

    updated = written([shot(1, parts, HOOK, REPLY)])

    (removed, added) = changed_lines(FILM, updated)
    assert removed.startswith(
        '-    <film:Shot start="0.0" end="6.0" view={view01.image}>参考@Image8，中景'
    )
    assert added == (
        '+    <film:Shot start="0.0" end="6.0" view={view01.image}>'
        "参考@Image8，开场。她把 ｛鞋｝ 举到 &lt;镜头&gt; 前 &amp; 说：{hook} 她问：{reply} 音效：轻响"
        "</film:Shot>"
    )
    assert first(updated).shots[0].parts == (
        "参考@Image8，开场。她把 ｛鞋｝ 举到 <镜头> 前 & 说：",
        " 她问：",
        " 音效：轻响",
    )


def test_multiline_text_keeps_its_indentation() -> None:
    updated = written([FilmTextEdit("value:videoCapture", text="摄影：手机拍摄。\n\n剪辑：硬切。")])

    assert changed_lines(FILM, updated)[3:] == [
        "+    摄影：手机拍摄。",
        "+",
        "+    剪辑：硬切。",
    ]
    assert first(updated).settings[0].text == "摄影：手机拍摄。\n\n剪辑：硬切。"


def test_a_line_and_a_voice_are_rewritten_where_they_are_written() -> None:
    hook = FilmLineEdit("line:hook", "这一双  &  <很轻>！")

    updated = written(
        [
            shot(1, parts_of(1), hook, REPLY),
            FilmTextEdit("value:模特B声音", text="模特B：略低的女声。"),
        ]
    )

    assert changed_lines(FILM, updated) == [
        "-    <hook><模特A>这一双，走起来很轻。</hook>",
        "+    <hook><模特A>这一双 &amp; &lt;很轻&gt;！</hook>",
        '-  <text:Value id="模特B声音">模特B：略低的女声，带点好奇。</text:Value>',
        '+  <text:Value id="模特B声音">模特B：略低的女声。</text:Value>',
    ]
    assert first(updated).shots[0].lines[0].text == "这一双 & <很轻>！"


def test_a_line_written_on_its_own_line_stays_there() -> None:
    project = FILM.replace(
        "<answer><模特A>软，还回弹。</answer>",
        "<answer><模特A>\n      软，还回弹。\n    </answer>",
    )
    answer = FilmLineEdit("line:answer", "软，而且回弹。")

    updated = written([shot(2, parts_of(2, project), answer)], project)

    assert changed_lines(project, updated) == ["-      软，还回弹。", "+      软，而且回弹。"]


def test_lines_can_only_be_reworded() -> None:
    for lines in ((REPLY, HOOK), (HOOK,), (HOOK, REPLY, FilmLineEdit("line:answer", "x"))):
        parts = ("a",) * (len(lines) + 1)
        with pytest.raises(FilmEditRejected):
            written([shot(1, parts, *lines)])


def test_a_shot_whose_line_has_a_comment_is_not_offered() -> None:
    project = FILM.replace("这一双，走起来很轻。</hook>", "这一双。<!-- 待定 --></hook>")

    made = first(project)

    assert made.shots[0].target is None
    assert made.shots[0].lines[0].text == "这一双。"


@pytest.mark.parametrize(
    "edits",
    [
        pytest.param([shot(1, ("只剩一段",), HOOK, REPLY)], id="parts-count-mismatch"),
        pytest.param([FilmTextEdit("shot:video01Shots:1", parts=("x", "y"))], id="missing-lines"),
        pytest.param([shot(1, (" ", "", ""), HOOK, REPLY)], id="empty-shot-text"),
        pytest.param(
            [shot(1, ("x", "", ""), FilmLineEdit("line:hook", "  "), REPLY)], id="empty-line"
        ),
        pytest.param(
            [shot(1, ("x", "", ""), FilmLineEdit("line:answer", "a"), REPLY)], id="wrong-line-id"
        ),
        pytest.param([shot(1, ("x",))], id="dropped-lines"),
        pytest.param([FilmTextEdit("value:模特B声音", text="")], id="empty-value"),
        pytest.param([shot(9, ("x", ""), HOOK)], id="unknown-shot"),
        pytest.param([FilmTextEdit("line:hook", text="x")], id="line-target"),
        pytest.param([FilmTextEdit("value:video01Shots", text="x")], id="non-text-node"),
        pytest.param([FilmTextEdit("element:video01ModelA", text="x")], id="unknown-prefix"),
        pytest.param(
            [FilmTextEdit("value:模特B声音", text="a"), FilmTextEdit("value:模特B声音", text="b")],
            id="duplicate-target",
        ),
        pytest.param([], id="empty-edits"),
        pytest.param(
            [shot(1, ("参考@Image8，x", "", ""), FilmLineEdit("line:hook", "a | b"), REPLY)],
            id="invalid-line-separator",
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
            [shot(1, ("参考@Image8，x", "", ""), FilmLineEdit("line:hook", "看 @Image1"), REPLY)],
            id="image-tag-in-line",
        ),
        pytest.param(
            [FilmTextEdit("value:view01Framing", text="浅灰色" * 1400)],
            id="exceeds-max-prompt-chars",
        ),
    ],
)
def test_an_edit_that_would_break_the_film_is_not_written(edits: list[FilmTextEdit]) -> None:
    with pytest.raises(FilmEditRejected) as raised:
        written(edits)
    assert str(raised.value)


def test_inserting_an_image_already_in_the_list_uses_its_number() -> None:
    edited = edit_text(
        FILM, RUN, checked(), [setting("纽约红砖街区参考 @Image7，鞋头参考 @Image11。", SHOE_FRONT)]
    )

    assert changed_lines(FILM, edited.source) == [
        f"-{SETTING_LINE.rstrip()}",
        '+  <text:Value id="video01Setting">纽约红砖街区参考 @Image7，鞋头参考 @Image5。</text:Value>',
    ]
    assert edited.inserted == ()


def test_inserting_a_new_photo_puts_it_before_the_views_and_moves_their_numbers() -> None:
    edited = edit_text(
        FILM, RUN, checked(), [setting("纽约红砖街区参考 @Image7，街角参考 @Image11。", NEW_PHOTO)]
    )

    expected = (
        FILM.replace(
            '  <media:Image id="shoeSolePhoto" src="https://preview.invalid/uploads/shoeSolePhoto.jpg"/>\n',
            '  <media:Image id="shoeSolePhoto" src="https://preview.invalid/uploads/shoeSolePhoto.jpg"/>\n'
            f'  <media:Image id="素材照片1" src="{NEW_PHOTO}"/>\n',
        )
        .replace(
            SETTING_LINE,
            '  <text:Value id="video01Setting">纽约红砖街区参考 @Image7，街角参考 @Image8。</text:Value>\n',
        )
        .replace(">参考@Image10，硬切，近景", ">参考@Image11，硬切，近景")
        .replace(">参考@Image9，硬切，侧面", ">参考@Image10，硬切，侧面")
        .replace(">参考@Image8，中景", ">参考@Image9，中景")
        .replace(FIRST_VIEW, "    <seedance:Reference image={素材照片1}/>\n" + FIRST_VIEW)
    )
    assert edited.source == expected
    assert edited.inserted == (NEW_PHOTO,)
    made, later = groups(edited.source)
    assert numbered(made)[6:] == [
        ("scene", 7),
        ("素材照片1", 8),
        ("view01", 9),
        ("view02", 10),
        ("view03", 11),
    ]
    assert made.frames[7].url == NEW_PHOTO
    assert numbered(later) == numbered(groups()[1])


def test_a_photo_already_in_the_materials_is_reused_for_another_group() -> None:
    once = written([setting("纽约红砖街区参考 @Image7，街角参考 @Image11。", NEW_PHOTO)])

    edited = edit_text(
        once,
        RUN,
        checked(once),
        [setting("纽约红砖街区参考 @Image6，街角参考 @Image10。", NEW_PHOTO, video="video02")],
    )

    expected = (
        once.replace(
            '  <text:Value id="video02Setting">纽约红砖街区参考 @Image6。</text:Value>',
            '  <text:Value id="video02Setting">纽约红砖街区参考 @Image6，街角参考 @Image7。</text:Value>',
        )
        .replace(">参考@Image9，硬切，全景", ">参考@Image10，硬切，全景")
        .replace(">参考@Image8，硬切，中景，手持跟拍", ">参考@Image9，硬切，中景，手持跟拍")
        .replace(">参考@Image7，低机位", ">参考@Image8，低机位")
        .replace(
            "    <seedance:Reference image={view04.image}/>\n",
            "    <seedance:Reference image={素材照片1}/>\n"
            "    <seedance:Reference image={view04.image}/>\n",
        )
    )
    assert edited.source == expected
    assert edited.inserted == (NEW_PHOTO,)
    assert numbered(groups(edited.source)[1])[5:7] == [("scene", 6), ("素材照片1", 7)]


def test_one_new_photo_inserted_into_two_groups_is_added_once() -> None:
    edited = edit_text(
        FILM,
        RUN,
        checked(),
        [
            setting("纽约红砖街区参考 @Image7，街角参考 @Image11。", NEW_PHOTO),
            setting("纽约红砖街区参考 @Image6，街角参考 @Image10。", NEW_PHOTO, video="video02"),
        ],
    )

    assert edited.source.count(f'src="{NEW_PHOTO}"') == 1
    assert edited.inserted == (NEW_PHOTO,)
    made, later = groups(edited.source)
    assert (made.frames[7].node, later.frames[6].node) == ("素材照片1", "素材照片1")


def test_removing_the_only_reference_to_an_image_takes_it_out_of_the_list() -> None:
    edited = edit_text(
        FILM, RUN, checked(), [FilmTextEdit("value:video01ModelB", text="模特B，短发。")]
    )

    expected = (
        FILM.replace(
            '  <text:Value id="video01ModelB">模特B，长相、发型和服装参考 @Image3。</text:Value>',
            '  <text:Value id="video01ModelB">模特B，短发。</text:Value>',
        )
        .replace(
            "外观参考 @Image4（侧面）、@Image5（鞋头）、@Image6（鞋底）。</text:Value>\n"
            '  <text:Value id="video01Setting">纽约红砖街区参考 @Image7。',
            "外观参考 @Image3（侧面）、@Image4（鞋头）、@Image5（鞋底）。</text:Value>\n"
            '  <text:Value id="video01Setting">纽约红砖街区参考 @Image6。',
        )
        .replace(">参考@Image8，中景", ">参考@Image7，中景")
        .replace(">参考@Image9，硬切，侧面", ">参考@Image8，硬切，侧面")
        .replace(">参考@Image10，硬切，近景", ">参考@Image9，硬切，近景")
        .replace(
            "    <seedance:Reference image={modelAFullBodyPhoto}/>\n"
            "    <seedance:Reference image={personB.image}/>\n",
            "    <seedance:Reference image={modelAFullBodyPhoto}/>\n",
            1,
        )
    )
    assert edited.source == expected
    assert [node for node, _ in numbered(first(edited.source))] == [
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
    assert "personB" in checked(edited.source).project.nodes


def test_removing_one_of_two_references_keeps_the_list() -> None:
    project = FILM.replace(
        SETTING_LINE, SETTING_LINE.replace("@Image7。", "@Image7，人行道参考 @Image4。")
    )

    updated = written([setting("纽约红砖街区参考 @Image7。")], project)

    assert changed_lines(project, updated) == [
        '-  <text:Value id="video01Setting">纽约红砖街区参考 @Image7，人行道参考 @Image4。</text:Value>',
        f"+{SETTING_LINE.rstrip()}",
    ]


def test_inserting_and_removing_in_one_edit_renumbers_once() -> None:
    edited = edit_text(
        FILM,
        RUN,
        checked(),
        [
            FilmTextEdit("value:video01ModelB", text="模特B，短发。"),
            setting("纽约红砖街区参考 @Image7，街角参考 @Image11。", NEW_PHOTO),
        ],
    )

    made = first(edited.source)
    assert numbered(made)[5:] == [
        ("scene", 6),
        ("素材照片1", 7),
        ("view01", 8),
        ("view02", 9),
        ("view03", 10),
    ]
    assert made.settings[4].text == "纽约红砖街区参考 @Image6，街角参考 @Image7。"
    assert [shot_item.parts[0].partition("，")[0] for shot_item in made.shots] == [
        "参考@Image8",
        "参考@Image9",
        "参考@Image10",
    ]


@pytest.mark.parametrize(
    "edit",
    [
        shot(1, ("中景，平视。", " ", ""), HOOK, REPLY),
        shot(1, ("中景，参考@Image8，平视。", " ", ""), HOOK, REPLY),
        setting("纽约红砖街区参考 @Image7，与 @Image8 一致。"),
        setting("纽约红砖街区参考 @Image7，与 @Image11 一致。", GENERATED["view01"]),
    ],
)
def test_view_references_only_follow_the_choice(edit: FilmTextEdit) -> None:
    with pytest.raises(FilmEditRejected):
        written([edit])


@pytest.mark.parametrize(
    "edit",
    [
        FilmTextEdit(
            "value:videoCapture", text="摄影：手机拍摄，参考 @Image11。", images=(NEW_PHOTO,)
        ),
        FilmTextEdit("value:模特A声音", text="模特A：年轻女声，参考 @Image1。"),
    ],
)
def test_text_shared_by_several_nodes_takes_no_images(edit: FilmTextEdit) -> None:
    with pytest.raises(FilmEditRejected):
        written([edit])


SHARED_BODY = FILM.replace(
    '    <text:Append name="person" text={video01ModelB}/>\n',
    '    <text:Append name="person" text={video01ModelB}/>\n'
    '    <text:Append name="person" text={模特B身材}/>\n',
)


def test_a_setting_is_shared_when_another_generation_node_uses_it() -> None:
    made, later = groups(SHARED_BODY)

    assert [(item.target, item.shared) for item in made.settings] == [
        ("value:videoCapture", True),
        ("value:video01ModelA", False),
        ("value:video01ModelB", False),
        ("value:模特B身材", True),
        ("value:video01Shoe", False),
        ("value:video01Setting", False),
        ("value:模特A声音", True),
        ("value:模特B声音", False),
    ]
    assert [item.shared for item in later.settings] == [True, False, False, False, True]
    body = FilmTextEdit("value:模特B身材", text="身材匀称，参考 @Image11。", images=(NEW_PHOTO,))
    with pytest.raises(FilmEditRejected):
        written([body], SHARED_BODY)


def test_inserting_a_generated_image_references_its_node() -> None:
    edited = edit_text(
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

    assert "素材照片" not in edited.source
    assert edited.inserted == (GENERATED["personB"],)
    assert (
        "    <seedance:Reference image={scene.image}/>\n"
        "    <seedance:Reference image={personB.image}/>\n"
        "    <seedance:Reference image={view04.image}/>\n"
    ) in edited.source
    later = groups(edited.source)[1]
    assert numbered(later)[5:8] == [("scene", 6), ("personB", 7), ("view04", 8)]
    assert later.frames[6].url == GENERATED["personB"]
    second = "https://preview.invalid/generated/personB-v2.png"
    rechosen = RUN.replace(
        '<use output="personB.image" image={personB-v1}/>',
        f'<media:Image id="personB-v2" src="{second}"/>\n'
        '  <use output="personB.image" image={personB-v2}/>',
    )
    assert groups(edited.source, rechosen)[1].frames[6].url == second


def test_a_view_image_cannot_be_inserted_into_another_group() -> None:
    with pytest.raises(FilmEditRejected):
        written([setting("纽约红砖街区参考 @Image7，@Image11。", GENERATED["view04"])])


BARE = """<?icml using="@iclip/markup@1"?>
<icml>
  <import as="text" from="@iclip/text@1"/>
  <import as="film" from="@iclip/director@2"/>
  <import as="seedance" from="@iclip/seedance@1"/>
  <import as="kit" source="@iclip/film-kits"/>

  <text:Value id="拍摄">手机拍摄。</text:Value>
  <text:Value id="场景">红砖街区。</text:Value>
  <film:Shots id="镜头">
    <film:Shot start="0.0" end="5.0">她走过街角。</film:Shot>
  </film:Shots>
  <text:Render id="提示词" template={kit.multi-shot-video-v1}>
    <text:Set name="capture" text={拍摄}/>
    <text:Set name="setting" text={场景}/>
    <text:Set name="shots" text={镜头}/>
  </text:Render>
  <seedance:ReferenceVideo id="全片" model="sd2.5" prompt={提示词} duration="5" aspect-ratio="16:9">
  </seedance:ReferenceVideo>
</icml>
"""

INTO_BARE = FilmTextEdit("value:场景", text="红砖街区参考 @Image1。", images=(NEW_PHOTO,))


def test_a_photo_inserted_without_media_imported_brings_the_import() -> None:
    updated = written([INTO_BARE], BARE, None)

    assert changed_lines(BARE, updated)[:2] == [
        '+  <import as="media" from="@iclip/media@1"/>',
        f'+  <media:Image id="素材照片1" src="{NEW_PHOTO}"/>',
    ]
    assert checked(updated, None).image_url("素材照片1") == NEW_PHOTO


def test_a_photo_inserted_into_an_empty_list_goes_inside_the_video() -> None:
    updated = written([INTO_BARE], BARE, None)

    assert (
        '<seedance:ReferenceVideo id="全片" model="sd2.5" prompt={提示词} duration="5" '
        'aspect-ratio="16:9">\n'
        "    <seedance:Reference image={素材照片1}/>\n"
        "  </seedance:ReferenceVideo>\n"
    ) in updated
    (group,) = groups(updated, None)
    assert [(frame.node, frame.number, frame.url) for frame in group.frames] == [
        ("素材照片1", 1, NEW_PHOTO)
    ]
    assert group.settings[1].text == "红砖街区参考 @Image1。"


@pytest.mark.parametrize(
    "edit",
    [
        pytest.param(setting("纽约红砖街区参考 @Image7。", NEW_PHOTO), id="unused-inserted-image"),
        pytest.param(
            setting("纽约红砖街区参考 @Image7，@Image12。", NEW_PHOTO), id="unmatched-image-number"
        ),
        pytest.param(
            FilmTextEdit(
                "value:view01Setting", text="街区参考 @Image6，@Image7。", images=(NEW_PHOTO,)
            ),
            id="non-video-text",
        ),
    ],
)
def test_inserted_images_must_match_the_text(edit: FilmTextEdit) -> None:
    with pytest.raises(FilmEditRejected):
        written([edit])
