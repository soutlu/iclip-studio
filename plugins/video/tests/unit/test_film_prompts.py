from __future__ import annotations

import pytest

from iclip_video.iclip_studio.film.checks import check_run_content
from iclip_video.iclip_studio.film.film import Film
from iclip_video.iclip_studio.film.markup import parse
from iclip_video.iclip_studio.film.packages import GPT_IMAGE_ASPECTS, VIDEO_ASPECTS
from iclip_video.iclip_studio.film.prompts import render_picture, render_video, video_row
from tests.helpers.film import (
    EXPECTED,
    GENERATED,
    IMAGE_NODES,
    RUN,
    STATES,
    changed,
    checked,
    problems,
    project_of,
    run_of,
)

USE_PERSON = '<use output="personB.image" image={personB-v1}/>'
BLOCKED_IMAGES = {"no-personB": ("view01", "view03"), "none": ("view01", "view03")}


def test_each_tag_knows_where_it_and_its_text_sit_in_the_source() -> None:
    source = (
        '<?icml using="x"?>\n<icml>\n'
        '  <text:Value id="短发女生" ref={名字}>东亚女性 &amp; 鞋</text:Value>\n'
        "  <a:Set a={b}/>\n"
        '  <script id="台词">\n    <lighter><短发女生>Light &amp; <b>fast</lighter>\n  </script>\n'
        "</icml>"
    )
    _, root = parse(source, using="x")
    value, setter, script = root.children

    assert value.opening is not None and setter.opening is not None
    assert source[slice(*value.opening)] == '<text:Value id="短发女生" ref={名字}>'
    assert value.inner is not None and source[slice(*value.inner)] == "东亚女性 &amp; 鞋"
    assert source[slice(*setter.opening)] == "<a:Set a={b}/>"
    assert setter.inner is None
    assert script.children == []
    assert script.inner is not None
    raw = "\n    <lighter><短发女生>Light &amp; <b>fast</lighter>\n  "
    assert source[slice(*script.inner)] == raw
    assert "".join(part for part in script.parts if isinstance(part, str)) == raw


RUN_FAULTS = [
    pytest.param(
        'output="personB.image"',
        'output="personC.image"',
        "film.icml 里没有叫 personC 的生图节点",
        id="选用的节点不存在",
    ),
    pytest.param(
        'output="personB.image"',
        'output="shoeFrontPhoto"',
        "film.icml 里没有叫 shoeFrontPhoto 的生图节点",
        id="选用到用户给的图上",
    ),
    pytest.param(
        'output="personB.image"',
        'output="video01.video"',
        "film.icml 里没有叫 video01 的生图节点",
        id="选用到视频上",
    ),
    pytest.param(
        'output="personB.image"',
        'output="personB"',
        "film.icrun 第 15 行：output 要写 personB.image",
        id="选用没写 .image",
    ),
    pytest.param(
        "image={personB-v1}",
        "image={personB-v3}",
        "没有叫 personB-v3 的节点",
        id="引用的图没登记",
    ),
    pytest.param(
        "image={personB-v1}",
        f'image="{GENERATED["personB"]}"',
        "image 要写引用",
        id="选用里直接写了地址",
    ),
    pytest.param(
        USE_PERSON,
        USE_PERSON + "\n  " + USE_PERSON.replace("personB-v1", "scene-v1"),
        "personB 选用了两次",
        id="同一个节点选用两次",
    ),
    pytest.param('id="scene-v1"', 'id="personB-v1"', "名字 personB-v1 重复", id="登记名重复"),
    pytest.param(
        USE_PERSON,
        USE_PERSON.replace("personB-v1", "personB-v9")
        + f'\n  <media:Image id="personB-v9" src="{GENERATED["personB"]}"/>',
        "film.icrun 第 15 行：{personB-v9} 写在第 16 行，要挪到这里之前",
        id="先选用后登记",
    ),
    pytest.param('  <film source="./film.icml"/>\n', "", "第一个标签要写", id="缺 film 一行"),
    pytest.param(
        'source="./film.icml"', 'source="./other.icml"', "第一个标签要写", id="指到别的工程文件"
    ),
    pytest.param(
        "@iclip/run-markup@1",
        "@iclip/markup@1",
        "只认 @iclip/run-markup@1 的 <icrun>",
        id="文件头写成了工程文件的",
    ),
    pytest.param(
        '<import as="media" from="@iclip/media@1"/>',
        '<import as="media" from="@iclip/media@1"/><import as="gpt" from="@iclip/gpt-image@1"/>',
        "没有这个包：@iclip/gpt-image@1",
        id="引入了运行文件不能用的包",
    ),
    pytest.param(
        USE_PERSON, USE_PERSON.replace("/>", ' job="3f2a"/>'), "use 没有属性 job", id="没有的属性"
    ),
    pytest.param('<icrun version="1">', '<icrun version="2">', "根标签要写", id="版本不对"),
]


