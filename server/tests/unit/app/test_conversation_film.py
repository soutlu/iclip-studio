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
    "参考@Image8，中景，平视，手持跟拍。模特A和模特B在红砖街区的人行道上并肩走向镜头。模特A低头看鞋说：",
    " 模特B侧头问：",
    " 音效：两人的脚步声与街道环境声。",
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


async def test_view_probing_guards_and_write_order_with_halfway_conflict() -> None:
    # View never probes; broken film blocks edits; text & rejected shared edits skip probing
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

    bad_film, _, _ = await _setup(
        {
            FILM_PATH: FILM.replace(
                'aspect-ratio="3:4" resolution="2k"', 'aspect-ratio="3:4" size="2k"'
            )
        }
    )
    edit = FilmTextEdit(
        "shot:video01Shots:1",
        parts=SHOT1,
        lines=(FilmLineEdit("line:hook", "改"), FilmLineEdit("line:reply", "软吗？")),
    )
    with pytest.raises(ValidationFailed, match="等 AI 导演改好"):
        await bad_film.edit_text(PRINCIPAL, OWNER, CID, [edit], film_version=1)

    adapter, store, probe = await _setup({FILM_PATH: FILM, RUN_PATH: RUN})
    await adapter.edit_text(PRINCIPAL, OWNER, CID, [edit], film_version=1)
    assert (probe.asked, store.written) == ([], [FILM_PATH])
    with pytest.raises(ValidationFailed, match="无法插入图片"):
        await adapter.edit_text(
            PRINCIPAL,
            OWNER,
            CID,
            [FilmTextEdit("value:videoCapture", text="拍 @Image11。", images=(UPLOADED,))],
            film_version=2,
        )
    assert probe.asked == []

    # Unreachable/non-image insert or choose writes nothing
    for bad in (FetchFailed("404"), "text/html"):
        fresh, fstore, fprobe = await _setup({FILM_PATH: FILM, RUN_PATH: RUN})
        fprobe.answers[UPLOADED] = bad
        with pytest.raises(ValidationFailed):
            await fresh.edit_text(
                PRINCIPAL,
                OWNER,
                CID,
                [
                    FilmTextEdit(
                        "value:video01Setting", text="街 @Image7，角 @Image11。", images=(UPLOADED,)
                    )
                ],
                film_version=1,
            )
        assert fstore.written == []
    for bad in (FetchFailed("502"), "video/mp4"):
        fresh, fstore, fprobe = await _setup({FILM_PATH: FILM, RUN_PATH: RUN})
        fprobe.answers[UPLOADED] = bad
        with pytest.raises(ValidationFailed):
            await fresh.choose_image(
                PRINCIPAL, OWNER, CID, node="scene", url=UPLOADED, film_version=1, run_version=1
            )
        assert fstore.written == []

    # Two-file write order (choose: film->run; clear: run->film without probing)
    add_ad, add_st, _ = await _setup({FILM_PATH: FILM_NO_VIEW04, RUN_PATH: RUN_NO_VIEW04})
    added = await add_ad.choose_image(
        PRINCIPAL, OWNER, CID, node="view04", url=VIEW04, film_version=1, run_version=1
    )
    assert (
        add_st.written,
        added.film_version,
        added.run_version,
        _frame_url(added, "view04", 1),
    ) == ([FILM_PATH, RUN_PATH], 2, 2, VIEW04)

    clr_ad, clr_st, clr_pr = await _setup({FILM_PATH: FILM, RUN_PATH: RUN})
    await clr_ad.choose_image(
        PRINCIPAL, OWNER, CID, node="view04", url=None, film_version=1, run_version=1
    )
    assert (clr_pr.asked, clr_st.written) == ([], [RUN_PATH, FILM_PATH])

    # Halfway conflict leaves valid view with missing ref that blocks generation
    for proj, run, url, failing, versions in (
        (FILM_NO_VIEW04, RUN_NO_VIEW04, VIEW04, RUN_PATH, (2, 1)),
        (FILM, RUN, None, FILM_PATH, (1, 2)),
    ):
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
