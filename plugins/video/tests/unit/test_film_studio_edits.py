from __future__ import annotations

import pytest

from iclip_video.film_view import FilmGroup, FilmLineEdit, FilmPromptImage, FilmTextEdit
from iclip_video.iclip_studio.film.studio import (
    FilmEditRejected,
    TextEdited,
    edit_text,
    film_groups,
    image_prompt,
    missing_references,
)
from tests.helpers.film import (
    FILM,
    GENERATED,
    PHOTOS,
    RUN,
    SHOE_FRONT,
    changed,
    changed_lines,
    checked,
    line_of,
)

HOOK = FilmLineEdit("line:hook", "这一双，走起来很轻。")
REPLY = FilmLineEdit("line:reply", "鞋底是软的吗？")
NEW_PHOTO = "https://cdn.test/uploads/corner.jpg"
SETTING_LINE = '  <text:Value id="video01Setting">纽约红砖街区参考 @{scene.image}。</text:Value>\n'
SOLE_LINE = f'  <media:Image id="shoeSolePhoto" src="{PHOTOS["shoeSolePhoto"]}"/>\n'

BARE = (
    '<?icml using="@iclip/markup@1"?>\n<icml>\n'
    '  <import as="text" from="@iclip/text@1"/>\n  <import as="film" from="@iclip/director@2"/>\n'
    '  <import as="seedance" from="@iclip/seedance@2"/>\n  <import as="kit" source="@iclip/film-kits"/>\n'
    '  <text:Value id="拍摄">手机拍摄。</text:Value>\n  <text:Value id="场景">红砖街区。</text:Value>\n'
    '  <film:Shots id="镜头"><film:Shot start="0.0" end="5.0">她走过街角。</film:Shot></film:Shots>\n'
    '  <text:Render id="提示词" template={kit.multi-shot-video-v1}>\n'
    '    <text:Set name="capture" text={拍摄}/>\n    <text:Set name="setting" text={场景}/>\n'
    '    <text:Set name="shots" text={镜头}/>\n  </text:Render>\n'
    '  <seedance:ReferenceVideo id="全片" model="sd2.5" prompt={提示词} duration="5" aspect-ratio="16:9"/>\n'
    "</icml>\n"
)

SPLIT = "https://cdn.test/uploads/split.jpg"