@pytest.mark.parametrize(("old", "new", "expected"), RUN_FAULTS)
def test_one_fault_in_the_run_file_is_reported(old: str, new: str, expected: str) -> None:
    found = problems(run=changed(RUN, old, new))

    assert any(expected in problem for problem in found), found
    assert all(problem.startswith("film.icrun") for problem in found)


def node_images(film: Film) -> dict[str, str | None]:
    return {
        node.attrs["id"]: film.image_url(f"{node.attrs['id']}.image") for node in film.image_nodes()
    }


def test_registered_images_that_are_not_selected_are_kept_as_alternatives() -> None:
    film = checked(run=changed(RUN, "  " + USE_PERSON + "\n", ""))

    assert film.registered["personB-v1"] == GENERATED["personB"]
    assert node_images(film) == {**GENERATED, "personB": None}


def test_without_a_run_file_no_generated_node_has_an_image() -> None:
    film = checked(run=None)

    assert node_images(film) == dict.fromkeys(IMAGE_NODES)


def test_a_node_uses_the_registered_image_selected_for_it() -> None:
    switched = checked(run=RUN.replace("image={personB-v1}", "image={view04-v1}"))

    assert checked().image_url("personB.image") == GENERATED["personB"]
    assert switched.image_url("personB.image") == GENERATED["view04"]


@pytest.mark.parametrize("state", STATES)
@pytest.mark.parametrize("node", IMAGE_NODES)
def test_each_image_is_assembled_exactly_as_the_example(state: str, node: str) -> None:
    film = checked(project_of(state), run_of(state))
    expected = EXPECTED["images"][node]

    picture = render_picture(film, film.project.nodes[node])

    assert picture.text == expected["prompt"]
    if node in BLOCKED_IMAGES.get(state, ()):
        assert picture.missing == ("personB",)
    else:
        assert picture.missing == ()
        assert list(picture.image_urls) == expected["input_str_list"]


SENT_VIDEOS = [
    pytest.param(state, video, id=f"{state}-{video}")
    for state in STATES
    for video in ("video01", "video02")
    if not EXPECTED["states"][state][video]["blocked"]
]


@pytest.mark.parametrize(("state", "video"), SENT_VIDEOS)
def test_each_video_is_assembled_exactly_as_the_example(state: str, video: str) -> None:
    expected = EXPECTED["states"][state][video]
    film = checked(project_of(state), run_of(state))

    group = render_video(film, film.project.nodes[video])

    assert group.missing == ()
    assert group.global_settings == expected["shot"]["global_settings"]
    assert [
        {"timestamps": list(cut.timestamps), "prompt": cut.prompt} for cut in group.timeline
    ] == expected["shot"]["timeline"]
    assert list(group.image_urls) == expected["images"]


@pytest.mark.parametrize("state", ["no-personB", "none"])
def test_a_video_whose_list_has_an_image_without_a_picture_cannot_be_sent(state: str) -> None:
    film = checked(project_of(state), run_of(state))

    group = render_video(film, film.project.nodes["video01"])

    assert list(group.missing) == EXPECTED["states"][state]["video01"]["missing"] == ["personB"]
    with pytest.raises(RuntimeError, match="personB"):
        _ = group.image_urls


def test_a_missing_reference_is_split_out_without_a_url_and_the_text_is_unchanged() -> None:
    film = checked(project_of("no-personB"), run_of("no-personB"))

    picture = render_picture(film, film.project.nodes["view01"])

    assert picture.text == EXPECTED["images"]["view01"]["prompt"]
    split = [(run.number, run.url is None) for run in picture.runs if not isinstance(run, str)]
    assert split == [(1, False), (2, False), (3, True), (4, False), (5, False), (6, False)]
    assert not any(isinstance(run, str) and "@Image" in run for run in picture.runs)


def test_a_video_request_copies_the_shot_times_and_the_list_as_it_is() -> None:
    film = checked()
    videos = film.project.find("ReferenceVideo")
    first, second = (video_row(film, video, index) for index, video in enumerate(videos, start=1))

    assert (first.index, first.seconds, second.index, second.seconds) == (1, 18, 2, 15)
    assert [item.timestamps for item in second.prompt.timeline] == [
        [0.0, 5.0],
        [5.0, 10.0],
        [10.0, 15.0],
    ]
    assert [item.image_indexes for item in first.prompt.timeline] == [[8], [9], [10]]
    assert first.image_urls == EXPECTED["states"]["both"]["video01"]["images"]


def test_every_video_aspect_ratio_is_one_the_image_package_can_write() -> None:
    assert set(VIDEO_ASPECTS) <= set(GPT_IMAGE_ASPECTS)


def test_saving_the_run_file_checks_that_file_alone() -> None:
    assert check_run_content(RUN) == []
    assert check_run_content(RUN.replace("personB.image", "不存在的节点.image")) == []
    assert check_run_content(RUN.replace("image={personB-v1}", "image={没登记}")) == [
        "film.icrun 第 15 行：没有叫 没登记 的节点"
    ]
