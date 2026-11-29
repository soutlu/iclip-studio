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
from iclip_video.shot_prompt import OUTPUT_CONSTRAINT, PROMPT_OPENING, SHOTS_HEADING, format_seconds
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


def test_group_frames_prompts_settings_shots_and_missing_labels() -> None:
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
    assert made.prompt == golden_prompt("both", "video01")
    assert groups(project_of("no-view04"), run_of("no-view04"))[1].prompt == golden_prompt(
        "no-view04", "video02"
    )

    by_node = {f.node: f for f in made.frames}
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
    op = made.shots[0]
    assert (op.target, op.start, op.end, op.view) == ("shot:video01Shots:1", 0.0, 6.0, "view01")
    assert [(ln.target, ln.role, ln.text) for ln in op.lines] == [
        ("line:hook", "模特A", "这一双，走起来很轻。"),
        ("line:reply", "模特B", "鞋底是软的吗？"),
    ]

    no_p = first(project_of("no-personB"), run_of("no-personB"))
    assert no_p.prompt == golden_prompt("both", "video01")
    assert [(f.node, f.number, f.url) for f in no_p.frames[:4]] == [
        ("modelAPortraitPhoto", 1, PHOTOS["modelAPortraitPhoto"]),
        ("modelAFullBodyPhoto", 2, PHOTOS["modelAFullBodyPhoto"]),
        ("personB", 3, None),
        ("shoeSidePhoto", 4, PHOTOS["shoeSidePhoto"]),
    ]
    np_map = {f.node: f for f in no_p.frames}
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

    _, no_v4 = groups(FILM_NO_VIEW04, RUN_NO_VIEW04)
    assert [(f.node, f.number, f.url) for f in no_v4.frames[5:]] == [
        ("scene", 6, GENERATED["scene"]),
        ("view05", 7, GENERATED["view05"]),
        ("view06", 8, GENERATED["view06"]),
        ("view04", None, None),
    ]
    clr5 = dict(_choose("view05", None, FILM_NO_VIEW04, RUN_NO_VIEW04))
    assert [(f.node, f.number) for f in groups(clr5[FILM_PATH], clr5[RUN_PATH])[1].frames[5:]] == [
        ("scene", 6),
        ("view06", 7),
        ("view04", None),
        ("view05", None),
    ]

    no_v1 = checked(FILM, RUN.replace(USE_VIEW01, ""))
    assert (missing_references(no_v1, "video01"), missing_references(no_v1, "view02")) == (
        ("镜头 1",),
        ("镜头 1",),
    )
    assert (missing_references(no_v1, "view04"), missing_references(no_v1, "video02")) == (
        ("第 1 组镜头 1",),
        (),
    )
    bare = first(FILM, None)
    assert (
        all(f.missing == () for f in bare.frames if f.kind == "photo")
        and [f.url for f in bare.frames if f.kind == "generated"] == [None] * 5
    )


def test_choose_image_and_set_aspect_ratio_transitions_and_guards() -> None:
    ((p, created),) = _choose("personB", GENERATED["personB"], run=None)
    assert p == RUN_PATH and checked(FILM, created).selected == {"personB": "personB-1"}

    special, no_p_run = 'https://cdn.test/person & "x".png', run_of("no-personB")
    ((_, reg),) = _choose("personB", special, run=no_p_run)
    assert checked(FILM, reg).image_url("personB.image") == special and "&amp; &quot;x&quot;" in reg
    ((_, reused),) = _choose("personB", GENERATED["view04"])
    assert '+  <use output="personB.image" image={view04-v1}/>' in changed_lines(RUN, reused)

    ((_, cleared),) = _choose("personB", None)
    assert (
        cleared == no_p_run
        and checked(FILM, cleared).registered["personB-v1"] == GENERATED["personB"]
    )
    assert (
        _choose("personB", GENERATED["personB"]) == []
        and _choose("personB", None, run=no_p_run) == []
        and _choose("shoeFrontPhoto", SHOE_FRONT) == []
    )

    new_shoe = "https://cdn.test/new-shoe.jpg?size=2&crop=1"
    ((sp, new_film),) = _choose("shoeFrontPhoto", new_shoe)
    assert sp == FILM_PATH and checked(new_film).image_url("shoeFrontPhoto") == new_shoe

    changes = _choose("view04", VIEW04, FILM_NO_VIEW04, RUN_NO_VIEW04)
    assert [path for path, _ in changes] == [FILM_PATH, RUN_PATH] and changes[0][1] == FILM
    assert _choose("view04", None) == [(RUN_PATH, RUN_NO_VIEW04), (FILM_PATH, FILM_NO_VIEW04)]
    assert _choose("view04", "https://cdn.test/view04-v2.png")[0][0] == RUN_PATH

    mid = _choose("view05", None)
    assert _choose("view05", GENERATED["view05"], mid[1][1], mid[0][1])[0] == (FILM_PATH, FILM)

    half = checked(FILM, RUN_NO_VIEW04)
    assert missing_references(half, "video02") == ("镜头 1",)
    assert choose_image(half, FILM, RUN_NO_VIEW04, "view04", VIEW04)[0][0] == RUN_PATH
    assert choose_image(half, FILM, RUN_NO_VIEW04, "view04", None) == [(FILM_PATH, FILM_NO_VIEW04)]

    for img, url, proj, run in (
        ("personB", GENERATED["scene"], FILM_NO_VIEW04, RUN_NO_VIEW04),
        ("shoeFrontPhoto", PHOTOS["shoeSidePhoto"], FILM_NO_VIEW04, RUN_NO_VIEW04),
        ("view04", GENERATED["scene"], FILM_NO_VIEW04, RUN_NO_VIEW04),
        ("shoeFrontPhoto", None, FILM, RUN),
        ("capture", "https://cdn.test/x.png", FILM, RUN),
        ("没有这个", "https://cdn.test/x.png", FILM, RUN),
        (
            "view04",
            VIEW04,
            FILM_NO_VIEW04.replace("她说：{stride} 音效", "她说：{stride}<!-- 待定 --> 音效"),
            RUN_NO_VIEW04,
        ),
    ):
        with pytest.raises(FilmEditRejected):
            _choose(img, url, proj, run)

    assert set_aspect_ratio(checked(), FILM, "16:9") is None
    updated = set_aspect_ratio(checked(), FILM, "9:16")
    assert updated is not None and len(changed_lines(FILM, updated)) == 16
    made = groups(updated, RUN)
    aspects = {f.node: f.aspect_ratio for g in made for f in g.frames}
    assert {g.aspect_ratio for g in made} == {"9:16"} and {
        v: aspects[v] for v in VIEWS
    } == dict.fromkeys(VIEWS, "9:16")
    assert (aspects["scene"], aspects["personB"]) == ("16:9", "3:4")

    quoted = FILM.replace('"15" aspect-ratio="16:9"', "\"15\" aspect-ratio='16:9'")
    q_up = set_aspect_ratio(checked(quoted), quoted, "1:1")
    assert (
        q_up is not None
        and "duration=\"15\" aspect-ratio='1:1'>" in q_up
        and 'duration="18" aspect-ratio="1:1">' in q_up
    )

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

    for bad in ("2:3", "3:2", "adaptive", ""):
        with pytest.raises(FilmEditRejected, match="画幅"):
            set_aspect_ratio(checked(), FILM, bad)
