from __future__ import annotations

import uuid

import httpx
import pytest
from agent_runtime.file_store.store import FileSpace
from agent_runtime.plugins.workspace.scope import workspace_namespace
from agent_runtime.run_deps import AgentRunDeps
from pydantic_ai import ModelRetry
from pydantic_ai.messages import ToolReturn
from pydantic_ai.models.test import TestModel
from pydantic_ai.tools import RunContext
from pydantic_ai.usage import RunUsage

from iclip_video.iclip_studio import capability as studio
from iclip_video.iclip_studio.capability import IclipStudio, IclipStudioToolset
from iclip_video.iclip_studio.film.checks import check
from iclip_video.iclip_studio.film.film import Film
from iclip_video.iclip_studio.film.load import load_film
from iclip_video.iclip_studio.film.prompts import render_picture, render_video
from iclip_video.iclip_studio.ports import InvalidNodeImageRequest, NodeImageJob, NodeImageRequest
from iclip_video.shot_prompt import OUTPUT_CONSTRAINT, format_shot_prompt
from tests.helpers.file_store import FakeFileStore
from tests.helpers.film import (
    EXPECTED,
    FILM,
    FILM_NO_VIEW04,
    GENERATED,
    RUN,
    RUN_NO_VIEW04,
    SHOE_FRONT,
    changed,
    checked,
    line_of,
    run_of,
)
from tests.helpers.media_probe import ScriptedMedia

USER = "11111111-1111-1111-1111-111111111111"
NS = f"{USER}/thread-1"

NO_VIDEO = """<?icml using="@iclip/markup@1"?>
<icml>
  <import as="text" from="@iclip/text@1"/>
  <import as="gpt" from="@iclip/gpt-image@2"/>
  <import as="kit" source="@iclip/film-kits"/>
  <text:Value id="capture">手机实拍，自然光。</text:Value>
  <text:Value id="sceneFraming">平视，画面里没有人。</text:Value>
  <text:Render id="scenePrompt" template={kit.picture-v1}>
    <text:Set name="capture" text={capture}/>
    <text:Set name="framing" text={sceneFraming}/>
  </text:Render>
  <gpt:Image id="scene" prompt={scenePrompt} aspect-ratio="16:9" resolution="2k"/>
</icml>
"""

CITED_VIEW04 = "参考@{view04.image}，"
VIEW04_USE = '<use output="view04.image" image={view04-v1}/>'

SHOE_SLOT = '    <text:Set name="product" text={video01Shoe}/>\n'
INSOLE_PHOTO = (
    '  <media:Image id="insolePhoto" src="https://preview.invalid/uploads/insolePhoto.jpg"/>\n'
)
SPARE_CITED_IMAGE = """  <gpt:Image id="spare" prompt={scenePrompt} aspect-ratio="16:9" resolution="2k"/>
  <text:Value id="spareText">街角参考 @{spare.image}。</text:Value>
"""
VIEWS = ("view01", "view02", "view03", "view04", "view05", "view06")
SPARE_PROMPT = """  <text:Value id="spareFraming">全身入画，平视。</text:Value>
  <text:Render id="sparePrompt" template={kit.picture-v1}>
    <text:Set name="capture" text={capture}/>
    <text:Set name="framing" text={spareFraming}/>
  </text:Render>
"""


def _without_views(project: str) -> str:
    for view in VIEWS:
        project = changed(project, f" view={{{view}.image}}>参考@{{{view}.image}}，", ">")
    return project


class FakeNodeImages:
    def __init__(self) -> None:
        self.requests: list[NodeImageRequest] = []
        self.failing: dict[str, str] = {}
        self.rejecting: dict[str, str] = {}
        self.pending_polls = 0
        self._jobs: dict[uuid.UUID, tuple[NodeImageRequest, int]] = {}

    def url_of(self, node: str) -> str:
        return f"https://cdn.test/generated/{node}-{sum(r.node == node for r in self.requests)}.png"

    def _settled(self, job_id: uuid.UUID, req: NodeImageRequest) -> NodeImageJob:
        reason = self.failing.get(req.node)
        return (
            NodeImageJob(job_id, "failed", error_message=reason)
            if reason is not None
            else NodeImageJob(job_id, "completed", output_url=self.url_of(req.node))
        )

    async def submit(self, user_id: uuid.UUID, request: NodeImageRequest) -> NodeImageJob:
        if request.node in self.rejecting:
            raise InvalidNodeImageRequest(self.rejecting[request.node])
        self.requests.append(request)
        job_id = uuid.uuid4()
        if self.pending_polls:
            self._jobs[job_id] = (request, self.pending_polls)
            return NodeImageJob(job_id, "submitted")
        return self._settled(job_id, request)

    async def get(self, user_id: uuid.UUID, job_id: uuid.UUID) -> NodeImageJob:
        req, left = self._jobs[job_id]
        if left > 1:
            self._jobs[job_id] = (req, left - 1)
            return NodeImageJob(job_id, "submitted")
        return self._settled(job_id, req)


