from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

import pytest
from iclip_video.film_view import FilmImagePrompt, FilmView
from iclip_video.iclip_studio.film.film import FILM_PATH, RUN_PATH
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.app.conversation_film import ConversationFilmAdapter
from iclip.app.film_images import FILM_NODE_KEY
from iclip.common.errors import Conflict, ValidationFailed
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import STATUS_COMPLETED, GenerationJob, GenerationOutput
from iclip.domains.generation.schemas import KIND_IMAGE, KIND_VIDEO, MAX_PROMPT_CHARS
from iclip.domains.identity.models import Principal
from iclip.platform.outbound.guard import FetchFailed
from iclip.platform.runtime_api.file_store.namespace import namespace_for
from iclip.platform.runtime_api.file_store.store import FileEntry
from tests.helpers.file_store import FakeFileStore, WorkspaceOver
from tests.helpers.film import (
    EXPECTED,
    FILM,
    FILM_NO_VIEW04,
    GENERATED,
    RUN,
    RUN_NO_VIEW04,
    SHOE_FRONT,
    VIEW04,
    run_of,
)
from tests.helpers.fork_lineage import make_user
from tests.helpers.generation import film_image_service, image_request, make_job
from tests.helpers.media_probe import ScriptedProbe
from tests.helpers.model_groups import assign_video_models

GENERATED_SCENE = "https://cdn.test/scene-generated.png"
NO_SCENE = RUN.replace('  <use output="scene.image" image={scene-v1}/>\n', "")


class _Workspace(WorkspaceOver):
    """写到 ``failing`` 这个文件时报冲突，像它刚被别人改过。"""

    failing: str | None = None

    async def write(
        self, namespace: str, path: str, content: str, *, expected_version: int | None = None
    ) -> FileEntry:
        if path == self.failing:
            raise Conflict(path)
        return await super().write(namespace, path, content, expected_version=expected_version)


@dataclass
class _Page:
    adapter: ConversationFilmAdapter
    store: _Workspace
    probe: ScriptedProbe
    repo: SqlGenerationRepository
    owner: uuid.UUID
    principal: Principal
    conversation: uuid.UUID
    namespace: str

    async def submitted(self, job_id: uuid.UUID) -> GenerationJob:
        return await self.repo.get(job_id, owner=self.owner)

    async def all_jobs(self) -> tuple[GenerationJob, ...]:
        return await self.repo.list_for_owner(owner=self.owner, limit=50)

    async def view(self) -> FilmView:
        found = await self.adapter.view(self.principal, self.owner, self.conversation)
        assert found is not None
        return found

    async def content(self, path: str) -> str | None:
        stored = await self.store.read(self.namespace, path)
        return None if stored is None else stored.content


