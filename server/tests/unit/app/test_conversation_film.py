from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import cast

import pytest
from agent_runtime.file_store.store import VersionConflict
from iclip_video.film_view import FilmLineEdit, FilmTextEdit, FilmView
from iclip_video.iclip_studio.film.film import FILM_PATH, RUN_PATH

from iclip.app.conversation_film import ConversationFilmAdapter
from iclip.common.errors import Conflict, ValidationFailed
from iclip.domains.generation.service import GenerationService
from iclip.domains.identity.models import Principal
from iclip.platform.outbound.guard import FetchFailed
from iclip.platform.runtime_api.file_store.namespace import namespace_for
from iclip.platform.runtime_api.file_store.store import FileEntry
from tests.helpers.file_store import FakeFileStore, WorkspaceOver
from tests.helpers.film import (
    FILM,
    FILM_NO_VIEW04,
    GIVEN_IMAGES,
    RUN,
    RUN_NO_VIEW04,
    VIEW04,
)
from tests.helpers.media_probe import NoProbing, ScriptedProbe

OWNER = uuid.UUID("77777777-7777-7777-7777-777777777777")
PRINCIPAL = Principal(
    kind="user",
    user_id=OWNER,
    permissions=frozenset({"agent:read", "agent:run"}),
    audit_label="tester",
    username="tester",
)
CONVERSATION = uuid.uuid4()
NAMESPACE = namespace_for(OWNER, str(CONVERSATION))
UPLOADED = "https://cdn.test/iclip/agent/uploads/my-scene.png"
NO_SCENE = RUN.replace('  <use output="scene.image" image={scene-v1}/>\n', "")

FIRST_SHOT = (
    "参考@Image8，中景，平视，手持跟拍。模特A和模特B在红砖街区的人行道上并肩走向镜头。"
    "模特A低头看鞋说：",
    " 模特B侧头问：",
    " 音效：两人的脚步声与街道环境声。",
)


def say(text: str) -> FilmTextEdit:
    return FilmTextEdit(
        "shot:video01Shots:1",
        parts=FIRST_SHOT,
        lines=(FilmLineEdit("line:hook", text), FilmLineEdit("line:reply", "鞋底是软的吗？")),
    )


class RecordingStore(WorkspaceOver):
    def __init__(self) -> None:
        super().__init__(FakeFileStore())
        self.failing: str | None = None
        self.written: list[str] = []

    async def write(
        self, namespace: str, path: str, content: str, *, expected_version: int | None = None
    ) -> FileEntry:
        if path == self.failing:
            assert expected_version is not None
            raise Conflict(
                str(VersionConflict(path, expected=expected_version, actual=expected_version + 1))
            )
        entry = await super().write(namespace, path, content, expected_version=expected_version)
        self.written.append(path)
        return entry


@dataclass
class Page:
    adapter: ConversationFilmAdapter
    store: RecordingStore
    probe: ScriptedProbe

    async def view(self) -> FilmView:
        found = await self.adapter.view(PRINCIPAL, OWNER, CONVERSATION)
        assert found is not None
        return found

    async def content(self, path: str) -> str | None:
        stored = await self.store.read(NAMESPACE, path)
        return None if stored is None else stored.content