@pytest.fixture
def files() -> FakeFileStore:
    return FakeFileStore()


@pytest.fixture
def images() -> FakeNodeImages:
    return FakeNodeImages()


@pytest.fixture
def ctx() -> RunContext[object]:
    return RunContext[object](
        deps=AgentRunDeps(
            app_id="iclip", user_id=USER, conversation_id="thread-1", user_name="logan"
        ),
        model=TestModel(),
        usage=RunUsage(),
        messages=[],
    )


def _cap(
    files: FakeFileStore, images: FakeNodeImages | None = None, *, can_generate: bool = True
) -> IclipStudio[object]:
    return IclipStudio[object](
        space=FileSpace(store=files, namespace=workspace_namespace),
        images=images,
        can_generate=can_generate,
    )


def _text(result: ToolReturn[str]) -> str:
    assert isinstance(result.return_value, str)
    return result.return_value


def _without(*nodes: str) -> str:
    run = RUN
    for node in nodes:
        run = run.replace(f'  <use output="{node}.image" image={{{node}-v1}}/>\n', "")
    return run


async def _ws(
    files: FakeFileStore,
    *,
    project: str | None = FILM,
    run: str | None = RUN,
    gen: FakeNodeImages | None = None,
) -> IclipStudioToolset[object]:
    if project is not None:
        await files.write(NS, "film.icml", project)
    if run is not None:
        await files.write(NS, "film.icrun", run)
    return _cap(files, gen).get_toolset()


async def test_checking_needs_the_project_file(
    files: FakeFileStore, ctx: RunContext[object]
) -> None:
    with pytest.raises(ModelRetry, match=r"没有 film\.icml"):
        await (await _ws(files, project=None, run=None)).check_film(ctx)


async def test_problems_come_back_with_file_and_line(
    files: FakeFileStore, ctx: RunContext[object]
) -> None:
    broken = FILM.replace('aspect-ratio="3:4" resolution="2k"', 'aspect-ratio="3:4" size="2k"')

    res = await (await _ws(files, project=broken)).check_film(ctx)

    head, *listed = _text(res).splitlines()
    assert (head, res.metadata) == ("工程规范检查未通过，本次发现 2 处问题：", {"chip": "2 处问题"})
    assert "gpt:Image 没有属性 size" in listed[0] and "gpt:Image 缺属性 resolution" in listed[1]


async def test_the_run_file_is_checked_together_with_the_project_file(
    files: FakeFileStore, ctx: RunContext[object]
) -> None:
    run_err = await (
        await _ws(files, run=RUN.replace("personB.image", "personC.image"))
    ).check_film(ctx)

    assert "film.icrun 第 15 行：film.icml 里没有叫 personC 的生图节点" in _text(run_err)


async def test_show_must_name_a_generation_node(
    files: FakeFileStore, media: ScriptedMedia, ctx: RunContext[object]
) -> None:
    tools = await _ws(files)

    with pytest.raises(ModelRetry, match="view06、video01、video02"):
        await tools.check_film(ctx, show=["view02Prompt"])
    assert media.asked == []


async def test_the_check_probes_every_address_written_in_the_files_once(
    files: FakeFileStore, media: ScriptedMedia, ctx: RunContext[object]
) -> None:
    tools = await _ws(files)

    assert _text(await tools.check_film(ctx)).startswith("工程规范检查通过")
    film = check(FILM, RUN)
    assert isinstance(film, Film)
    assert sorted(media.asked) == sorted({n.attrs["src"] for _, n in film.given_images()})


