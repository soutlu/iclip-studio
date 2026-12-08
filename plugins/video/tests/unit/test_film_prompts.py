from __future__ import annotations

import pytest

from iclip_video.iclip_studio.film.checks import check_run_content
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
    line_of,
    problems,
    project_of,
    run_of,
)

USE_P = '<use output="personB.image" image={personB-v1}/>'
BLOCKED_IMAGES = {"no-personB": ("view01", "view03"), "none": ("view01", "view03")}
_STATE_VIDEOS = tuple((state, vid) for state in STATES for vid in ("video01", "video02"))


def test_each_tag_knows_where_it_and_its_text_sit_in_the_source() -> None:
    src = (
        '<?icml using="x"?>\n<icml>\n'
        '  <text:Value id="短发女生" ref={名字}>东亚女性 &amp; 鞋</text:Value>\n'
        "  <a:Set a={b}/>\n"
        '  <script id="台词">\n    <lighter><短发女生>Light &amp; <b>fast</lighter>\n  </script>\n</icml>'
    )
    _, root = parse(src, using="x")
    val, setter, script = root.children
    assert val.opening and src[slice(*val.opening)] == '<text:Value id="短发女生" ref={名字}>'
    assert val.inner and src[slice(*val.inner)] == "东亚女性 &amp; 鞋"
    assert (
        setter.opening and src[slice(*setter.opening)] == "<a:Set a={b}/>" and setter.inner is None
    )
    assert (
        script.children == []
        and script.inner
        and src[slice(*script.inner)]
        == "\n    <lighter><短发女生>Light &amp; <b>fast</lighter>\n  "
    )


def test_registered_images_that_are_not_selected_are_kept_as_alternatives() -> None:
    unselected = checked(run=changed(RUN, "  " + USE_P + "\n", ""))

    assert (
        unselected.registered["personB-v1"] == GENERATED["personB"]
        and unselected.image_url("personB.image") is None
        and unselected.image_url("scene.image") == GENERATED["scene"]
    )


def test_without_a_run_file_no_generated_node_has_an_image() -> None:
    assert all(checked(run=None).image_url(f"{n}.image") is None for n in IMAGE_NODES)


def test_a_node_uses_the_registered_image_selected_for_it() -> None:
    assert (
        checked(run=RUN.replace("image={personB-v1}", "image={view04-v1}")).image_url(
            "personB.image"
        )
        == GENERATED["view04"]
    )


def test_every_video_aspect_ratio_is_one_the_image_package_can_write() -> None:
    assert set(VIDEO_ASPECTS) <= set(GPT_IMAGE_ASPECTS)


def test_saving_the_run_file_checks_that_file_alone() -> None:
    assert (
        check_run_content(RUN) == []
        and check_run_content(RUN.replace("personB.image", "不存在.image")) == []
    )
    assert check_run_content(RUN.replace("image={personB-v1}", "image={没登记}")) == [
        "film.icrun 第 15 行：没有叫 没登记 的节点"
    ]


@pytest.mark.parametrize(
    ("old", "new", "anchor", "fragment"),
    (
        pytest.param(
            'output="personB.image"',
            'output="personB.video"',
            'output="personB.video"',
            "personB.image",
            id="选用到视频输出上",
        ),
        pytest.param(
            'output="personB.image"',
            'output="personB"',
            'output="personB"',
            "personB.image",
            id="选用没写 .image",
        ),
        pytest.param(
            'output="personB.image"',
            'output=".image"',
            'output=".image"',
            "节点名.image",
            id="没写节点名",
        ),
        pytest.param(
            USE_P,
            USE_P + "\n  " + USE_P.replace("personB-v1", "scene-v1"),
            'output="personB.image" image={scene-v1}',
            "personB 选用了两次",
            id="同一个节点选用两次",
        ),
    ),
)
def test_saving_the_run_file_alone_checks_each_use(
    old: str, new: str, anchor: str, fragment: str
) -> None:
    broken = changed(RUN, old, new)
    found = check_run_content(broken)

    assert (
        len(found) == 1
        and found[0].startswith(f"film.icrun 第 {line_of(broken, anchor)} 行：")
        and fragment in found[0]
    ), found


