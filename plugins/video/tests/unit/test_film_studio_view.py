from __future__ import annotations

from dataclasses import replace

import pytest

from iclip_video.film_view import FilmGroup, FilmPromptImage, FilmPromptText, FilmTextEdit
from iclip_video.iclip_studio.film.film import FILM_PATH, RUN_PATH
from iclip_video.iclip_studio.film.packages import VIDEO_MAX_REFERENCES
from iclip_video.iclip_studio.film.prompts import render_video
from iclip_video.iclip_studio.film.studio import (
    FilmEditRejected,
    choose_image,
    edit_text,
    film_groups,
    missing_references,
    set_aspect_ratio,
)
from iclip_video.shot_prompt import OUTPUT_CONSTRAINT, PROMPT_OPENING, SHOTS_HEADING, format_seconds
from iclip_video.shot_rules import MAX_PROMPT_CHARS
from tests.helpers.film import (
    EXPECTED,
    FILM,
    FILM_NO_VIEW04,
    GENERATED,
    PHOTOS,
    RUN,
    RUN_NO_VIEW04,
    SHOE_FRONT,
    VIEW04,
    changed,
    changed_lines,
    checked,
    project_of,
    run_of,
)

USE_VIEW01 = '  <use output="view01.image" image={view01-v1}/>\n'
VIEWS = ("view01", "view02", "view03", "view04", "view05", "view06")
VIEW04_V2 = "https://cdn.test/view04-v2.png"
PAIRED_USE = changed(
    RUN,
    '<use output="view04.image" image={view04-v1}/>',
    '<use output="view04.image" image={view04-v1}></use>',
)
PAIRED_REFERENCE = changed(
    FILM,
    "<seedance:Reference image={view03.image}/>",
    "<seedance:Reference image={view03.image}></seedance:Reference>",
)
_RUN_LINES = RUN.splitlines(keepends=True)
_RUN_IMAGES = [line for line in _RUN_LINES if "<media:Image " in line]
_RUN_USES = [line for line in _RUN_LINES if "<use " in line]
INTERLEAVED_RUN = "".join(
    [
        *_RUN_LINES[: _RUN_LINES.index(_RUN_IMAGES[0])],
        *(image + use for image, use in zip(_RUN_IMAGES, _RUN_USES, strict=True)),
        "</icrun>\n",
    ]
)
SPARE = "https://cdn.test/spare.png"
SPARE_LAST = f'  <media:Image id="spare" src="{SPARE}"/>\n</icrun>'


def groups(project: str = FILM, run: str | None = RUN) -> tuple[FilmGroup, ...]:
    return film_groups(checked(project, run), project)


def first(project: str = FILM, run: str | None = RUN) -> FilmGroup:
    return groups(project, run)[0]


def _choose(
    node: str, url: str | None, project: str = FILM, run: str | None = RUN
) -> list[tuple[str, str]]:
    return choose_image(checked(project, run), project, run, node, url)


def golden_prompt(state: str, video: str) -> str:
    shot = EXPECTED["states"][state][video]["shot"]
    lines = [
        f"{format_seconds(s)}–{format_seconds(e)}秒 {cut['prompt']}"
        for cut in shot["timeline"]
        for s, e in [cut["timestamps"]]
    ]
    return "\n".join(
        [PROMPT_OPENING, "", shot["global_settings"], "", SHOTS_HEADING, *lines, OUTPUT_CONSTRAINT]
    )


