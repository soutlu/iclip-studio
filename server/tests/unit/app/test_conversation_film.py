from __future__ import annotations

import uuid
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
from tests.helpers.film import FILM, FILM_NO_VIEW04, GIVEN_IMAGES, RUN, RUN_NO_VIEW04, VIEW04
from tests.helpers.media_probe import NoProbing, ScriptedProbe

OWNER, CID = uuid.UUID("77777777-7777-7777-7777-777777777777"), uuid.uuid4()
PRINCIPAL = Principal(
    kind="user",
    user_id=OWNER,
    permissions=frozenset({"agent:read", "agent:run"}),
    audit_label="t",
    username="t",
)
NS = namespace_for(OWNER, str(CID))
UPLOADED = "https://cdn.test/iclip/agent/uploads/my-scene.png"
SHOT1 = (
    "参考@{view01}，中景，平视，手持跟拍。模特A和模特B在红砖街区的人行道上并肩走向镜头。模特A低头看鞋说：",
    " 模特B侧头问：",
    " 音效：两人的脚步声与街道环境声。",
)
SHOT_EDIT = FilmTextEdit(
    "shot:video01Shots:1",
    parts=SHOT1,
    lines=(FilmLineEdit("line:hook", "改"), FilmLineEdit("line:reply", "软吗？")),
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


@pytest.fixture(autouse=True)
def retry_at_once(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("iclip.platform.outbound.media_check.RETRY_DELAY_SECONDS", 0.0)


async def _setup(
    files: dict[str, str],
    *,
    probe: ScriptedProbe | NoProbing | None = None,
    gen: GenerationService | None = None,
) -> tuple[ConversationFilmAdapter, RecordingStore, ScriptedProbe]:
    store = RecordingStore()
    for path, content in files.items():
        await store.write(NS, path, content)
    store.written.clear()
    used_probe = ScriptedProbe()
    return (
        ConversationFilmAdapter(store=store, probe=probe or used_probe, generation=gen),
        store,
        used_probe,
    )


def _frame_url(view: FilmView, node: str, group: int = 0) -> str | None:
    return next(f.url for f in view.groups[group].frames if f.node == node)


async def test_opening_the_page_checks_no_address_and_a_broken_image_still_shows() -> None:
    broken_img = "https://gone.test/model.jpg"
    no_probe, _, _ = await _setup(
        {FILM_PATH: FILM.replace(GIVEN_IMAGES[0], broken_img), RUN_PATH: RUN}, probe=NoProbing()
    )
    view = await no_probe.view(PRINCIPAL, OWNER, CID)
    assert (
        view is not None
        and view.problems == 0
        and broken_img in {f.url for g in view.groups for f in g.frames}
    )


async def test_a_film_with_problems_refuses_edits_until_the_director_fixes_it() -> None:
    bad_film, _, _ = await _setup(
        {
            FILM_PATH: FILM.replace(
                'aspect-ratio="3:4" resolution="2k"', 'aspect-ratio="3:4" size="2k"'
            )
        }
    )
    with pytest.raises(ValidationFailed, match="等 AI 导演改好"):
        await bad_film.edit_text(PRINCIPAL, OWNER, CID, [SHOT_EDIT], film_version=1)


async def test_a_text_edit_without_images_probes_nothing_and_writes_only_the_film() -> None:
    adapter, store, probe = await _setup({FILM_PATH: FILM, RUN_PATH: RUN})
    await adapter.edit_text(PRINCIPAL, OWNER, CID, [SHOT_EDIT], film_version=1)
    assert (probe.asked, store.written) == ([], [FILM_PATH])


async def test_an_image_inserted_into_text_no_video_uses_is_refused_without_probing() -> None:
    adapter, _, probe = await _setup({FILM_PATH: FILM, RUN_PATH: RUN})
    with pytest.raises(ValidationFailed, match="仅支持在视频描述文本中插入图片"):
        await adapter.edit_text(
            PRINCIPAL,
            OWNER,
            CID,
            [
                FilmTextEdit(
                    "value:view01Setting", text="街 @{scene}，角 @Image1。", images=(UPLOADED,)
                )
            ],
            film_version=1,
        )
    assert probe.asked == []


@pytest.mark.parametrize(
    "bad",
    [
        pytest.param(FetchFailed("404"), id="unreachable"),
        pytest.param("text/html", id="not-an-image"),
    ],
)
async def test_inserting_a_bad_image_into_text_writes_nothing(bad: FetchFailed | str) -> None:
    adapter, store, probe = await _setup({FILM_PATH: FILM, RUN_PATH: RUN})
    probe.answers[UPLOADED] = bad
    with pytest.raises(ValidationFailed):
        await adapter.edit_text(
            PRINCIPAL,
            OWNER,
            CID,
            [
                FilmTextEdit(
                    "value:video01Setting", text="街 @{scene}，角 @Image1。", images=(UPLOADED,)
                )
            ],
            film_version=1,
        )
    assert store.written == []


@pytest.mark.parametrize(
    "bad",
    [
        pytest.param(FetchFailed("502"), id="unreachable"),
        pytest.param("video/mp4", id="not-an-image"),
    ],
)
async def test_choosing_a_bad_image_writes_nothing(bad: FetchFailed | str) -> None:
    adapter, store, probe = await _setup({FILM_PATH: FILM, RUN_PATH: RUN})
    probe.answers[UPLOADED] = bad
    with pytest.raises(ValidationFailed):
        await adapter.choose_image(
            PRINCIPAL, OWNER, CID, node="scene", url=UPLOADED, film_version=1, run_version=1
        )
    assert store.written == []


async def test_choosing_a_view_writes_the_film_before_the_run() -> None:
    adapter, store, _ = await _setup({FILM_PATH: FILM_NO_VIEW04, RUN_PATH: RUN_NO_VIEW04})
    added = await adapter.choose_image(
        PRINCIPAL, OWNER, CID, node="view04", url=VIEW04, film_version=1, run_version=1
    )
    assert (
        store.written,
        added.film_version,
        added.run_version,
        _frame_url(added, "view04", 1),
    ) == ([FILM_PATH, RUN_PATH], 2, 2, VIEW04)


async def test_clearing_a_view_probes_nothing_and_writes_the_run_before_the_film() -> None:
    adapter, store, probe = await _setup({FILM_PATH: FILM, RUN_PATH: RUN})
    await adapter.choose_image(
        PRINCIPAL, OWNER, CID, node="view04", url=None, film_version=1, run_version=1
    )
    assert (probe.asked, store.written) == ([], [RUN_PATH, FILM_PATH])


@pytest.mark.parametrize(
    ("proj", "run", "url", "failing", "versions"),
    [
        pytest.param(
            FILM_NO_VIEW04, RUN_NO_VIEW04, VIEW04, RUN_PATH, (2, 1), id="choose-run-write-fails"
        ),
        pytest.param(FILM, RUN, None, FILM_PATH, (1, 2), id="clear-film-write-fails"),
    ],
)
async def test_a_view_choice_that_fails_halfway_leaves_its_group_blocked(
    proj: str, run: str, url: str | None, failing: str, versions: tuple[int, int]
) -> None:
    ad, st, _ = await _setup(
        {FILM_PATH: proj, RUN_PATH: run}, gen=cast("GenerationService", object())
    )
    st.failing = failing
    with pytest.raises(Conflict):
        await ad.choose_image(
            PRINCIPAL, OWNER, CID, node="view04", url=url, film_version=1, run_version=1
        )
    v = await ad.view(PRINCIPAL, OWNER, CID)
    assert v is not None and v.problems == 0 and _frame_url(v, "view04", 1) is None
    with pytest.raises(ValidationFailed, match=r"^以下参考图尚未选用：镜头 1；无法生成$"):
        await ad.generate_video(
            PRINCIPAL,
            OWNER,
            CID,
            video="video02",
            model="vendor-a-seedance-2-5",
            resolution="720p",
            generate_audio=True,
            draft=False,
            film_version=versions[0],
            run_version=versions[1],
        )
