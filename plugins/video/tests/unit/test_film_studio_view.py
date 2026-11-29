from __future__ import annotations

import pytest

from iclip_video.film_view import FilmGroup, FilmPromptImage, FilmPromptText
from iclip_video.iclip_studio.film.film import FILM_PATH, RUN_PATH
from iclip_video.iclip_studio.film.prompts import render_video
from iclip_video.iclip_studio.film.studio import (
    FilmEditRejected,
    choose_image,
    film_groups,
    missing_references,
    set_aspect_ratio,
)
from iclip_video.shot_prompt import (
    OUTPUT_CONSTRAINT,
    PROMPT_OPENING,
    SHOTS_HEADING,
    format_seconds,
)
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
    changed_lines,
    checked,
    project_of,
    run_of,
)

USE_VIEW01 = '  <use output="view01.image" image={view01-v1}/>\n'
VIEWS = ("view01", "view02", "view03", "view04", "view05", "view06")


def groups(project: str = FILM, run: str | None = RUN) -> tuple[FilmGroup, ...]:
    return film_groups(checked(project, run), project)


def first(project: str = FILM, run: str | None = RUN) -> FilmGroup:
    return groups(project, run)[0]


def frames(made: FilmGroup) -> list[tuple[str, str, str, int | None, str | None]]:
    return [
        (frame.node, frame.label, frame.kind, frame.number, frame.aspect_ratio)
        for frame in made.frames
    ]


def golden_prompt(state: str, video: str) -> str:
    shot = EXPECTED["states"][state][video]["shot"]
    lines = [
        f"{format_seconds(start)}–{format_seconds(end)}秒 {cut['prompt']}"
        for cut in shot["timeline"]
        for start, end in [cut["timestamps"]]
    ]
    return "\n".join(
        [
            PROMPT_OPENING,
            "",
            shot["global_settings"],
            "",
            SHOTS_HEADING,
            *lines,
            OUTPUT_CONSTRAINT,
        ]
    )