def test_a_group_lists_its_reference_list_as_it_is_numbered_by_position() -> None:
    film = checked()

    made, later = film_groups(film, FILM)

    assert [(f.node, f.label, f.kind, f.number, f.aspect_ratio) for f in made.frames] == [
        ("modelAPortraitPhoto", "modelAPortraitPhoto", "photo", 1, None),
        ("modelAFullBodyPhoto", "modelAFullBodyPhoto", "photo", 2, None),
        ("personB", "personB", "generated", 3, "3:4"),
        ("shoeSidePhoto", "shoeSidePhoto", "photo", 4, None),
        ("shoeFrontPhoto", "shoeFrontPhoto", "photo", 5, None),
        ("shoeSolePhoto", "shoeSolePhoto", "photo", 6, None),
        ("scene", "scene", "generated", 7, "16:9"),
        ("view01", "镜头 1", "generated", 8, "16:9"),
        ("view02", "镜头 2", "generated", 9, "16:9"),
        ("view03", "镜头 3", "generated", 10, "16:9"),
    ]
    assert [f.url for f in made.frames] == list(
        render_video(film, film.project.nodes["video01"]).image_urls
    )
    assert (
        made.index,
        made.video,
        made.model,
        made.seconds,
        made.aspect_ratio,
        later.index,
        later.video,
        later.seconds,
    ) == (
        1,
        "video01",
        "mmt-seedance-2-5",
        18,
        "16:9",
        2,
        "video02",
        15,
    )


@pytest.mark.parametrize(
    ("state", "index", "video"),
    (
        pytest.param("both", 0, "video01", id="both-video01"),
        pytest.param("no-view04", 1, "video02", id="no-view04-video02"),
    ),
)
def test_a_group_carries_the_prompt_it_sends(state: str, index: int, video: str) -> None:
    assert groups(project_of(state), run_of(state))[index].prompt == golden_prompt(state, video)


def test_a_generated_image_carries_its_prompt_with_the_references_in_place() -> None:
    by_node = {f.node: f for f in first().frames}

    runs = by_node["view02"].prompt

    assert runs is not None and by_node["shoeFrontPhoto"].prompt is None
    imgs = [r for r in runs if isinstance(r, FilmPromptImage)]
    assert [(r.node, r.label, r.number) for r in imgs] == [
        ("modelAFullBodyPhoto", "modelAFullBodyPhoto", 1),
        ("shoeSidePhoto", "shoeSidePhoto", 2),
        ("shoeSolePhoto", "shoeSolePhoto", 3),
        ("scene", "scene", 4),
        ("view01", "镜头 1", 5),
    ]
    assert [r.url for r in imgs] == EXPECTED["images"]["view02"]["input_str_list"]
    assert (
        "".join(r.text if isinstance(r, FilmPromptText) else f"@Image{r.number}" for r in runs)
        == EXPECTED["images"]["view02"]["prompt"]
    )


def test_settings_follow_the_video_prompt_and_are_named_by_the_slot() -> None:
    made, later = groups()

    assert [(i.kind, i.target, i.label, i.shared) for i in made.settings] == [
        ("shooting", "value:videoCapture", "拍摄与剪辑", True),
        ("element", "value:video01ModelA", "人物", False),
        ("element", "value:video01ModelB", "人物", False),
        ("element", "value:video01Shoe", "产品", False),
        ("element", "value:video01Setting", "场景", False),
        ("voice", "value:模特A声音", "声音", True),
        ("voice", "value:模特B声音", "声音", False),
    ]
    assert [i.label for i in later.settings] == ["拍摄与剪辑", "人物", "产品", "场景", "声音"]


def test_shots_carry_their_lines_with_the_speaker_from_the_script() -> None:
    op = first().shots[0]

    assert (op.target, op.start, op.end, op.view) == ("shot:video01Shots:1", 0.0, 6.0, "view01")
    assert [(ln.target, ln.role, ln.text) for ln in op.lines] == [
        ("line:hook", "模特A", "这一双，走起来很轻。"),
        ("line:reply", "模特B", "鞋底是软的吗？"),
    ]


def test_a_group_that_cannot_be_sent_still_shows_its_prompt_with_the_number_in_place() -> None:
    no_p = first(project_of("no-personB"), run_of("no-personB"))

    assert no_p.prompt == golden_prompt("both", "video01")


def test_an_image_without_a_picture_keeps_its_number_and_has_no_url() -> None:
    no_p = first(project_of("no-personB"), run_of("no-personB"))

    assert [(f.node, f.number, f.url) for f in no_p.frames[:4]] == [
        ("modelAPortraitPhoto", 1, PHOTOS["modelAPortraitPhoto"]),
        ("modelAFullBodyPhoto", 2, PHOTOS["modelAFullBodyPhoto"]),
        ("personB", 3, None),
        ("shoeSidePhoto", 4, PHOTOS["shoeSidePhoto"]),
    ]