async def test_show_takes_several_nodes_and_prints_each_once_in_order(
    files: FakeFileStore, ctx: RunContext[object]
) -> None:
    tools = await _ws(files)

    image = _text(await tools.check_film(ctx, show=["view02"]))
    video = _text(await tools.check_film(ctx, show=["video01"]))
    both = _text(await tools.check_film(ctx, show=["view02", "video01", "view02"]))

    assert both.splitlines() == [*image.splitlines(), "", *video.splitlines()[2:]]


async def test_show_prints_the_assembled_prompt_of_one_node(
    files: FakeFileStore, ctx: RunContext[object]
) -> None:
    tools = await _ws(files)
    film = checked(FILM, RUN)

    image = _text(await tools.check_film(ctx, show=["view02"]))
    video = _text(await tools.check_film(ctx, show=["video01"]))

    assert (
        image.splitlines()[2] == "view02：画幅 16:9，分辨率 2k"
        and EXPECTED["images"]["view02"]["prompt"] in image
    )
    assert (
        format_shot_prompt(render_video(film, film.project.nodes["video01"])) in video
        and video.splitlines()[-1] == OUTPUT_CONSTRAINT
    )


async def test_show_names_the_references_that_have_no_image(
    files: FakeFileStore, ctx: RunContext[object]
) -> None:
    assert "@Image3 = personB（尚未选用图片）" in _text(
        await (await _ws(files, run=run_of("no-personB"))).check_film(ctx, show=["view01"])
    )


async def test_addresses_that_do_not_open_are_reported_at_their_nodes_without_echoing_them(
    files: FakeFileStore, media: ScriptedMedia, ctx: RunContext[object]
) -> None:
    tools = await _ws(files)
    media.set(GENERATED["personB"], (404, None))
    media.set(GENERATED["scene"], (200, "text/html"))
    media.set(SHOE_FRONT, (200, "video/mp4"))
    media.set(GENERATED["view01"], httpx.ConnectTimeout("慢"))

    out = _text(await tools.check_film(ctx))

    assert (
        out.startswith("工程规范检查未通过，本次发现 4 处问题：")
        and "src 不是图片，换成能打开的图片地址" in out
        and "src 无法访问，核对地址是否正确，或稍后重试" in out
        and "preview.invalid" not in out
    )


@pytest.mark.parametrize(
    ("project", "run"),
    (
        pytest.param(NO_VIDEO, None, id="no-video"),
        pytest.param(FILM, RUN_NO_VIEW04, id="view-cited-not-chosen"),
        pytest.param(FILM_NO_VIEW04, RUN, id="view-chosen-not-cited"),
        pytest.param(
            changed(FILM, "摄影：手机拍摄", "<!-- 备注 -->摄影：手机拍摄"), RUN, id="comment"
        ),
        pytest.param(
            changed(
                FILM,
                "软，还回弹。</answer>",
                "这一双鞋底不仅特别柔软轻盈而且每一步落地都有明显的回弹支撑感一点都不累脚。</answer>",
            ),
            RUN,
            id="speech-too-fast",
        ),
        pytest.param(
            changed(FILM, "看着也挺百搭。</match>", "看着也挺百搭，</match>"),
            RUN,
            id="cross-group-mid-sentence",
        ),
        pytest.param(changed(FILM, SHOE_SLOT, ""), RUN, id="text-in-no-prompt"),
        pytest.param(_without_views(FILM), None, id="views-on-no-shot"),
    ),
)
def test_the_page_opens_states_that_only_the_handoff_check_rejects(
    project: str, run: str | None
) -> None:
    assert isinstance(load_film(project, run), Film)


async def test_a_project_without_a_video_is_reported_at_its_root_tag(
    files: FakeFileStore, ctx: RunContext[object]
) -> None:
    res = await (await _ws(files, project=NO_VIDEO, run=None)).check_film(ctx)

    _, *listed = _text(res).splitlines()
    assert res.metadata == {"chip": "1 处问题"}
    assert listed[0].startswith(f"film.icml 第 {line_of(NO_VIDEO, '<icml>')} 行：")


async def test_a_view_cited_before_it_has_an_image_is_reported_at_its_shot(
    files: FakeFileStore, media: ScriptedMedia, ctx: RunContext[object]
) -> None:
    res = await (await _ws(files, run=RUN_NO_VIEW04)).check_film(ctx)

    _, *listed = _text(res).splitlines()
    assert res.metadata == {"chip": "1 处问题"} and media.asked == []
    assert listed == [
        f"film.icml 第 {line_of(FILM, CITED_VIEW04)} 行：video02 第 1 镜开头引用了机位图 view04，"
        "但它还没有选用图片；去掉开头的「参考@{view04.image}，」，保留 view 属性"
    ]