@pytest.fixture(autouse=True)
def _retry_at_once(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("iclip.platform.outbound.media_check.RETRY_DELAY_SECONDS", 0.0)


async def _page(
    engine: AsyncEngine,
    files: dict[str, str],
    *,
    owner: uuid.UUID | None = None,
    with_generation: bool = True,
    image_models: Sequence[str] = ("nano_banana_pro", "gpt-image-2.5"),
) -> _Page:
    owner_id = owner or await make_user(engine)
    principal = Principal(
        kind="user",
        user_id=owner_id,
        permissions=frozenset({"agent:read", "agent:run"}),
        audit_label="tester",
        username="tester",
    )
    conversation = uuid.uuid4()
    namespace = namespace_for(owner_id, str(conversation))
    store = _Workspace(FakeFileStore())
    for path, content in files.items():
        await store.write(namespace, path, content)
    probe = ScriptedProbe()
    repo = SqlGenerationRepository(engine)
    generation = None
    if with_generation:
        generation = film_image_service(engine, image_models=image_models)
        await assign_video_models(engine, ["vendor-a-seedance-2-5"])
    adapter = ConversationFilmAdapter(store=store, probe=probe, generation=generation)
    return _Page(adapter, store, probe, repo, owner_id, principal, conversation, namespace)


def _frame_url(view: FilmView, node: str, group: int = 0) -> str | None:
    return next(frame.url for frame in view.groups[group].frames if frame.node == node)


async def _generate_image(
    made: _Page,
    node: str,
    *,
    run_version: int | None = 1,
    prompt: FilmImagePrompt | None = None,
) -> uuid.UUID:
    return await made.adapter.generate_image(
        made.principal,
        made.owner,
        made.conversation,
        node=node,
        prompt=prompt,
        film_version=1,
        run_version=run_version,
    )


async def _generate_video(
    made: _Page,
    video: str,
    *,
    draft: bool = False,
    resolution: str = "720p",
    film_version: int = 1,
    run_version: int = 1,
) -> uuid.UUID:
    return await made.adapter.generate_video(
        made.principal,
        made.owner,
        made.conversation,
        video=video,
        model="vendor-a-seedance-2-5",
        resolution=resolution,
        generate_audio=True,
        draft=draft,
        film_version=film_version,
        run_version=run_version,
    )


async def test_film_image_generation_submits_with_prompts_references_and_without_mutating_files(
    engine: AsyncEngine,
) -> None:
    made = await _page(engine, {FILM_PATH: FILM, RUN_PATH: NO_SCENE})
    await made.repo.create(
        make_job(
            image_request(),
            status=STATUS_COMPLETED,
            owner_user_id=made.owner,
            conversation_id=made.conversation,
            metadata={FILM_NODE_KEY: "scene"},
            output=GenerationOutput(url=GENERATED_SCENE),
        )
    )

    scene_job = await made.submitted(await _generate_image(made, "scene"))
    assert (scene_job.kind, scene_job.provider, scene_job.metadata) == (
        KIND_IMAGE,
        "gpt-image-2.5",
        {FILM_NODE_KEY: "scene"},
    )
    assert scene_job.request is not None
    assert scene_job.request.model_dump()["prompt"] == EXPECTED["images"]["scene"]["prompt"]
    assert scene_job.conversation_id == made.conversation
    assert await made.content(RUN_PATH) == NO_SCENE
    assert _frame_url(await made.view(), "scene") is None

    with pytest.raises(ValidationFailed):
        await _generate_image(
            made, "scene", prompt=FilmImagePrompt("x" * (MAX_PROMPT_CHARS + 1), ())
        )
    assert await made.content(RUN_PATH) == NO_SCENE

    full = await _page(engine, {FILM_PATH: FILM, RUN_PATH: RUN}, owner=made.owner)
    view02 = await full.submitted(await _generate_image(full, "view02"))
    assert view02.request is not None
    sent = view02.request.model_dump()
    assert sent["prompt"] == EXPECTED["images"]["view02"]["prompt"]
    assert sent["reference_image_urls"] == EXPECTED["images"]["view02"]["input_str_list"]
    assert sorted(full.probe.asked) == sorted(set(sent["reference_image_urls"]))

    full.probe.asked.clear()
    edited = FilmImagePrompt("只要鞋，不要人。", (SHOE_FRONT,))
    one_off = await full.submitted(await _generate_image(full, "view02", prompt=edited))
    assert one_off.request is not None
    one_off_sent = one_off.request.model_dump()
    assert (one_off_sent["prompt"], one_off_sent["reference_image_urls"]) == (
        "只要鞋，不要人。",
        [SHOE_FRONT],
    )
    assert full.probe.asked == [SHOE_FRONT], "查的是编辑器里给的参考图，不是文件里那一份"
    assert await full.content(FILM_PATH) == FILM

    await _generate_image(full, "personB")
    assert await full.content(RUN_PATH) == RUN
    assert _frame_url(await full.view(), "personB") == GENERATED["personB"]


async def test_film_image_generation_refuses_broken_refs_missing_deps_bad_nodes_and_stale_versions(
    engine: AsyncEngine,
) -> None:
    made = await _page(engine, {FILM_PATH: FILM, RUN_PATH: RUN})
    references = EXPECTED["images"]["view02"]["input_str_list"]
    made.probe.answers[references[0]] = FetchFailed("超时")
    made.probe.answers[references[1]] = "text/html"
    with pytest.raises(ValidationFailed) as raised:
        await _generate_image(made, "view02")
    assert "第 1 张" in str(raised.value) and "第 2 张" in str(raised.value)

    for node, models in (
        ("shoeFrontPhoto", ("nano_banana_pro", "gpt-image-2.5")),
        ("capture", ("nano_banana_pro", "gpt-image-2.5")),
        ("scene", ("nano_banana_pro",)),
    ):
        scoped = await _page(
            engine, {FILM_PATH: FILM, RUN_PATH: RUN}, owner=made.owner, image_models=models
        )
        with pytest.raises(ValidationFailed):
            await _generate_image(scoped, node)

    without_gen = await _page(
        engine, {FILM_PATH: FILM, RUN_PATH: RUN}, owner=made.owner, with_generation=False
    )
    with pytest.raises(ValidationFailed):
        await _generate_image(without_gen, "scene")

    with pytest.raises(Conflict):
        await _generate_image(made, "scene", run_version=None)

    missing_ref = await _page(
        engine, {FILM_PATH: FILM, RUN_PATH: run_of("no-personB")}, owner=made.owner
    )
    for prompt in (None, FilmImagePrompt("只要鞋。", (SHOE_FRONT,))):
        with pytest.raises(ValidationFailed, match=r"^以下参考图尚未选用：personB；无法生成$"):
            await _generate_image(missing_ref, "view01", prompt=prompt)

    assert await made.all_jobs() == ()


async def test_film_video_generation_submits_full_and_draft_and_guards_references(
    engine: AsyncEngine,
) -> None:
    made = await _page(engine, {FILM_PATH: FILM, RUN_PATH: RUN})

    job = await made.submitted(await _generate_video(made, "video01"))
    assert (job.kind, job.shot_index, job.metadata) == (KIND_VIDEO, 1, {FILM_NODE_KEY: "video01"})
    assert job.request is not None
    sent = job.request.model_dump()
    expected = EXPECTED["states"]["both"]["video01"]
    assert sent["reference_image_urls"] == expected["images"]
    assert (sent["seconds"], sent["aspect_ratio"], sent["resolution"]) == (18, "16:9", "720p")
    assert sent["shot"]["global_settings"] == expected["shot"]["global_settings"]
    assert [item["prompt"] for item in sent["shot"]["timeline"]] == [
        item["prompt"] for item in expected["shot"]["timeline"]
    ]
    assert "{这一双，走起来很轻。}" in sent["prompt"]
    assert sorted(made.probe.asked) == sorted(set(expected["images"]))
    assert sent["provider_options"] is None

    draft = await made.submitted(
        await _generate_video(made, "video01", draft=True, resolution="480p")
    )
    assert draft.request is not None
    draft_sent = draft.request.model_dump()
    assert (draft_sent["provider_options"], draft_sent["resolution"]) == ({"draft": True}, "480p")
    assert (draft.kind, draft.operation, draft.shot_index) == (KIND_VIDEO, "generate", 1)

    with pytest.raises(ValidationFailed):
        await _generate_video(made, "personB")

    broken = await _page(engine, {FILM_PATH: FILM, RUN_PATH: RUN}, owner=made.owner)
    broken.probe.answers[expected["images"][2]] = "video/mp4"
    with pytest.raises(ValidationFailed, match="第 3 张"):
        await _generate_video(broken, "video01")

    missing = await _page(
        engine, {FILM_PATH: FILM, RUN_PATH: run_of("no-personB")}, owner=made.owner
    )
    with pytest.raises(ValidationFailed, match="personB"):
        await _generate_video(missing, "video01")
    video02 = await missing.submitted(await _generate_video(missing, "video02"))
    assert video02.shot_index == 2


@pytest.mark.parametrize(
    ("film", "run", "url", "failing", "versions"),
    [
        pytest.param(
            FILM_NO_VIEW04, RUN_NO_VIEW04, VIEW04, RUN_PATH, (2, 1), id="choose-run-write-fails"
        ),
        pytest.param(FILM, RUN, None, FILM_PATH, (1, 2), id="clear-film-write-fails"),
    ],
)
async def test_a_view_choice_that_fails_halfway_leaves_its_group_blocked(
    engine: AsyncEngine,
    film: str,
    run: str,
    url: str | None,
    failing: str,
    versions: tuple[int, int],
) -> None:
    made = await _page(engine, {FILM_PATH: film, RUN_PATH: run})
    made.store.failing = failing
    with pytest.raises(Conflict):
        await made.adapter.choose_image(
            made.principal,
            made.owner,
            made.conversation,
            node="view04",
            url=url,
            film_version=1,
            run_version=1,
        )

    view = await made.view()
    assert (view.problems, view.film_version, view.run_version) == (0, *versions)
    assert _frame_url(view, "view04", 1) is None
    with pytest.raises(ValidationFailed, match=r"^以下参考图尚未选用：镜头 1；无法生成$"):
        await _generate_video(made, "video02", film_version=versions[0], run_version=versions[1])
    assert await made.all_jobs() == ()