def test_a_reference_without_a_picture_is_split_out_without_a_url_and_named_as_missing() -> None:
    np_map = {f.node: f for f in first(project_of("no-personB"), run_of("no-personB")).frames}

    assert np_map["view01"].prompt is not None
    assert [
        (r.node, r.number, r.url is None)
        for r in np_map["view01"].prompt
        if isinstance(r, FilmPromptImage)
    ][2] == ("personB", 3, True)
    assert {n: f.missing for n, f in np_map.items() if f.missing} == {
        "view01": ("personB",),
        "view03": ("personB",),
    }


def test_a_view_that_is_not_chosen_follows_the_list_without_a_number() -> None:
    _, no_v4 = groups(FILM_NO_VIEW04, RUN_NO_VIEW04)

    assert [(f.node, f.number, f.url) for f in no_v4.frames[5:]] == [
        ("scene", 6, GENERATED["scene"]),
        ("view05", 7, GENERATED["view05"]),
        ("view06", 8, GENERATED["view06"]),
        ("view04", None, None),
        ("view01", None, GENERATED["view01"]),
        ("personB", None, GENERATED["personB"]),
    ]


def test_views_not_chosen_follow_the_list_in_shot_order() -> None:
    clr5 = dict(_choose("view05", None, FILM_NO_VIEW04, RUN_NO_VIEW04))

    assert [(f.node, f.number) for f in groups(clr5[FILM_PATH], clr5[RUN_PATH])[1].frames[5:]] == [
        ("scene", 6),
        ("view06", 7),
        ("view04", None),
        ("view05", None),
        ("view01", None),
        ("personB", None),
    ]


def test_images_a_generated_frame_lists_follow_once_without_a_number_until_none_are_new() -> None:
    _, later = groups()

    assert [(f.node, f.label, f.number, f.url) for f in later.frames] == [
        ("modelAPortraitPhoto", "modelAPortraitPhoto", 1, PHOTOS["modelAPortraitPhoto"]),
        ("modelAFullBodyPhoto", "modelAFullBodyPhoto", 2, PHOTOS["modelAFullBodyPhoto"]),
        ("shoeSidePhoto", "shoeSidePhoto", 3, PHOTOS["shoeSidePhoto"]),
        ("shoeFrontPhoto", "shoeFrontPhoto", 4, PHOTOS["shoeFrontPhoto"]),
        ("shoeSolePhoto", "shoeSolePhoto", 5, PHOTOS["shoeSolePhoto"]),
        ("scene", "scene", 6, GENERATED["scene"]),
        ("view04", "镜头 1", 7, GENERATED["view04"]),
        ("view05", "镜头 2", 8, GENERATED["view05"]),
        ("view06", "镜头 3", 9, GENERATED["view06"]),
        ("view01", "第 1 组镜头 1", None, GENERATED["view01"]),
        ("personB", "personB", None, GENERATED["personB"]),
    ]


def test_a_reference_dropped_from_the_video_stays_reachable_through_its_view() -> None:
    run = run_of("no-personB")
    listed = {f.node: f for f in first(FILM, run).frames}
    dropped = edit_text(
        FILM,
        run,
        checked(FILM, run),
        [FilmTextEdit("value:video01ModelB", text="模特B，黑色齐耳短发。")],
    ).source

    frames = first(dropped, run).frames

    assert [(f.node, f.missing) for f in frames if f.missing] == [
        ("view01", ("personB",)),
        ("view03", ("personB",)),
    ]
    assert [f.node for f in frames].count("personB") == 1
    assert frames[-1] == replace(listed["personB"], number=None)
    runs = frames[-1].prompt
    assert (
        runs is not None
        and "".join(r.text if isinstance(r, FilmPromptText) else f"@Image{r.number}" for r in runs)
        == EXPECTED["images"]["personB"]["prompt"]
    )