async def test_a_chosen_view_its_shot_does_not_cite_is_reported_at_its_use(
    files: FakeFileStore, ctx: RunContext[object]
) -> None:
    res = await (await _ws(files, project=FILM_NO_VIEW04, run=RUN)).check_film(ctx)

    _, *listed = _text(res).splitlines()
    assert res.metadata == {"chip": "1 处问题"}
    assert listed == [
        f"film.icrun 第 {line_of(RUN, VIEW04_USE)} 行：机位图 view04 已选用图片，"
        "但 video02 第 1 镜开头没有引用它；在该镜开头补上「参考@{view04.image}，」"
    ]


async def test_a_cited_photo_used_as_a_view_needs_no_chosen_image(
    files: FakeFileStore, ctx: RunContext[object]
) -> None:
    project = changed(FILM, CITED_VIEW04, "参考@{userView}，")
    project = changed(project, "view={view04.image}", "view={userView}")
    project = changed(
        project,
        '  <media:Image id="shoeSolePhoto"',
        '  <media:Image id="userView" src="https://preview.invalid/uploads/userView.jpg"/>\n'
        '  <media:Image id="shoeSolePhoto"',
    )
    before, _, rest = project.partition('  <text:Value id="view04Subject">')
    _, _, after = rest.partition('  <gpt:Image id="view04"')
    project = before + after.partition("\n")[2]

    res = await (await _ws(files, project=project, run=RUN_NO_VIEW04)).check_film(ctx)

    assert _text(res).startswith("工程规范检查通过")


@pytest.mark.parametrize(
    ("old", "new", "anchor", "what"),
    (
        pytest.param(
            "剪辑：全片硬切",
            "<!-- 备注 -->剪辑：全片硬切",
            '<text:Value id="videoCapture">',
            "注释",
            id="comment-in-a-shared-video-setting",
        ),
        pytest.param(
            "参考@{view03.image}，硬切",
            "参考@{view03.image}，<![CDATA[硬切]]>",
            "参考@{view03.image}，",
            "CDATA",
            id="cdata-in-a-shot",
        ),
        pytest.param(
            "看着也挺百搭。</match>",
            "看着也挺百搭。<!-- 语气 --></match>",
            "<match>",
            "match",
            id="comment-in-a-quoted-line",
        ),
    ),
)
async def test_markup_the_page_cannot_edit_is_reported_once_at_its_node(
    files: FakeFileStore, ctx: RunContext[object], old: str, new: str, anchor: str, what: str
) -> None:
    project = changed(FILM, old, new)

    res = await (await _ws(files, project=project)).check_film(ctx)

    _, *listed = _text(res).splitlines()
    assert res.metadata == {"chip": "1 处问题"}
    assert listed[0].startswith(f"film.icml 第 {line_of(project, anchor)} 行：")
    assert what in listed[0]


@pytest.mark.parametrize(
    ("old", "new"),
    (
        pytest.param(
            "侧面脚部特写，镜头与脚踝齐平",
            "<!-- 备注 -->侧面脚部特写，镜头与脚踝齐平",
            id="picture-only-text",
        ),
        pytest.param("纯音乐，三十三秒", "<!-- 备注 -->纯音乐，三十三秒", id="music"),
    ),
)
async def test_markup_outside_the_video_texts_is_not_reported(
    files: FakeFileStore, ctx: RunContext[object], old: str, new: str
) -> None:
    res = await (await _ws(files, project=changed(FILM, old, new))).check_film(ctx)

    assert _text(res).startswith("工程规范检查通过")