@pytest.fixture(autouse=True)
def retry_at_once(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("iclip.platform.outbound.media_check.RETRY_DELAY_SECONDS", 0.0)


async def page(files: dict[str, str], *, generation: GenerationService | None = None) -> Page:
    store = RecordingStore()
    for path, content in files.items():
        await store.write(NAMESPACE, path, content)
    store.written.clear()
    probe = ScriptedProbe()
    adapter = ConversationFilmAdapter(store=store, probe=probe, generation=generation)
    return Page(adapter, store, probe)


def frame_url(view: FilmView, node: str, group: int = 0) -> str | None:
    return next(frame.url for frame in view.groups[group].frames if frame.node == node)


def insert_into_setting(url: str) -> FilmTextEdit:
    return FilmTextEdit(
        "value:video01Setting", text="纽约红砖街区参考 @Image7，街角参考 @Image11。", images=(url,)
    )


async def choose(
    made: Page, node: str, url: str | None, *, film_version: int = 1, run_version: int | None = 1
) -> FilmView:
    return await made.adapter.choose_image(
        PRINCIPAL,
        OWNER,
        CONVERSATION,
        node=node,
        url=url,
        film_version=film_version,
        run_version=run_version,
    )


async def test_a_film_with_problems_shows_only_how_many() -> None:
    broken = FILM.replace('aspect-ratio="3:4" resolution="2k"', 'aspect-ratio="3:4" size="2k"')
    made = await page({FILM_PATH: broken})

    view = await made.view()

    assert (view.problems, view.groups, view.run_version) == (2, (), None)
    with pytest.raises(ValidationFailed, match="等 AI 导演改好"):
        await made.adapter.edit_text(PRINCIPAL, OWNER, CONVERSATION, [say("x")], film_version=1)


async def test_opening_the_page_checks_no_address_and_a_broken_image_still_shows() -> None:
    broken = "https://gone.test/model.jpg"
    made = await page({FILM_PATH: FILM.replace(GIVEN_IMAGES[0], broken), RUN_PATH: RUN})
    made.adapter = ConversationFilmAdapter(store=made.store, probe=NoProbing(), generation=None)

    view = await made.view()

    assert view.problems == 0
    assert broken in {frame.url for group in view.groups for frame in group.frames}


async def test_text_edits_probe_only_accepted_inserted_images_and_refuse_bad_ones() -> None:
    made = await page({FILM_PATH: FILM, RUN_PATH: RUN})
    await made.adapter.edit_text(PRINCIPAL, OWNER, CONVERSATION, [say("改一句")], film_version=1)
    assert made.probe.asked == []
    assert made.store.written == [FILM_PATH]

    shared = FilmTextEdit(
        "value:videoCapture", text="摄影：手机拍摄，参考 @Image11。", images=(UPLOADED,)
    )
    with pytest.raises(ValidationFailed, match="无法插入图片"):
        await made.adapter.edit_text(PRINCIPAL, OWNER, CONVERSATION, [shared], film_version=2)
    assert made.probe.asked == []

    for bad in (FetchFailed("对方回了 404"), "text/html"):
        fresh = await page({FILM_PATH: FILM, RUN_PATH: RUN})
        fresh.probe.answers[UPLOADED] = bad
        with pytest.raises(ValidationFailed):
            await fresh.adapter.edit_text(
                PRINCIPAL, OWNER, CONVERSATION, [insert_into_setting(UPLOADED)], film_version=1
            )
        assert fresh.store.written == []
        assert await fresh.content(FILM_PATH) == FILM


async def test_choosing_and_clearing_probe_only_new_images_and_enforce_write_order() -> None:
    made = await page({FILM_PATH: FILM, RUN_PATH: RUN})
    for bad in (FetchFailed("对方回了 502"), "video/mp4"):
        made.probe.answers[UPLOADED] = bad
        with pytest.raises(ValidationFailed):
            await choose(made, "scene", UPLOADED)
        assert made.store.written == []
        assert await made.content(RUN_PATH) == RUN

    for film_v, run_v in ((2, 1), (1, None), (1, 2)):
        with pytest.raises(Conflict):
            await choose(made, "personB", None, film_version=film_v, run_version=run_v)

    adding = await page({FILM_PATH: FILM_NO_VIEW04, RUN_PATH: RUN_NO_VIEW04})
    added = await choose(adding, "view04", VIEW04)
    assert adding.store.written == [FILM_PATH, RUN_PATH]
    assert (added.film_version, added.run_version) == (2, 2)
    assert await adding.content(FILM_PATH) == FILM
    assert frame_url(added, "view04", group=1) == VIEW04

    clearing = await page({FILM_PATH: FILM, RUN_PATH: RUN})
    cleared = await choose(clearing, "view04", None)
    assert clearing.probe.asked == [], "取消选用不查地址"
    assert clearing.store.written == [RUN_PATH, FILM_PATH]
    assert (cleared.film_version, cleared.run_version) == (2, 2)
    assert (await clearing.content(FILM_PATH), await clearing.content(RUN_PATH)) == (
        FILM_NO_VIEW04,
        RUN_NO_VIEW04,
    )


@pytest.mark.parametrize(
    ("project", "run", "url", "failing", "versions"),
    [
        pytest.param(
            FILM_NO_VIEW04, RUN_NO_VIEW04, VIEW04, RUN_PATH, (2, 1), id="选用时运行文件没写成"
        ),
        pytest.param(FILM, RUN, None, FILM_PATH, (1, 2), id="取消时工程文件没写成"),
    ],
)
async def test_a_view_choice_that_fails_halfway_leaves_its_group_blocked(
    project: str, run: str, url: str | None, failing: str, versions: tuple[int, int]
) -> None:
    # 传入占位生成服务只为穿过 _require_generation；缺少参考图会在提交前拦截，不触碰仓库。
    made = await page(
        {FILM_PATH: project, RUN_PATH: run}, generation=cast("GenerationService", object())
    )
    made.store.failing = failing

    with pytest.raises(Conflict):
        await choose(made, "view04", url)

    assert (await made.content(FILM_PATH), await made.content(RUN_PATH)) == (FILM, RUN_NO_VIEW04)
    view = await made.view()
    assert view.problems == 0
    assert frame_url(view, "view04", group=1) is None
    with pytest.raises(ValidationFailed, match=r"^以下参考图尚未选用：镜头 1；无法生成$"):
        await made.adapter.generate_video(
            PRINCIPAL,
            OWNER,
            CONVERSATION,
            video="video02",
            model="vendor-a-seedance-2-5",
            resolution="720p",
            generate_audio=True,
            draft=False,
            film_version=versions[0],
            run_version=versions[1],
        )