@pytest.mark.parametrize(
    ("old", "new", "expected"),
    (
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
            USE_P,
            USE_P + "\n  " + USE_P.replace("personB-v1", "scene-v1"),
            "personB 选用了两次",
            id="同一个节点选用两次",
        ),
        pytest.param('id="scene-v1"', 'id="personB-v1"', "名字 personB-v1 重复", id="登记名重复"),
        pytest.param(
            USE_P,
            USE_P.replace("personB-v1", "personB-v9")
            + f'\n  <media:Image id="personB-v9" src="{GENERATED["personB"]}"/>',
            "film.icrun 第 15 行：{personB-v9} 写在第 16 行，要挪到这里之前",
            id="先选用后登记",
        ),
        pytest.param('  <film source="./film.icml"/>\n', "", "第一个标签要写", id="缺 film 一行"),
        pytest.param(
            'source="./film.icml"',
            'source="./other.icml"',
            "第一个标签要写",
            id="指到别的工程文件",
        ),
        pytest.param(
            "@iclip/run-markup@1",
            "@iclip/markup@1",
            "只认 @iclip/run-markup@1 的 <icrun>",
            id="文件头写成了工程文件的",
        ),
        pytest.param(
            '<import as="media" from="@iclip/media@1"/>',
            '<import as="media" from="@iclip/media@1"/><import as="gpt" from="@iclip/gpt-image@2"/>',
            "没有这个包：@iclip/gpt-image@2",
            id="引入了运行文件不能用的包",
        ),
        pytest.param(
            USE_P, USE_P.replace("/>", ' job="3f2a"/>'), "use 没有属性 job", id="没有的属性"
        ),
        pytest.param('<icrun version="1">', '<icrun version="2">', "根标签要写", id="版本不对"),
    ),
)
def test_one_fault_in_the_run_file_is_reported(old: str, new: str, expected: str) -> None:
    found = problems(run=changed(RUN, old, new))

    assert any(expected in p for p in found) and all(p.startswith("film.icrun") for p in found)


@pytest.mark.parametrize("state", STATES)
@pytest.mark.parametrize("node", IMAGE_NODES)
def test_each_image_is_assembled_exactly_as_the_example(state: str, node: str) -> None:
    film = checked(project_of(state), run_of(state))

    pic, exp = render_picture(film, film.project.nodes[node]), EXPECTED["images"][node]

    assert pic.text == exp["prompt"]
    if node in BLOCKED_IMAGES.get(state, ()):
        assert pic.missing == ("personB",)
    else:
        assert pic.missing == () and list(pic.image_urls) == exp["input_str_list"]


@pytest.mark.parametrize(
    ("state", "vid"),
    tuple(
        pytest.param(state, vid, id=f"{state}-{vid}")
        for state, vid in _STATE_VIDEOS
        if not EXPECTED["states"][state][vid]["blocked"]
    ),
)
def test_each_video_is_assembled_exactly_as_the_example(state: str, vid: str) -> None:
    exp_v = EXPECTED["states"][state][vid]
    film = checked(project_of(state), run_of(state))

    group = render_video(film, film.project.nodes[vid])

    assert group.missing == () and group.global_settings == exp_v["shot"]["global_settings"]
    assert [
        {"timestamps": list(c.timestamps), "prompt": c.prompt} for c in group.timeline
    ] == exp_v["shot"]["timeline"]
    assert list(group.image_urls) == exp_v["images"]