@pytest.mark.parametrize(
    ("old", "new", "anchor", "message"),
    (
        pytest.param(
            SHOE_SLOT,
            "",
            '<text:Value id="video01Shoe">',
            "video01Shoe 没有被任何提示词用到；需要就填进对应的槽，不需要就删掉",
            id="text-in-no-slot",
        ),
        pytest.param(
            '  <text:Value id="video02ModelA">',
            f'{SPARE_PROMPT}  <text:Value id="video02ModelA">',
            '<text:Render id="sparePrompt"',
            "sparePrompt 没有被任何图片或视频用到；需要就写进对应节点的 prompt，"
            "不需要就连同只给它用的文字一起删掉",
            id="prompt-of-no-node",
        ),
        pytest.param(
            '  <text:Value id="video02ModelA">',
            f'{SPARE_CITED_IMAGE}  <text:Value id="video02ModelA">',
            '<text:Value id="spareText"',
            "spareText 没有被任何提示词用到；需要就填进对应的槽，不需要就删掉",
            id="image-cited-only-by-unused-text",
        ),
    ),
)
async def test_a_node_nothing_uses_is_reported_once_at_its_line(
    files: FakeFileStore, ctx: RunContext[object], old: str, new: str, anchor: str, message: str
) -> None:
    project = changed(FILM, old, new)

    res = await (await _ws(files, project=project)).check_film(ctx)

    _, *listed = _text(res).splitlines()
    assert listed == [f"film.icml 第 {line_of(project, anchor)} 行：{message}"]


async def test_a_photo_cited_nowhere_passes_and_is_named_in_the_result(
    files: FakeFileStore, ctx: RunContext[object]
) -> None:
    anchor = '  <media:Image id="shoeSolePhoto"'
    project = changed(FILM, anchor, INSOLE_PHOTO + anchor)

    res = await (await _ws(files, project=project)).check_film(ctx)

    first, *rest = _text(res).splitlines()
    assert res.metadata == {"chip": "通过"} and first.startswith("工程规范检查通过")
    assert rest == [
        "以下照片已登记但没有被引用，不会发给模型：insolePhoto。漏写的补上引用，其余可以保留。"
    ]


@pytest.mark.parametrize(
    ("run", "removed"),
    (
        pytest.param(None, "提示词和文字", id="not-chosen"),
        pytest.param(RUN, "提示词和文字、film.icrun 里对应的 use ", id="chosen"),
    ),
)
async def test_views_on_no_shot_are_all_reported_even_when_one_is_cited_by_the_others(
    files: FakeFileStore, ctx: RunContext[object], run: str | None, removed: str
) -> None:
    project = _without_views(FILM)

    res = await (await _ws(files, project=project, run=run)).check_film(ctx)

    _, *listed = _text(res).splitlines()
    assert "@{view01.image}" in project
    assert listed == [
        f"film.icml 第 {line_of(project, f'<gpt:Image id="{view}"')} 行：{view} 没有用进任何视频；"
        f"是机位图就在对应镜头写 view={{{view}.image}}，是设定图就在用到它的文字里写 @{{{view}.image}}，"
        f"不需要就连同只给它用的{removed}一起删掉"
        for view in VIEWS
    ]


def test_the_generate_tool_is_offered_only_when_its_model_is_connected(
    files: FakeFileStore, images: FakeNodeImages
) -> None:
    assert "generate_images" in _cap(files, images).get_toolset().tools
    assert "generate_images" not in _cap(files, images, can_generate=False).get_toolset().tools
    assert "generate_images" not in _cap(files, None).get_toolset().tools


async def test_listed_nodes_get_one_image_each(
    files: FakeFileStore, images: FakeNodeImages, ctx: RunContext[object]
) -> None:
    tools = await _ws(files, run=None, gen=images)

    res = await tools.generate_images(ctx, ["view02", "view01", "scene", "personB"])

    assert [r.node for r in images.requests] == ["personB", "scene"]
    req0 = images.requests[0]
    assert (
        req0.model,
        req0.aspect_ratio,
        req0.resolution,
        req0.prompt,
        req0.user_name,
        req0.conversation_id,
    ) == (
        "gpt-image-2.5",
        "3:4",
        "2k",
        EXPECTED["images"]["personB"]["prompt"],
        "logan",
        "thread-1",
    )
    assert res.metadata == {
        "items": [
            {"url": images.url_of("personB"), "caption": "personB"},
            {"url": images.url_of("scene"), "caption": "scene"},
        ],
        "note": "2 张",
    }


async def test_a_node_whose_references_lack_images_is_not_generated(
    files: FakeFileStore, images: FakeNodeImages, media: ScriptedMedia, ctx: RunContext[object]
) -> None:
    tools = await _ws(files, run=None, gen=images)

    res = await tools.generate_images(ctx, ["view02", "view01", "scene", "personB"])

    assert (
        "view01：没有生成，参考图 personB、scene 还没有选用图" in _text(res) and media.asked == []
    )