def test_missing_views_are_named_by_the_group_that_asks() -> None:
    no_v1 = checked(FILM, RUN.replace(USE_VIEW01, ""))

    assert (missing_references(no_v1, "video01"), missing_references(no_v1, "view02")) == (
        ("镜头 1",),
        ("镜头 1",),
    )
    assert (missing_references(no_v1, "view04"), missing_references(no_v1, "video02")) == (
        ("第 1 组镜头 1",),
        (),
    )


def test_given_photos_are_never_missing() -> None:
    bare = first(FILM, None)

    assert (
        all(f.missing == () for f in bare.frames if f.kind == "photo")
        and [f.url for f in bare.frames if f.kind == "generated"] == [None] * 5
    )


def test_the_first_choice_creates_the_run_file() -> None:
    ((p, created),) = _choose("personB", GENERATED["personB"], run=None)

    assert p == RUN_PATH and checked(FILM, created).selected == {"personB": "personB-1"}


def test_choosing_an_image_for_a_generated_node_registers_and_selects_it() -> None:
    special = 'https://cdn.test/person&"x".png'

    ((_, reg),) = _choose("personB", special, run=run_of("no-personB"))

    assert checked(FILM, reg).image_url("personB.image") == special and "&amp;&quot;x&quot;" in reg


def test_an_image_already_registered_is_reused() -> None:
    ((_, reused),) = _choose("personB", GENERATED["view04"])

    assert '+  <use output="personB.image" image={view04-v1}/>' in changed_lines(RUN, reused)


def test_clearing_a_choice_removes_its_use_and_leaves_the_image_empty() -> None:
    ((_, cleared),) = _choose("personB", None)

    assert (
        cleared == run_of("no-personB")
        and checked(FILM, cleared).registered["personB-v1"] == GENERATED["personB"]
    )


def test_nothing_is_written_when_the_image_is_already_the_one_in_use() -> None:
    assert (
        _choose("personB", GENERATED["personB"]) == []
        and _choose("personB", None, run=run_of("no-personB")) == []
        and _choose("shoeFrontPhoto", SHOE_FRONT) == []
    )


def test_a_given_photo_gets_its_new_address_in_the_project_file() -> None:
    new_shoe = "https://cdn.test/new-shoe.jpg?size=2&crop=1"

    ((sp, new_film),) = _choose("shoeFrontPhoto", new_shoe)

    assert sp == FILM_PATH and checked(new_film).image_url("shoeFrontPhoto") == new_shoe


def test_choosing_a_view_for_the_first_time_writes_it_into_its_group() -> None:
    changes = _choose("view04", VIEW04, FILM_NO_VIEW04, RUN_NO_VIEW04)

    assert [path for path, _ in changes] == [FILM_PATH, RUN_PATH] and changes[0][1] == FILM


def test_clearing_a_view_takes_it_out_of_its_group() -> None:
    assert _choose("view04", None) == [(RUN_PATH, RUN_NO_VIEW04), (FILM_PATH, FILM_NO_VIEW04)]


def test_switching_a_view_to_another_version_only_writes_the_run_file() -> None:
    assert _choose("view04", "https://cdn.test/view04-v2.png")[0][0] == RUN_PATH


@pytest.mark.parametrize(
    ("url", "run"),
    (
        pytest.param(
            "https://cdn.test/personB-v2.png", INTERLEAVED_RUN, id="new-image-interleaved"
        ),
        pytest.param(
            SPARE, changed(INTERLEAVED_RUN, "</icrun>", SPARE_LAST), id="later-image-interleaved"
        ),
        pytest.param(SPARE, changed(RUN, "</icrun>", SPARE_LAST), id="image-after-every-use"),
    ),
)
def test_switching_a_choice_keeps_it_after_the_image_it_uses(url: str, run: str) -> None:
    ((path, written),) = _choose("personB", url, FILM, run)

    assert path == RUN_PATH and checked(FILM, written).image_url("personB.image") == url


def test_choosing_a_cleared_view_in_the_middle_again_restores_the_project_file() -> None:
    mid = _choose("view05", None)

    assert _choose("view05", GENERATED["view05"], mid[1][1], mid[0][1])[0] == (FILM_PATH, FILM)