@pytest.mark.parametrize(
    ("state", "vid"),
    tuple(
        pytest.param(state, vid, id=f"{state}-{vid}")
        for state, vid in _STATE_VIDEOS
        if EXPECTED["states"][state][vid]["blocked"]
    ),
)
def test_a_video_whose_list_has_an_image_without_a_picture_cannot_be_sent(
    state: str, vid: str
) -> None:
    exp_v = EXPECTED["states"][state][vid]
    film = checked(project_of(state), run_of(state))

    group = render_video(film, film.project.nodes[vid])

    assert list(group.missing) == exp_v["missing"] == ["personB"]
    with pytest.raises(RuntimeError, match="personB"):
        _ = group.image_urls


def test_a_missing_reference_is_split_out_without_a_url() -> None:
    no_p = checked(project_of("no-personB"), run_of("no-personB"))

    pic = render_picture(no_p, no_p.project.nodes["view01"])

    assert [(r.number, r.url is None) for r in pic.runs if not isinstance(r, str)] == [
        (1, False),
        (2, False),
        (3, True),
        (4, False),
        (5, False),
        (6, False),
    ]
    assert not any(isinstance(r, str) and "@Image" in r for r in pic.runs)


def test_one_text_used_by_two_nodes_is_numbered_by_each_of_them() -> None:
    # view01Setting 也填进 video01 的场景槽：scene 在 view01 里排第 6，在 video01 里排第 7
    shared = changed(
        project_of("both"),
        '<text:Set name="setting" text={video01Setting}/>',
        '<text:Set name="setting" text={view01Setting}/>',
    )
    film = checked(shared)

    picture = render_picture(film, film.project.nodes["view01"])
    group = render_video(film, film.project.nodes["video01"])

    assert "纽约红砖街区参考 @Image6。" in picture.text and picture.images[5].image == "scene"
    assert "纽约红砖街区参考 @Image7。" in group.global_settings
    assert group.images[6].image == "scene"


def test_images_are_numbered_by_their_first_citation_and_a_repeat_keeps_its_number() -> None:
    # 在 view02 主体前面先引用 view01，它就排第 1；场景里再引用一次仍是 @Image1
    first_view = changed(
        project_of("both"),
        "模特A的小腿和双脚，裤装参考 @{modelAFullBodyPhoto}；她脚上的 SOLE_STRETCHY 鞋款，外观参考 @{shoeSidePhoto}（侧面）、@{shoeSolePhoto}（鞋底）",
        "站位与 @{view01.image} 一致；模特A的小腿和双脚，裤装参考 @{modelAFullBodyPhoto}；她脚上的 SOLE_STRETCHY 鞋款，外观参考 @{shoeSidePhoto}（侧面）、@{shoeSolePhoto}（鞋底）",
    )
    film = checked(first_view)

    pic = render_picture(film, film.project.nodes["view02"])

    assert [i.image for i in pic.images] == [
        "view01",
        "modelAFullBodyPhoto",
        "shoeSidePhoto",
        "shoeSolePhoto",
        "scene",
    ]
    assert "站位与 @Image1 一致；模特A的小腿和双脚，裤装参考 @Image2；" in pic.text
    assert "人行道参考 @Image5，红砖墙和光线与 @Image1 保持一致。" in pic.text
    assert list(pic.image_urls) == [
        GENERATED["view01"],
        *EXPECTED["images"]["view02"]["input_str_list"][:4],
    ]


def test_a_video_request_copies_the_shot_times_and_the_list_as_it_is() -> None:
    full = checked()
    first, second = (
        video_row(full, v, i) for i, v in enumerate(full.project.find("ReferenceVideo"), start=1)
    )

    assert (first.index, first.seconds, second.index, second.seconds) == (1, 18, 2, 15)
    assert [i.timestamps for i in second.prompt.timeline] == [[0.0, 5.0], [5.0, 10.0], [10.0, 15.0]]
    assert [i.image_indexes for i in first.prompt.timeline] == [
        [8],
        [9],
        [10],
    ] and first.image_urls == EXPECTED["states"]["both"]["video01"]["images"]