async def test_a_node_with_a_selection_in_the_run_file_is_not_generated(
    files: FakeFileStore, images: FakeNodeImages, ctx: RunContext[object]
) -> None:
    skip = await (await _ws(files, run=_without("personB"), gen=images)).generate_images(
        ctx, ["personB", "scene"]
    )

    assert [r.node for r in images.requests] == [
        "personB"
    ] and "scene：没有生成，运行文件里选用了「scene-v1」" in _text(skip)


async def test_regenerating_a_cited_view_asks_to_unselect_it_on_the_page(
    files: FakeFileStore, images: FakeNodeImages, ctx: RunContext[object]
) -> None:
    res = await (await _ws(files, gen=images)).generate_images(ctx, ["view01", "scene"])

    outcome = dict(line.split("：", 1) for line in _text(res).splitlines()[1:])
    assert images.requests == []
    assert "取消机位图选用" in outcome["view01"] and "删掉它的 use" not in outcome["view01"]
    assert "删掉它的 use" in outcome["scene"] and "取消机位图选用" not in outcome["scene"]


@pytest.mark.parametrize(
    ("project", "run", "node"),
    (
        pytest.param(NO_VIDEO, None, "scene", id="no-video"),
        pytest.param(
            FILM,
            RUN_NO_VIEW04.replace('  <use output="personB.image" image={personB-v1}/>\n', ""),
            "personB",
            id="view-cited-not-chosen",
        ),
    ),
)
async def test_states_only_the_handoff_check_rejects_do_not_block_generation(
    files: FakeFileStore,
    images: FakeNodeImages,
    ctx: RunContext[object],
    project: str,
    run: str | None,
    node: str,
) -> None:
    await (await _ws(files, project=project, run=run, gen=images)).generate_images(ctx, [node])

    assert [r.node for r in images.requests] == [node]


async def test_one_failure_does_not_stop_the_others(
    files: FakeFileStore, images: FakeNodeImages, media: ScriptedMedia, ctx: RunContext[object]
) -> None:
    images.failing, images.rejecting = (
        {"personB": "上游报告生成失败"},
        {"view05": "图片生成仅支持模型 nano_banana_pro"},
    )
    run = _without("personB", "view02", "view05")

    partial = await (await _ws(files, run=run, gen=images)).generate_images(
        ctx, ["view05", "personB", "view02"]
    )

    assert _text(partial).splitlines() == [
        "生成结束：1 张成功，2 张失败，0 张等待超时，0 个没有生成。",
        "personB：生成失败，上游报告生成失败",
        f"view02：已生成，地址 {images.url_of('view02')}",
        "view05：生成失败，请求被拒：图片生成仅支持模型 nano_banana_pro",
    ]
    film = check(FILM, run)
    assert isinstance(film, Film)
    assert set(media.asked) == {
        u
        for n in ("view05", "personB", "view02")
        for u in render_picture(film, film.project.nodes[n]).image_urls
    }