# 元素文字「主角」全片一份，视频和镜01机位图都用它；它引用的设定图还没有选用
SHARED_ELEMENT = (
    '<?icml using="@iclip/markup@1"?>\n<icml>\n'
    '  <import as="text" from="@iclip/text@1"/>\n'
    '  <import as="media" from="@iclip/media@1"/>\n'
    '  <import as="film" from="@iclip/director@2"/>\n'
    '  <import as="gpt" from="@iclip/gpt-image@2"/>\n'
    '  <import as="seedance" from="@iclip/seedance@2"/>\n'
    '  <import as="kit" source="@iclip/film-kits"/>\n'
    f'  <media:Image id="分屏照片" src="{SPLIT}"/>\n'
    '  <text:Value id="图片拍摄">广告级实拍质感。</text:Value>\n'
    '  <text:Value id="设定图取景">全身入画。</text:Value>\n'
    '  <text:Render id="主角设定图提示词" template={kit.picture-v1}>\n'
    '    <text:Set name="capture" text={图片拍摄}/>\n'
    '    <text:Set name="framing" text={设定图取景}/>\n'
    "  </text:Render>\n"
    '  <gpt:Image id="主角设定图" prompt={主角设定图提示词} aspect-ratio="3:4" resolution="2k"/>\n'
    '  <text:Value id="主角">主角，长相、发型和服装参考 @{主角设定图.image}。</text:Value>\n'
    '  <text:Value id="机位图取景">中景，平视。</text:Value>\n'
    '  <text:Render id="镜01机位图提示词" template={kit.picture-v1}>\n'
    '    <text:Set name="capture" text={图片拍摄}/>\n'
    '    <text:Set name="subject" text={主角}/>\n'
    '    <text:Set name="framing" text={机位图取景}/>\n'
    "  </text:Render>\n"
    '  <gpt:Image id="镜01机位图" prompt={镜01机位图提示词} aspect-ratio="16:9" resolution="2k"/>\n'
    '  <text:Value id="视频拍摄">手持拍摄。</text:Value>\n'
    '  <film:Shots id="镜头">\n'
    '    <film:Shot start="0.0" end="5.0" view={镜01机位图.image}>中景，她坐在桌后打字。</film:Shot>\n'
    "  </film:Shots>\n"
    '  <text:Render id="全片提示词" template={kit.multi-shot-video-v1}>\n'
    '    <text:Set name="capture" text={视频拍摄}/>\n'
    '    <text:Set name="person" text={主角}/>\n'
    '    <text:Set name="shots" text={镜头}/>\n'
    "  </text:Render>\n"
    '  <seedance:ReferenceVideo id="全片" model="sd2.5" prompt={全片提示词} duration="5" aspect-ratio="16:9"/>\n'
    "</icml>\n"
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


def page_parts(number: int, view: str) -> tuple[str, ...]:
    """页面显示的这一镜各段，机位图芯片按约定换回 @{节点名} 发回去。"""

    cite = f"参考@Image{number + 7}，"
    return tuple(
        part.replace(cite, f"参考@{{{view}}}，") for part in first().shots[number - 1].parts
    )


def _corner_photo_added() -> TextEdited:
    return edit_text(
        FILM, RUN, checked(), [setting("纽约红砖街区参考 @{scene}，街角参考 @Image1。", NEW_PHOTO)]
    )


def test_a_value_with_images_is_rewritten_in_place_and_nothing_else_moves() -> None:
    val_up = written([setting("清晨的纽约红砖街区，参考 @{scene}。")])

    assert changed_lines(FILM, val_up) == [
        f"-{SETTING_LINE.rstrip()}",
        '+  <text:Value id="video01Setting">清晨的纽约红砖街区，参考 @{scene.image}。</text:Value>',
    ]
    assert first(val_up).settings[4].text == "清晨的纽约红砖街区，参考 @Image7。"


def test_shot_text_is_written_in_place_and_nothing_else_moves() -> None:
    parts = ("参考@{view01}，开场。她把 {鞋} 举到 <镜头> 前 & 说：", " 她问：", " 音效：轻响")

    shot_up = written([shot(1, parts, HOOK, REPLY)])

    assert changed_lines(FILM, shot_up)[1].endswith(
        ">参考@{view01.image}，开场。她把 ｛鞋｝ 举到 &lt;镜头&gt; 前 &amp; 说：{hook} 她问：{reply}"
        " 音效：轻响</film:Shot>"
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
    hook = FilmLineEdit("line:hook", "这一双  &  <很轻>！")
    dl = written(
        [
            shot(1, page_parts(1, "view01"), hook, REPLY),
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
    parts = tuple(p.replace("参考@Image9，", "参考@{view02}，") for p in first(own).shots[1].parts)

    assert changed_lines(
        own, written([shot(2, parts, FilmLineEdit("line:answer", "软，而且回弹。"))], own)
    ) == ["-      软，还回弹。", "+      软，而且回弹。"]


def test_a_body_with_a_comment_in_it_cannot_be_edited_on_the_page() -> None:
    c_val = FILM.replace(
        "服装参考 @{personB.image}。</text:Value>",
        "服装参考 @{personB.image}。<!-- 待定 --></text:Value>",
        1,
    )

    assert (first(c_val).settings[2].label, first(c_val).settings[2].target) == ("人物", None)
    with pytest.raises(FilmEditRejected):
        written([FilmTextEdit("value:video01ModelB", text="x")], c_val)


def test_a_shot_whose_line_has_a_comment_is_not_offered() -> None:
    c_line = FILM.replace("这一双，走起来很轻。</hook>", "这一双。<!-- 待定 --></hook>")

    assert (
        first(c_line).shots[0].target is None and first(c_line).shots[0].lines[0].text == "这一双。"
    )


_LOCKED = "机位图只在对应镜头开头引用一次"
_BROKEN = "修改后的分镜存在格式问题"
_MISSING = "未找到待修改的文本"
_LINES = "台词仅支持修改文字内容"
_VIEW_INSERTED = "机位图的引用随选用写入镜头开头，无法直接插入"
_NOT_VIDEO = "仅支持在视频描述文本中插入图片"
_NO_IMAGE = "文本中引用的图片不存在，请刷新后重试"


@pytest.mark.parametrize(
    ("edits", "message"),
    (
        pytest.param([], "未提供需要修改的文本", id="empty-edits"),
        pytest.param(
            [shot(1, ("只剩一段",), HOOK, REPLY)], "镜头描述与台词不匹配", id="parts-count-mismatch"
        ),
        pytest.param(
            [FilmTextEdit("shot:video01Shots:1", parts=("x", "y"))],
            "镜头描述与台词不匹配",
            id="missing-lines",
        ),
        pytest.param(
            [shot(1, (" ", "", ""), HOOK, REPLY)], "镜头描述不能为空", id="empty-shot-text"
        ),
        pytest.param(
            [shot(1, ("x", "", ""), FilmLineEdit("line:hook", "  "), REPLY)],
            "台词内容不能为空",
            id="empty-line",
        ),
        pytest.param([shot(1, ("x", "", ""), REPLY, HOOK)], _LINES, id="lines-reordered"),
        pytest.param([shot(1, ("x", ""), HOOK)], _LINES, id="line-dropped"),
        pytest.param(
            [shot(1, ("x", "", "", ""), HOOK, REPLY, FilmLineEdit("line:answer", "x"))],
            _LINES,
            id="line-added",
        ),
        pytest.param(
            [shot(1, ("参考@{view01}，x", "", ""), FilmLineEdit("line:hook", "a | b"), REPLY)],
            _BROKEN,
            id="invalid-line-separator",
        ),
        pytest.param(
            [shot(1, ("参考@{view01}，x", "", ""), FilmLineEdit("line:hook", "看 @Image1"), REPLY)],
            _BROKEN,
            id="image-in-line",
        ),
        pytest.param(
            [shot(1, ("中景，平视。", " ", ""), HOOK, REPLY)], _LOCKED, id="view-reference-dropped"
        ),
        pytest.param(
            [shot(1, ("中景，参考@{view01}，平视。", " ", ""), HOOK, REPLY)],
            _LOCKED,
            id="view-reference-moved",
        ),
        pytest.param(
            [shot(1, ("参考@{view01}，参考@{view01}，x", " ", ""), HOOK, REPLY)],
            _LOCKED,
            id="view-reference-repeated",
        ),
        pytest.param(
            [FilmTextEdit("value:模特B声音", text="")], "文本内容不能为空", id="empty-value"
        ),
        pytest.param([shot(9, ("x", ""), HOOK)], _MISSING, id="unknown-shot"),
        pytest.param([FilmTextEdit("line:hook", text="x")], _MISSING, id="line-target"),
        pytest.param([FilmTextEdit("value:video01Shots", text="x")], _MISSING, id="non-text-node"),
        pytest.param(
            [FilmTextEdit("element:video01ModelA", text="x")], _MISSING, id="unknown-prefix"
        ),
        pytest.param(
            [FilmTextEdit("value:模特B声音", text="a"), FilmTextEdit("value:模特B声音", text="b")],
            "同一文本段单次仅支持修改一处",
            id="duplicate-target",
        ),
        pytest.param(
            [setting("街区参考 @Image1。")],
            "文本中的 @Image1 无对应图片",
            id="new-image-without-images",
        ),
        pytest.param(
            [setting("街区参考 @{scene}，@Image2。", NEW_PHOTO)],
            "文本中的 @Image2 无对应图片",
            id="new-image-past-images",
        ),
        pytest.param(
            [setting("纽约红砖街区参考 @{scene}。", NEW_PHOTO)],
            "插入的图片与文本不匹配",
            id="unused-inserted-image",
        ),
        pytest.param([setting("街区参考 @image7。")], _BROKEN, id="lowercase-image-tag"),
        pytest.param([setting("街区参考 @{场景}。")], _NO_IMAGE, id="unknown-image-node"),
        pytest.param([setting("街区参考 @{capture}。")], _NO_IMAGE, id="cited-node-is-text"),
        pytest.param(
            [setting("街区参考 @{scene.image}。")], _NO_IMAGE, id="node-name-written-with-output"
        ),
        pytest.param(
            [FilmTextEdit("value:view01Framing", text="浅灰色" * 1400)],
            "修改后的描述超过 4000 字上限",
            id="exceeds-max-prompt-chars",
        ),
        pytest.param(
            [setting("纽约红砖街区参考 @{scene}，与 @{view01} 一致。")],
            _LOCKED,
            id="view-cited-in-setting",
        ),
        pytest.param(
            [setting("纽约红砖街区参考 @{scene}，与 @Image1 一致。", GENERATED["view01"])],
            _VIEW_INSERTED,
            id="view-image-inserted",
        ),
        pytest.param(
            [setting("纽约红砖街区参考 @{scene}，@Image1。", GENERATED["view04"])],
            _VIEW_INSERTED,
            id="view-image-from-another-group",
        ),
        pytest.param(
            [
                FilmTextEdit(
                    "value:view01Setting", text="街区参考 @{scene}，@Image1。", images=(NEW_PHOTO,)
                )
            ],
            _NOT_VIDEO,
            id="new-image-in-picture-text",
        ),
        pytest.param(
            [FilmTextEdit("value:view01Framing", text="中景，平视，参考 @{shoeSolePhoto}。")],
            _NOT_VIDEO,
            id="existing-image-in-picture-text",
        ),
    ),
)
def test_an_edit_that_would_break_the_film_is_not_written(
    edits: list[FilmTextEdit], message: str
) -> None:
    with pytest.raises(FilmEditRejected, match=message):
        written(edits)


CAPTURE_OPENING = '<text:Value id="videoCapture">'


@pytest.mark.parametrize(
    "edit",
    (
        pytest.param(
            FilmTextEdit("value:videoCapture", text="摄影：手机拍摄，路人参考 @{personB}。"),
            id="by-node-name",
        ),
        pytest.param(
            FilmTextEdit(
                "value:videoCapture",
                text="摄影：手机拍摄，路人参考 @Image1。",
                images=(GENERATED["personB"],),
            ),
            id="by-address-of-the-node",
        ),
    ),
)
def test_citing_an_image_written_after_the_text_is_refused_with_a_hint(edit: FilmTextEdit) -> None:
    assert line_of(FILM, CAPTURE_OPENING) < line_of(FILM, '<gpt:Image id="personB"')

    with pytest.raises(FilmEditRejected) as refused:
        written([edit])

    assert str(refused.value) == "这段文字无法直接引用这张图片，请告知 AI 导演添加"


def test_a_new_photo_can_be_cited_by_the_first_text_after_the_top_photos() -> None:
    capture = FilmTextEdit(
        "value:videoCapture", text="摄影：手机拍摄，街角参考 @Image1。", images=(NEW_PHOTO,)
    )

    added = edit_text(FILM, RUN, checked(), [capture])

    assert added.inserted == (NEW_PHOTO,) and "街角参考 @{素材照片1}。" in added.source
    assert line_of(added.source, 'id="素材照片1"') < line_of(added.source, CAPTURE_OPENING)


def test_a_picture_text_can_be_rewritten_with_the_images_it_already_cites() -> None:
    kept = written(
        [FilmTextEdit("value:view02Setting", text="人行道参考 @{scene}，光线与 @{view01} 一致。")]
    )

    assert "人行道参考 @{scene.image}，光线与 @{view01.image} 一致。" in kept


def test_swapping_a_shared_element_image_for_a_photo_unblocks_the_view_that_uses_it() -> None:
    before = film_groups(checked(SHARED_ELEMENT, None), SHARED_ELEMENT)[0]
    old = {f.node: f for f in before.frames}
    assert (old["主角设定图"].number, old["主角设定图"].url) == (1, None)
    assert old["镜01机位图"].missing == ("主角设定图",)

    swapped = written(
        [FilmTextEdit("value:主角", text="主角，长相、发型和服装参考 @{分屏照片}。")],
        SHARED_ELEMENT,
        None,
    )

    film = checked(swapped, None)
    (group,) = film_groups(film, swapped)
    new = {f.node: f for f in group.frames}
    view = new["镜01机位图"]
    assert "主角设定图" not in new and (new["分屏照片"].number, new["分屏照片"].url) == (1, SPLIT)
    assert view.missing == () and missing_references(film, "镜01机位图") == ()
    assert view.prompt is not None
    assert [(r.node, r.url) for r in view.prompt if isinstance(r, FilmPromptImage)] == [
        ("分屏照片", SPLIT)
    ]
    assert image_prompt(film, "镜01机位图").image_urls == (SPLIT,)
    assert missing_references(film, "全片") == () and group.settings[1].text == (
        "主角，长相、发型和服装参考 @Image1。"
    )


def test_a_text_shared_by_two_groups_takes_an_image_only_the_second_one_cited() -> None:
    corner = "https://cdn.test/uploads/corner-second-group.jpg"
    second_only = changed(
        changed(FILM, SOLE_LINE, SOLE_LINE + f'  <media:Image id="街角照片" src="{corner}"/>\n'),
        '<text:Value id="video02Setting">纽约红砖街区参考 @{scene.image}。',
        '<text:Value id="video02Setting">纽约红砖街区参考 @{scene.image}，街角参考 @{街角照片}。',
    )
    assert "街角照片" not in dict(numbered(first(second_only)))

    capture = FilmTextEdit("value:videoCapture", text="摄影：手机拍摄。\n影调：参考 @{街角照片}。")

    edited = edit_text(second_only, RUN, checked(second_only), [capture])

    made, later = groups(edited.source)
    assert edited.inserted == ()
    assert dict(numbered(made))["街角照片"] == 1 and dict(numbered(later))["街角照片"] == 1
    assert made.settings[0].text == "摄影：手机拍摄。\n影调：参考 @Image1。"
    assert later.settings[0].text == made.settings[0].text
    assert later.settings[3].text == "纽约红砖街区参考 @Image7，街角参考 @Image1。"


def test_inserting_past_a_pictures_limit_through_a_shared_text_is_refused() -> None:
    # view01Setting 也给 video01 用；view01 已引用 6 张，再插 5 张新照片就超过图片的 10 张
    shared = changed(
        FILM,
        '<text:Set name="setting" text={video01Setting}/>',
        '<text:Set name="setting" text={view01Setting}/>',
    )
    photos = tuple(f"https://cdn.test/uploads/more-{n}.jpg" for n in range(5))
    text = "纽约红砖街区参考 @{scene}，" + "、".join(f"@Image{n}" for n in range(1, 6)) + "。"

    with pytest.raises(FilmEditRejected, match=r"插入后参考图超过上限（视频 30 张，图片 10 张）"):
        written([FilmTextEdit("value:view01Setting", text=text, images=photos)], shared)


def test_inserting_an_image_already_in_the_file_cites_its_node() -> None:
    reused = edit_text(
        FILM, RUN, checked(), [setting("纽约红砖街区参考 @{scene}，鞋头参考 @Image1。", SHOE_FRONT)]
    )

    assert reused.inserted == () and "鞋头参考 @{shoeFrontPhoto}。" in reused.source


def test_a_new_photo_is_written_after_the_top_photos_and_numbered_where_it_is_cited() -> None:
    added = _corner_photo_added()

    assert added.inserted == (NEW_PHOTO,)
    assert SOLE_LINE + f'  <media:Image id="素材照片1" src="{NEW_PHOTO}"/>\n' in added.source
    assert "街角参考 @{素材照片1}。" in added.source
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
        [setting("纽约红砖街区参考 @{scene}，街角参考 @Image1。", NEW_PHOTO, video="video02")],
    )

    assert second.inserted == () and second.source.count(f'src="{NEW_PHOTO}"') == 1
    assert numbered(groups(second.source)[1])[5:7] == [("scene", 6), ("素材照片1", 7)]


def test_one_new_photo_inserted_into_two_groups_is_added_once() -> None:
    both = edit_text(
        FILM,
        RUN,
        checked(),
        [
            setting("纽约红砖街区参考 @{scene}，街角参考 @Image1。", NEW_PHOTO),
            setting("纽约红砖街区参考 @{scene}，街角参考 @Image1。", NEW_PHOTO, video="video02"),
        ],
    )

    assert both.source.count(f'src="{NEW_PHOTO}"') == 1 and both.inserted == (NEW_PHOTO,)


def test_inserting_a_generated_image_references_its_node() -> None:
    passer_by = setting(
        "纽约红砖街区参考 @{scene}，路人参考 @Image1。", GENERATED["personB"], video="video02"
    )

    gen_ref = edit_text(FILM, RUN, checked(), [passer_by])

    assert "素材照片" not in gen_ref.source and "路人参考 @{personB.image}。" in gen_ref.source
    assert numbered(groups(gen_ref.source)[1])[5:8] == [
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


def test_a_photo_inserted_without_media_imported_brings_the_import_after_the_imports() -> None:
    photo_in = written(
        [FilmTextEdit("value:场景", text="红砖街区参考 @Image1。", images=(NEW_PHOTO,))], BARE, None
    )

    assert (
        '  <import as="kit" source="@iclip/film-kits"/>\n'
        '  <import as="media" from="@iclip/media@1"/>\n'
        f'  <media:Image id="素材照片1" src="{NEW_PHOTO}"/>\n'
    ) in photo_in
    assert [(f.node, f.number, f.url) for f in groups(photo_in, None)[0].frames] == [
        ("素材照片1", 1, NEW_PHOTO)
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


def test_removing_one_of_two_references_keeps_the_rest_of_the_file() -> None:
    extra_ref = FILM.replace(
        SETTING_LINE,
        SETTING_LINE.replace("@{scene.image}。", "@{scene.image}，人行道参考 @{shoeSidePhoto}。"),
    )

    assert changed_lines(
        extra_ref, written([setting("纽约红砖街区参考 @{scene}。")], extra_ref)
    ) == [
        '-  <text:Value id="video01Setting">纽约红砖街区参考 @{scene.image}，人行道参考 @{shoeSidePhoto}。</text:Value>',
        f"+{SETTING_LINE.rstrip()}",
    ]


def test_inserting_and_removing_in_one_edit_renumbers_once() -> None:
    combo = written(
        [
            FilmTextEdit("value:video01ModelB", text="模特B，短发。"),
            setting("纽约红砖街区参考 @{scene}，街角参考 @Image1。", NEW_PHOTO),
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