def test_a_group_lists_its_reference_list_as_it_is_numbered_by_position() -> None:
    film = checked()
    made, later = film_groups(film, FILM)

    assert frames(made) == [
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
    assert [frame.url for frame in made.frames] == list(
        render_video(film, film.project.nodes["video01"]).image_urls
    )
    assert (made.index, made.video, made.model, made.seconds, made.aspect_ratio) == (
        1,
        "video01",
        "mmt-seedance-2-5",
        18,
        "16:9",
    )
    assert (later.index, later.video, later.seconds) == (2, "video02", 15)


@pytest.mark.parametrize(
    ("state", "video"),
    [
        pytest.param("both", "video01", id="both-video01"),
        pytest.param("no-view04", "video02", id="no-view04-video02"),
    ],
)
def test_a_group_carries_the_prompt_it_sends(state: str, video: str) -> None:
    made = {group.video: group for group in groups(project_of(state), run_of(state))}

    assert made[video].prompt == golden_prompt(state, video)


def test_a_group_that_cannot_be_sent_still_shows_its_prompt_with_the_number_in_place() -> None:
    made = first(project_of("no-personB"), run_of("no-personB"))

    assert made.prompt == golden_prompt("both", "video01")


def test_an_image_without_a_picture_keeps_its_number_and_has_no_url() -> None:
    made = first(project_of("no-personB"), run_of("no-personB"))

    assert [(frame.node, frame.number, frame.url) for frame in made.frames[:4]] == [
        ("modelAPortraitPhoto", 1, PHOTOS["modelAPortraitPhoto"]),
        ("modelAFullBodyPhoto", 2, PHOTOS["modelAFullBodyPhoto"]),
        ("personB", 3, None),
        ("shoeSidePhoto", 4, PHOTOS["shoeSidePhoto"]),
    ]


def test_a_view_that_is_not_chosen_follows_the_list_without_a_number() -> None:
    _, later = groups(FILM_NO_VIEW04, RUN_NO_VIEW04)

    assert [(frame.node, frame.label, frame.number, frame.url) for frame in later.frames[5:]] == [
        ("scene", "scene", 6, GENERATED["scene"]),
        ("view05", "镜头 2", 7, GENERATED["view05"]),
        ("view06", "镜头 3", 8, GENERATED["view06"]),
        ("view04", "镜头 1", None, None),
    ]
    view04 = later.frames[-1]
    assert view04.kind == "generated" and view04.prompt is not None and view04.missing == ()


def test_views_not_chosen_follow_the_list_in_shot_order() -> None:
    film = checked(FILM_NO_VIEW04, RUN_NO_VIEW04)
    written = dict(choose_image(film, FILM_NO_VIEW04, RUN_NO_VIEW04, "view05", None))
    _, later = groups(written[FILM_PATH], written[RUN_PATH])

    assert [(frame.node, frame.number) for frame in later.frames[5:]] == [
        ("scene", 6),
        ("view06", 7),
        ("view04", None),
        ("view05", None),
    ]


def test_a_generated_image_carries_its_prompt_with_the_references_in_place() -> None:
    film = checked()
    made = film_groups(film, FILM)[0]
    by_node = {frame.node: frame for frame in made.frames}

    runs = by_node["view02"].prompt
    assert runs is not None
    images = [run for run in runs if isinstance(run, FilmPromptImage)]
    assert [(run.node, run.label) for run in images] == [
        ("modelAFullBodyPhoto", "modelAFullBodyPhoto"),
        ("shoeSidePhoto", "shoeSidePhoto"),
        ("shoeSolePhoto", "shoeSolePhoto"),
        ("scene", "scene"),
        ("view01", "镜头 1"),
    ]
    assert [run.url for run in images] == EXPECTED["images"]["view02"]["input_str_list"]
    assert [run.number for run in images] == [1, 2, 3, 4, 5]
    joined = "".join(
        run.text if isinstance(run, FilmPromptText) else f"@Image{run.number}" for run in runs
    )
    assert joined == EXPECTED["images"]["view02"]["prompt"]
    assert by_node["shoeFrontPhoto"].prompt is None


def test_a_reference_without_a_picture_is_split_out_without_a_url_and_named_as_missing() -> None:
    made = first(project_of("no-personB"), run_of("no-personB"))
    by_node = {frame.node: frame for frame in made.frames}

    runs = by_node["view01"].prompt
    assert runs is not None
    assert [
        (run.node, run.number, run.url is None) for run in runs if isinstance(run, FilmPromptImage)
    ] == [
        ("modelAPortraitPhoto", 1, False),
        ("modelAFullBodyPhoto", 2, False),
        ("personB", 3, True),
        ("shoeSidePhoto", 4, False),
        ("shoeFrontPhoto", 5, False),
        ("scene", 6, False),
    ]
    assert "@Image" not in "".join(run.text for run in runs if isinstance(run, FilmPromptText))
    assert {node: frame.missing for node, frame in by_node.items()} == {
        **{node: () for node in by_node},
        "view01": ("personB",),
        "view03": ("personB",),
    }


def test_missing_views_are_named_by_the_group_that_asks() -> None:
    project, run = FILM, RUN.replace(USE_VIEW01, "")
    made, later = groups(project, run)
    film = checked(project, run)

    assert {frame.node: frame.missing for frame in made.frames}["view02"] == ("镜头 1",)
    assert {frame.node: frame.missing for frame in later.frames}["view04"] == ("第 1 组镜头 1",)
    assert missing_references(film, "video01") == ("镜头 1",)
    assert missing_references(film, "view02") == ("镜头 1",)
    assert missing_references(film, "view04") == ("第 1 组镜头 1",)
    assert missing_references(film, "video02") == ()


def test_given_photos_are_never_missing() -> None:
    made = first(FILM, None)

    assert {frame.node: frame.missing for frame in made.frames if frame.kind == "photo"} == (
        dict.fromkeys(PHOTOS, ())
    )
    assert [frame.url for frame in made.frames if frame.kind == "generated"] == [None] * 5


def test_settings_follow_the_video_prompt_and_are_named_by_the_slot() -> None:
    made, later = groups()

    assert [
        (item.kind, item.target, item.label, item.images, item.shared) for item in made.settings
    ] == [
        ("shooting", "value:videoCapture", "拍摄与剪辑", (), True),
        ("element", "value:video01ModelA", "人物", (), False),
        ("element", "value:video01ModelB", "人物", (), False),
        ("element", "value:video01Shoe", "产品", (), False),
        ("element", "value:video01Setting", "场景", (), False),
        ("voice", "value:模特A声音", "声音", (), True),
        ("voice", "value:模特B声音", "声音", (), False),
    ]
    assert [item.text for item in made.settings] == [
        "摄影：手机拍摄，手持跟拍；景别以中景和脚部特写为主。\n"
        "剪辑：全片硬切，在迈步的动作点上剪。\n"
        "影调：清晨自然光，低对比，不做风格化调色。",
        "模特A，长相和发型参考 @Image1，身材和服装参考 @Image2。",
        "模特B，长相、发型和服装参考 @Image3。",
        "SOLE_STRETCHY 鞋款，外观参考 @Image4（侧面）、@Image5（鞋头）、@Image6（鞋底）。",
        "纽约红砖街区参考 @Image7。",
        "模特A：年轻女声，语气轻快，像随口跟朋友分享。",
        "模特B：略低的女声，带点好奇。",
    ]
    assert [item.label for item in later.settings] == ["拍摄与剪辑", "人物", "产品", "场景", "声音"]


def test_shots_carry_their_lines_with_the_speaker_from_the_script() -> None:
    made = first()

    opening = made.shots[0]
    assert (opening.target, opening.start, opening.end, opening.view) == (
        "shot:video01Shots:1",
        0.0,
        6.0,
        "view01",
    )
    assert opening.parts == (
        "参考@Image8，中景，平视，手持跟拍。模特A和模特B在红砖街区的人行道上并肩走向镜头。"
        "模特A低头看鞋说：",
        " 模特B侧头问：",
        " 音效：两人的脚步声与街道环境声。",
    )
    assert [(line.target, line.role, line.text) for line in opening.lines] == [
        ("line:hook", "模特A", "这一双，走起来很轻。"),
        ("line:reply", "模特B", "鞋底是软的吗？"),
    ]


def test_choosing_an_image_for_a_generated_node_registers_and_selects_it() -> None:
    url = 'https://cdn.test/person & "x".png'
    run = run_of("no-personB")

    ((path, content),) = choose_image(checked(FILM, run), FILM, run, "personB", url)

    assert path == RUN_PATH
    assert changed_lines(run, content) == [
        '+  <media:Image id="personB-1" src="https://cdn.test/person &amp; &quot;x&quot;.png"/>',
        '+  <use output="personB.image" image={personB-1}/>',
    ]
    assert checked(FILM, content).image_url("personB.image") == url


def test_an_image_already_registered_is_reused() -> None:
    ((_, content),) = choose_image(checked(), FILM, RUN, "personB", GENERATED["view04"])

    assert changed_lines(RUN, content) == [
        '-  <use output="personB.image" image={personB-v1}/>',
        '+  <use output="personB.image" image={view04-v1}/>',
    ]


@pytest.mark.parametrize(
    ("image", "url"),
    [
        pytest.param("personB", GENERATED["scene"], id="生成的图"),
        pytest.param("shoeFrontPhoto", PHOTOS["shoeSidePhoto"], id="用户给的图"),
        pytest.param("view04", GENERATED["scene"], id="首次选用的机位图"),
    ],
)
def test_choosing_an_address_already_listed_beside_the_image_is_refused(
    image: str, url: str
) -> None:
    with pytest.raises(FilmEditRejected):
        choose_image(
            checked(FILM_NO_VIEW04, RUN_NO_VIEW04), FILM_NO_VIEW04, RUN_NO_VIEW04, image, url
        )


def test_clearing_a_choice_removes_its_use_and_leaves_the_image_empty() -> None:
    ((path, content),) = choose_image(checked(), FILM, RUN, "personB", None)

    assert path == RUN_PATH
    assert content == run_of("no-personB")
    film = checked(FILM, content)
    assert film.image_url("personB.image") is None
    assert film.registered["personB-v1"] == GENERATED["personB"]


def test_nothing_is_written_when_the_image_is_already_the_one_in_use() -> None:
    film = checked()
    unchosen = run_of("no-personB")

    assert choose_image(film, FILM, RUN, "personB", GENERATED["personB"]) == []
    assert choose_image(checked(FILM, unchosen), FILM, unchosen, "personB", None) == []
    assert choose_image(film, FILM, RUN, "shoeFrontPhoto", SHOE_FRONT) == []


def test_the_first_choice_creates_the_run_file() -> None:
    ((path, content),) = choose_image(
        checked(FILM, None), FILM, None, "personB", GENERATED["personB"]
    )

    assert path == RUN_PATH
    film = checked(FILM, content)
    assert film.selected == {"personB": "personB-1"}
    assert film.image_url("personB.image") == GENERATED["personB"]


def test_a_given_photo_gets_its_new_address_in_the_project_file() -> None:
    url = "https://cdn.test/new-shoe.jpg?size=2&crop=1"

    ((path, content),) = choose_image(checked(), FILM, RUN, "shoeFrontPhoto", url)

    assert path == FILM_PATH
    assert changed_lines(FILM, content)[1] == (
        '+  <media:Image id="shoeFrontPhoto" src="https://cdn.test/new-shoe.jpg?size=2&amp;crop=1"/>'
    )
    assert checked(content).image_url("shoeFrontPhoto") == url


@pytest.mark.parametrize(
    ("image", "url"),
    [
        pytest.param("shoeFrontPhoto", None, id="given-photo-cannot-clear"),
        pytest.param("capture", "https://cdn.test/x.png", id="non-image-node"),
        pytest.param("没有这个", "https://cdn.test/x.png", id="missing-node"),
    ],
)
def test_a_choice_that_does_not_fit_the_image_is_refused(image: str, url: str | None) -> None:
    with pytest.raises(FilmEditRejected):
        choose_image(checked(), FILM, RUN, image, url)


def test_choosing_a_view_for_the_first_time_writes_it_into_its_group() -> None:
    film = checked(FILM_NO_VIEW04, RUN_NO_VIEW04)

    changes = choose_image(film, FILM_NO_VIEW04, RUN_NO_VIEW04, "view04", VIEW04)

    assert [path for path, _ in changes] == [FILM_PATH, RUN_PATH]
    project, run = (content for _, content in changes)
    assert project == FILM
    assert checked(project, run).image_url("view04.image") == VIEW04


def test_clearing_a_view_takes_it_out_of_its_group() -> None:
    changes = choose_image(checked(), FILM, RUN, "view04", None)

    assert changes == [(RUN_PATH, RUN_NO_VIEW04), (FILM_PATH, FILM_NO_VIEW04)]


def test_switching_a_view_to_another_version_only_writes_the_run_file() -> None:
    ((path, content),) = choose_image(
        checked(), FILM, RUN, "view04", "https://cdn.test/view04-v2.png"
    )

    assert path == RUN_PATH
    assert changed_lines(RUN, content)[-2:] == [
        '-  <use output="view04.image" image={view04-v1}/>',
        '+  <use output="view04.image" image={view04-1}/>',
    ]


def test_a_view_in_the_middle_moves_the_later_numbers() -> None:
    expected = (
        FILM.replace("    <seedance:Reference image={view05.image}/>\n", "")
        .replace(">参考@Image8，硬切，中景，手持跟拍。", ">硬切，中景，手持跟拍。")
        .replace(">参考@Image9，硬切，全景", ">参考@Image8，硬切，全景")
    )
    without = RUN.replace('  <use output="view05.image" image={view05-v1}/>\n', "")

    cleared = choose_image(checked(), FILM, RUN, "view05", None)
    chosen = choose_image(
        checked(expected, without), expected, without, "view05", GENERATED["view05"]
    )

    assert cleared == [(RUN_PATH, without), (FILM_PATH, expected)]
    assert chosen[0] == (FILM_PATH, FILM)


def test_a_half_written_choice_still_passes_and_blocks_its_group_until_it_is_repeated() -> None:
    film = checked(FILM, RUN_NO_VIEW04)

    assert missing_references(film, "video02") == ("镜头 1",)
    assert choose_image(film, FILM, RUN_NO_VIEW04, "view04", VIEW04)[0][0] == RUN_PATH
    assert choose_image(film, FILM, RUN_NO_VIEW04, "view04", None) == [(FILM_PATH, FILM_NO_VIEW04)]


def test_a_view_whose_shot_cannot_be_rewritten_in_place_is_refused() -> None:
    project = FILM_NO_VIEW04.replace("她说：{stride} 音效", "她说：{stride}<!-- 待定 --> 音效")

    with pytest.raises(FilmEditRejected):
        choose_image(checked(project, RUN_NO_VIEW04), project, RUN_NO_VIEW04, "view04", VIEW04)


def test_the_aspect_ratio_is_rewritten_on_every_video_and_view_and_nowhere_else() -> None:
    expected = FILM
    openings = [
        *(f'duration="{seconds}" aspect-ratio=' for seconds in (18, 15)),
        *(f'<gpt:Image id="{view}" prompt={{{view}Prompt}} aspect-ratio=' for view in VIEWS),
    ]
    for opening in openings:
        expected = expected.replace(f'{opening}"16:9"', f'{opening}"9:16"')

    updated = set_aspect_ratio(checked(), FILM, "9:16")

    assert updated == expected
    assert len(changed_lines(FILM, expected)) == 16
    made = groups(expected, RUN)
    assert {group.aspect_ratio for group in made} == {"9:16"}
    aspects = {frame.node: frame.aspect_ratio for group in made for frame in group.frames}
    assert {view: aspects[view] for view in VIEWS} == dict.fromkeys(VIEWS, "9:16")
    assert (aspects["scene"], aspects["personB"]) == ("16:9", "3:4")


def test_the_aspect_ratio_keeps_the_quotes_it_was_written_with() -> None:
    project = FILM.replace('"15" aspect-ratio="16:9"', "\"15\" aspect-ratio='16:9'")

    updated = set_aspect_ratio(checked(project), project, "1:1")

    assert updated is not None
    assert "duration=\"15\" aspect-ratio='1:1'>" in updated
    assert 'duration="18" aspect-ratio="1:1">' in updated


def test_a_view_that_is_a_given_photo_has_no_aspect_ratio_to_change() -> None:
    street = '  <media:Image id="streetPhoto" src="https://preview.invalid/uploads/street.jpg"/>\n'
    project = FILM_NO_VIEW04.replace("view={view04.image}", "view={streetPhoto}").replace(
        '  <media:Image id="shoeSolePhoto"', f'{street}  <media:Image id="shoeSolePhoto"', 1
    )

    updated = set_aspect_ratio(checked(project, RUN_NO_VIEW04), project, "4:3")

    assert updated is not None
    assert street in updated
    assert {group.aspect_ratio for group in groups(updated, RUN_NO_VIEW04)} == {"4:3"}


def test_nothing_is_written_when_the_aspect_ratio_is_already_the_one_in_the_file() -> None:
    assert set_aspect_ratio(checked(), FILM, "16:9") is None


@pytest.mark.parametrize("aspect", ["2:3", "3:2", "adaptive", ""])
def test_an_aspect_ratio_videos_cannot_take_is_refused(aspect: str) -> None:
    with pytest.raises(FilmEditRejected, match="画幅"):
        set_aspect_ratio(checked(), FILM, aspect)