async def test_generation_waits_for_a_job_that_is_still_running(
    files: FakeFileStore,
    images: FakeNodeImages,
    ctx: RunContext[object],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(studio, "IMAGE_POLL_SECONDS", 0.0)
    images.pending_polls = 2

    assert _text(
        await (await _ws(files, run=None, gen=images)).generate_images(ctx, ["personB"])
    ).startswith("生成结束：1 张成功")


async def test_a_job_that_outlasts_the_wait_is_reported_and_left_running(
    files: FakeFileStore,
    images: FakeNodeImages,
    ctx: RunContext[object],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(studio, "IMAGE_POLL_SECONDS", 0.0)
    monkeypatch.setattr(studio, "IMAGE_WAIT_SECONDS", 0.0)
    images.pending_polls = 5

    res = await (await _ws(files, run=None, gen=images)).generate_images(ctx, ["personB"])

    assert _text(res).splitlines() == [
        "生成结束：0 张成功，0 张失败，1 张等待超时，0 个没有生成。",
        "personB：等待超时，可能仍在生成；不要重新生成，告诉用户稍后到制作页查看",
    ]


@pytest.mark.parametrize(
    ("project", "bad_nodes", "msg"),
    (
        pytest.param(FILM, [], "1–10 个不重复的生图节点名", id="empty"),
        pytest.param(FILM, ["view01", "view01"], "1–10 个不重复的生图节点名", id="duplicate"),
        pytest.param(
            FILM, [f"图{n}" for n in range(11)], "1–10 个不重复的生图节点名", id="over-ten"
        ),
        pytest.param(
            FILM,
            ["view01Prompt", "video01"],
            "view01Prompt、video01 不是生图节点",
            id="not-image-nodes",
        ),
        pytest.param(
            FILM.replace('duration="18"', 'duration="17"'),
            ["personB"],
            "检查没通过，没有生成",
            id="check-fails",
        ),
    ),
)
async def test_nothing_is_generated_for_bad_nodes_or_while_the_check_fails(
    files: FakeFileStore,
    images: FakeNodeImages,
    ctx: RunContext[object],
    project: str,
    bad_nodes: list[str],
    msg: str,
) -> None:
    guard_tools = await _ws(files, project=project, gen=images)

    with pytest.raises(ModelRetry, match=msg):
        await guard_tools.generate_images(ctx, bad_nodes)
    assert images.requests == []


async def test_a_reference_that_does_not_open_stops_the_generation_and_names_the_node(
    files: FakeFileStore, images: FakeNodeImages, media: ScriptedMedia, ctx: RunContext[object]
) -> None:
    refs = EXPECTED["images"]["view02"]["input_str_list"]
    media.set(refs[1], (404, None))

    with pytest.raises(ModelRetry) as err:
        await (await _ws(files, run=_without("view02"), gen=images)).generate_images(
            ctx, ["view02"]
        )
    assert (
        "view02" in str(err.value)
        and "@Image2" in str(err.value)
        and refs[1] not in str(err.value)
        and images.requests == []
    )


@pytest.mark.parametrize(
    ("old", "new", "anchor", "expected_msg"),
    (
        pytest.param(
            "软，还回弹。</answer>",
            "这一双鞋底不仅特别柔软轻盈而且每一步落地都有明显的回弹支撑感一点都不累脚。</answer>",
            "view={view02.image}>参考@{view02.image}",
            "video01 第 2 镜（6.0 秒）台词按语速上限至少需 7.2 秒",
            id="chinese-over-5-chars-per-sec",
        ),
        pytest.param(
            "软，还回弹。</answer>",
            (
                "These lightweight cushioned running shoes deliver effortless rebound "
                "and breathable comfort across every single mile you run today on city streets.</answer>"
            ),
            "view={view02.image}>参考@{view02.image}",
            "video01 第 2 镜（6.0 秒）台词按语速上限至少需 6.6 秒",
            id="english-over-3.2-words-per-sec",
        ),
        pytest.param(
            "看着也挺百搭。</match>",
            "看着也挺百搭，</match>",
            "view={view03.image}>参考@{view03.image}",
            "video01 末尾台词未结束就在组界断开，请按完整句子划分镜头组",
            id="cross-group-trailing-comma",
        ),
    ),
)
async def test_speech_pace_overflow_and_cross_group_mid_sentence_split_are_reported_at_shot(
    files: FakeFileStore,
    ctx: RunContext[object],
    old: str,
    new: str,
    anchor: str,
    expected_msg: str,
) -> None:
    project = changed(FILM, old, new)

    res = await (await _ws(files, project=project)).check_film(ctx)

    _, *listed = _text(res).splitlines()
    assert res.metadata == {"chip": "1 处问题"}
    assert listed[0].startswith(f"film.icml 第 {line_of(project, anchor)} 行：")
    assert expected_msg in listed[0]


@pytest.mark.parametrize(
    "spoken",
    (
        pytest.param(
            "It’s softer than you’d think, and it doesn’t lose its bounce "
            "when you’re out walking all day long.",
            id="curly-apostrophes",
        ),
        pytest.param(
            "Además de cómodo, este diseño acompaña cada paso con una suavidad única "
            "en los días más difíciles del año.",
            id="accented-letters",
        ),
    ),
)
async def test_a_word_with_a_curly_apostrophe_or_accented_letters_counts_as_one_word(
    files: FakeFileStore, media: ScriptedMedia, ctx: RunContext[object], spoken: str
) -> None:
    project = changed(FILM, "软，还回弹。</answer>", f"{spoken}</answer>")

    res = await (await _ws(files, project=project)).check_film(ctx)

    assert res.metadata == {"chip": "通过"}