def test_a_half_written_choice_still_passes_and_blocks_its_group_until_it_is_repeated() -> None:
    half = checked(FILM, RUN_NO_VIEW04)

    assert missing_references(half, "video02") == ("镜头 1",)
    assert choose_image(half, FILM, RUN_NO_VIEW04, "view04", VIEW04)[0][0] == RUN_PATH
    assert choose_image(half, FILM, RUN_NO_VIEW04, "view04", None) == [(FILM_PATH, FILM_NO_VIEW04)]


@pytest.mark.parametrize(
    ("node", "url", "project", "run"),
    (
        pytest.param("view04", VIEW04_V2, FILM, PAIRED_USE, id="switch-a-paired-use"),
        pytest.param("view04", None, FILM, PAIRED_USE, id="clear-a-paired-use"),
        pytest.param("view03", None, PAIRED_REFERENCE, RUN, id="clear-a-paired-reference"),
    ),
)
def test_a_choice_written_as_a_tag_pair_is_rewritten_like_a_self_closing_one(
    node: str, url: str | None, project: str, run: str
) -> None:
    assert _choose(node, url, project, run) == _choose(node, url)


def test_a_view_chosen_between_two_references_on_one_line_goes_between_them() -> None:
    one_line = changed(
        FILM_NO_VIEW04,
        "<seedance:Reference image={scene.image}/>\n    <seedance:Reference image={view05.image}/>",
        "<seedance:Reference image={scene.image}/><seedance:Reference image={view05.image}/>",
    )

    chosen = dict(_choose("view04", VIEW04, one_line, RUN_NO_VIEW04))

    assert [
        (f.node, f.number) for f in groups(chosen[FILM_PATH], chosen[RUN_PATH])[1].frames[5:]
    ] == [
        ("scene", 6),
        ("view04", 7),
        ("view05", 8),
        ("view06", 9),
        ("view01", None),
        ("personB", None),
    ]


@pytest.mark.parametrize(
    "url",
    (
        pytest.param(GENERATED["view06"], id="registered-image"),
        pytest.param("https://cdn.test/view06-v2.png", id="new-image"),
    ),
)
def test_a_choice_in_a_run_file_closed_on_its_last_line_is_added_after_everything(
    url: str,
) -> None:
    images_only = "".join(line for line in RUN.splitlines(keepends=True) if "<use " not in line)
    closed_on_last_line = changed(images_only, "/>\n\n</icrun>", "/></icrun>")

    ((path, run),) = _choose("view06", url, FILM, closed_on_last_line)

    film = checked(FILM, run)
    assert path == RUN_PATH and film.image_url("view06.image") == url
    assert film.run is not None and film.run.root.children[-1].tag == "use"


def test_choosing_a_view_past_the_prompt_limit_is_refused() -> None:
    length = len(groups(FILM_NO_VIEW04, RUN_NO_VIEW04)[1].prompt)
    model = '<text:Value id="video02ModelA">'
    long = changed(FILM_NO_VIEW04, model, model + "补" * (MAX_PROMPT_CHARS - 2 - length))

    with pytest.raises(FilmEditRejected, match=str(MAX_PROMPT_CHARS)):
        _choose("view04", VIEW04, long, RUN_NO_VIEW04)


def test_choosing_a_view_past_the_reference_limit_is_refused() -> None:
    extras = range(9, VIDEO_MAX_REFERENCES + 1)
    last = "    <seedance:Reference image={view06.image}/>\n"
    full = changed(
        changed(
            changed(
                FILM_NO_VIEW04,
                '  <media:Image id="shoeSolePhoto"',
                "".join(
                    f'  <media:Image id="extra{n}" src="https://cdn.test/uploads/extra{n}.jpg"/>\n'
                    for n in extras
                )
                + '  <media:Image id="shoeSolePhoto"',
            ),
            last,
            last + "".join(f"    <seedance:Reference image={{extra{n}}}/>\n" for n in extras),
        ),
        '<text:Value id="video02Setting">纽约红砖街区参考 @Image6。',
        f'<text:Value id="video02Setting">纽约红砖街区参考 @Image6，'
        f"另见 {'、'.join(f'@Image{n}' for n in extras)}。",
    )

    with pytest.raises(FilmEditRejected, match=str(VIDEO_MAX_REFERENCES)):
        _choose("view04", VIEW04, full, RUN_NO_VIEW04)


@pytest.mark.parametrize(
    ("img", "url", "proj", "run"),
    (
        pytest.param(
            "personB",
            GENERATED["scene"],
            FILM_NO_VIEW04,
            RUN_NO_VIEW04,
            id="listed-generated-image",
        ),
        pytest.param(
            "shoeFrontPhoto",
            PHOTOS["shoeSidePhoto"],
            FILM_NO_VIEW04,
            RUN_NO_VIEW04,
            id="listed-given-photo",
        ),
        pytest.param(
            "view04",
            GENERATED["scene"],
            FILM_NO_VIEW04,
            RUN_NO_VIEW04,
            id="listed-image-for-a-first-view",
        ),
        pytest.param("shoeFrontPhoto", None, FILM, RUN, id="given-photo-cannot-clear"),
        pytest.param("capture", "https://cdn.test/x.png", FILM, RUN, id="non-image-node"),
        pytest.param("没有这个", "https://cdn.test/x.png", FILM, RUN, id="missing-node"),
        pytest.param(
            "view04",
            VIEW04,
            FILM_NO_VIEW04.replace("她说：{stride} 音效", "她说：{stride}<!-- 待定 --> 音效"),
            RUN_NO_VIEW04,
            id="view-shot-with-a-comment",
        ),
    ),
)
def test_a_choice_that_does_not_fit_the_image_is_refused(
    img: str, url: str | None, proj: str, run: str
) -> None:
    with pytest.raises(FilmEditRejected):
        _choose(img, url, proj, run)


def test_nothing_is_written_when_the_aspect_ratio_is_already_the_one_in_the_file() -> None:
    assert set_aspect_ratio(checked(), FILM, "16:9") is None


def test_the_aspect_ratio_is_rewritten_on_every_video_and_view_and_nowhere_else() -> None:
    updated = set_aspect_ratio(checked(), FILM, "9:16")

    assert updated is not None and len(changed_lines(FILM, updated)) == 16
    made = groups(updated, RUN)
    aspects = {f.node: f.aspect_ratio for g in made for f in g.frames}
    assert {g.aspect_ratio for g in made} == {"9:16"} and {
        v: aspects[v] for v in VIEWS
    } == dict.fromkeys(VIEWS, "9:16")
    assert (aspects["scene"], aspects["personB"]) == ("16:9", "3:4")


def test_the_aspect_ratio_keeps_the_quotes_it_was_written_with() -> None:
    quoted = FILM.replace('"15" aspect-ratio="16:9"', "\"15\" aspect-ratio='16:9'")

    q_up = set_aspect_ratio(checked(quoted), quoted, "1:1")

    assert (
        q_up is not None
        and "duration=\"15\" aspect-ratio='1:1'>" in q_up
        and 'duration="18" aspect-ratio="1:1">' in q_up
    )


def test_a_view_that_is_a_given_photo_has_no_aspect_ratio_to_change() -> None:
    street = '  <media:Image id="streetPhoto" src="https://preview.invalid/uploads/street.jpg"/>\n'
    pview = FILM_NO_VIEW04.replace("view={view04.image}", "view={streetPhoto}").replace(
        '  <media:Image id="shoeSolePhoto"', f'{street}  <media:Image id="shoeSolePhoto"', 1
    )

    pv_up = set_aspect_ratio(checked(pview, RUN_NO_VIEW04), pview, "4:3")

    assert (
        pv_up is not None
        and street in pv_up
        and {g.aspect_ratio for g in groups(pv_up, RUN_NO_VIEW04)} == {"4:3"}
    )


@pytest.mark.parametrize("bad", ("2:3", "3:2", "adaptive", pytest.param("", id="empty")))
def test_an_aspect_ratio_videos_cannot_take_is_refused(bad: str) -> None:
    with pytest.raises(FilmEditRejected, match="画幅"):
        set_aspect_ratio(checked(), FILM, bad)
