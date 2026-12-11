from __future__ import annotations

import json
import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from iclip.common.errors import NotFound, ValidationFailed
from iclip.domains.generation.api import create_generations_router
from iclip.domains.generation.infra_sql import SqlGenerationRepository, SqlVideoModelChoiceStore
from iclip.domains.generation.models import (
    STATUS_FAILED,
    STATUS_PENDING,
    STATUS_SUBMITTED,
    STATUS_SUBMITTING,
    GenerationJob,
    GenerationOutput,
)
from iclip.domains.generation.render import PROVIDER_NAME as RENDER_PROVIDER
from iclip.domains.generation.schemas import (
    SubtitleSentence,
    SubtitleWord,
    VideoTransitionRequest,
)
from iclip.domains.generation.stored_requests import GenerationRequest
from iclip.domains.generation.video_model_groups import VideoModelGroups
from iclip.domains.identity.acting import ActAs
from iclip.domains.identity.infra_sql import SqlUserRepository
from iclip.domains.identity.public import Principal
from tests.helpers.app import app_with_principal, make_client
from tests.helpers.fork_lineage import complete, finished, make_user
from tests.helpers.generation import (
    IgnoredTakeaways,
    edit_range,
    film_image_service,
    image_request,
    make_composite,
    make_cut,
    make_edit,
    make_enhancement,
    make_job,
    make_music,
    make_subtitle,
    transition_request,
    trial_request,
    video_request,
    whole_film_request,
)


def query_client(engine: AsyncEngine, owner: uuid.UUID) -> httpx.AsyncClient:
    principal = Principal(
        kind="user", user_id=owner, permissions=frozenset({"generation:read"}), audit_label="reader"
    )
    app = app_with_principal(principal)
    act_as = ActAs(SqlUserRepository(async_sessionmaker(engine, expire_on_commit=False)))
    unassigned = VideoModelGroups(
        SqlVideoModelChoiceStore(engine), models=(), enhance_models=(), named_groups=()
    )
    app.include_router(
        create_generations_router(
            film_image_service(engine),
            act_as=act_as,
            takeaways=IgnoredTakeaways(),
            video_models=unassigned,
        )
    )
    return make_client(app)


async def insert_job(
    repo: SqlGenerationRepository,
    owner: uuid.UUID,
    request: GenerationRequest | None = None,
) -> GenerationJob:
    return await repo.create(make_job(request or video_request(), owner_user_id=owner))


async def test_state_machine_db_clock_status_guards_skip_unchanged_and_cascade_delete(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    other = await make_user(engine)

    # DB clock overwrites stale created_at; full video transition & request round-trip
    stale = datetime.now(UTC) - timedelta(days=365)
    req = video_request(reference_image_urls=["https://example.test/first.png"])
    job = await repo.create(make_job(req, owner_user_id=owner, created_at=stale))
    assert job.status == STATUS_PENDING and job.created_at.tzinfo is not None
    assert job.created_at > stale + timedelta(days=1)
    assert job.submitted_at is None and job.finished_at is None

    submitting = await repo.mark_submitting(job.id)
    assert submitting is not None and submitting.status == STATUS_SUBMITTING
    assert await repo.mark_submitting(job.id) is None
    submitted = await repo.mark_submitted(job.id, provider_task_id="t-1", provider_status="queued")
    assert submitted.status == STATUS_SUBMITTED and submitted.submitted_at is not None

    # skip_unchanged skips identical status and writes changed status
    assert (
        await repo.record_progress(
            job.id, provider_status="queued", only_if_status=STATUS_SUBMITTED, skip_unchanged=True
        )
        is None
    )
    running = await repo.record_progress(
        job.id, provider_status="running", only_if_status=STATUS_SUBMITTED, skip_unchanged=True
    )
    assert running is not None and (running.status, running.provider_status) == (
        STATUS_SUBMITTED,
        "running",
    )

    completed = await repo.mark_completed(
        job.id,
        output=GenerationOutput(
            url="https://cdn.test/v.mp4", watermark_url="https://cdn.test/v-wm.mp4"
        ),
        provider_status="succeeded",
    )
    assert completed is not None and completed.finished_at is not None
    assert completed.output.watermark_url == "https://cdn.test/v-wm.mp4"
    assert completed.submitted_at == submitted.submitted_at and completed.request == req

    # Sync completion backfills submitted_at & provider_task_id; duration only written if present
    img = await insert_job(repo, owner, image_request())
    await repo.mark_submitting(img.id)
    assert (
        await repo.record_progress(
            img.id, provider_status="processing", only_if_status=STATUS_SUBMITTING
        )
        is not None
    )
    done_img = await repo.mark_completed(
        img.id,
        output=GenerationOutput(url="https://cdn.test/out.png"),
        provider_status="succeeded",
        provider_task_id="img-1",
    )
    assert done_img is not None
    assert (done_img.provider_task_id, done_img.output.duration_ms) == ("img-1", None)
    assert done_img.submitted_at is not None
    assert (
        await repo.mark_failed(
            img.id,
            error_code="SUBMIT_INTERRUPTED",
            error_message="x",
            only_if_status=STATUS_SUBMITTING,
        )
        is None
    )
    assert (
        await repo.record_progress(
            img.id, provider_status="uploading", only_if_status=STATUS_SUBMITTING
        )
        is None
    )

    # Failed row blocks late mark_completed / mark_transcribed
    failed_job = await insert_job(repo, owner, image_request())
    await repo.mark_submitting(failed_job.id)
    failed = await repo.mark_failed(
        failed_job.id,
        error_code="SUBMIT_INTERRUPTED",
        error_message="不知道发出去没有",
        only_if_status=STATUS_SUBMITTING,
    )
    assert failed is not None and (failed.status, failed.error_code) == (
        STATUS_FAILED,
        "SUBMIT_INTERRUPTED",
    )
    assert (
        await repo.mark_completed(
            failed_job.id,
            output=GenerationOutput(url="https://cdn.test/late.png"),
            provider_status="succeeded",
            only_if_status=STATUS_SUBMITTING,
        )
        is None
    )
    assert (
        await repo.mark_transcribed(
            failed_job.id,
            sentences=(SubtitleSentence(start_ms=0, end_ms=500, text="迟到", speaker=None),),
            provider_status="succeeded",
            provider_task_id="req-1",
            only_if_status=STATUS_SUBMITTING,
        )
        is None
    )
    stored_failed = await repo.get(failed_job.id, owner=owner)
    assert (stored_failed.status, stored_failed.output) == (STATUS_FAILED, GenerationOutput())

    # Owner scoping & deleting owner cascades generations
    with pytest.raises(NotFound):
        await repo.get(job.id, owner=other)
    assert (await repo.get(job.id, owner=None)).id == job.id
    assert await repo.list_for_owner(owner=other, limit=10) == ()
    doomed_owner = await make_user(engine)
    doomed_job = await insert_job(repo, doomed_owner)
    async with engine.begin() as conn:
        await conn.execute(text("DELETE FROM iclip.users WHERE id = :id"), {"id": doomed_owner})
    with pytest.raises(NotFound):
        await repo.get(doomed_job.id, owner=None)


async def test_origin_filters_metadata_pagination_operation_and_shot_index(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    other = await make_user(engine)
    conv_id, task_id = uuid.uuid4(), uuid.uuid4()

    tagged = await repo.create(
        replace(
            make_job(
                video_request(),
                owner_user_id=owner,
                conversation_id=conv_id,
                shot_index=2,
                metadata={"path": "video_shot.json", "shot": 2, "frame": 1},
                task_id=task_id,
            ),
            model_group="mkt",
            upstream_model="mkt-seedance",
        )
    )
    edit = await repo.create(
        make_edit(
            tagged,
            owner_user_id=owner,
            conversation_id=conv_id,
            range_start_ms=0,
            range_end_ms=2500,
        )
    )
    composite = await repo.create(make_composite(edit, owner_user_id=owner))
    other_shot = await repo.create(
        make_job(video_request(), owner_user_id=owner, conversation_id=conv_id, shot_index=3)
    )
    tagged_only = await repo.create(
        make_job(
            video_request(), owner_user_id=owner, conversation_id=conv_id, metadata={"shot": 2}
        )
    )

    read_tagged = await repo.get(tagged.id, owner=owner)
    assert (
        read_tagged.conversation_id,
        read_tagged.task_id,
        read_tagged.shot_index,
        read_tagged.model_group,
        read_tagged.upstream_model,
    ) == (conv_id, task_id, 2, "mkt", "mkt-seedance")
    read_edit = await repo.get(edit.id, owner=owner)
    assert (
        read_edit.operation,
        read_edit.source_job_id,
        read_edit.root_job_id,
        read_edit.shot_index,
        *edit_range(read_edit),
    ) == ("generate", tagged.id, tagged.id, 2, 0, 2500)
    read_comp = await repo.get(composite.id, owner=owner)
    assert (
        read_comp.kind,
        read_comp.operation,
        read_comp.source_job_id,
        read_comp.root_job_id,
    ) == (
        "video",
        "compose",
        tagged.id,
        tagged.id,
    )
    assert (await repo.get(tagged_only.id, owner=owner)).shot_index is None
    assert [j.id for j in await repo.list_for_owner(owner=owner, limit=10, task_id=task_id)] == [
        tagged.id
    ]

    # Metadata containment, cursor paging, operation/source/root/shotIndex filters via HTTP
    def _coord(frame: int) -> dict[str, Any]:
        return {"path": "video_shot.json", "shot": 1, "frame": frame}

    f1 = await repo.create(
        make_job(image_request(metadata=_coord(1)), owner_user_id=owner, metadata=_coord(1))
    )
    f2 = await repo.create(
        make_job(image_request(metadata=_coord(1)), owner_user_id=owner, metadata=_coord(1))
    )
    f_other = await repo.create(
        make_job(image_request(metadata=_coord(2)), owner_user_id=owner, metadata=_coord(2))
    )
    foreign = await repo.create(
        make_job(image_request(metadata=_coord(1)), owner_user_id=other, metadata=_coord(1))
    )

    async with query_client(engine, owner) as http:

        async def listed(**filters: str) -> set[uuid.UUID]:
            resp = await http.get("/generations", params=filters)
            assert resp.status_code == 200, resp.text
            return {uuid.UUID(job["id"]) for job in resp.json()["items"]}

        async def page_before(before: uuid.UUID | None = None) -> httpx.Response:
            params = {
                "limit": "1",
                "kind": "image",
                "metadata": json.dumps({"shot": 1, "frame": 1}),
            }
            if before is not None:
                params["before"] = str(before)
            return await http.get("/generations", params=params)

        assert [j["id"] for j in (await page_before()).json()["items"]] == [str(f2.id)]
        assert [j["id"] for j in (await page_before(f2.id)).json()["items"]] == [str(f1.id)]
        assert (await page_before(f1.id)).json()["items"] == []
        assert (await page_before(foreign.id)).status_code == 404
        assert await listed(metadata=json.dumps({"shot": 1})) == {f1.id, f2.id, f_other.id}
        assert await listed(sourceJobId=str(tagged.id)) == {edit.id, composite.id}
        assert await listed(sourceJobId=str(edit.id)) == set()
        assert await listed(sourceJobId=str(tagged.id), operation="generate") == {edit.id}
        assert await listed(operation="compose") == {composite.id}
        assert await listed(rootJobId=str(tagged.id)) == {edit.id, composite.id}
        assert await listed(shotIndex="2") == {tagged.id, edit.id, composite.id}
        assert await listed(shotIndex="2", conversationId=str(uuid.uuid4())) == set()
        assert await listed(shotIndex="2", metadata=json.dumps({"frame": 1})) == {tagged.id}
        assert await listed(shotIndex="3") == {other_shot.id}
        assert await listed(shotIndex="4") == set()


async def test_in_flight_and_latest_master_exclude_non_take_kinds_and_handle_ties(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    queued_only, running, editing, composing, newest, composed, tied, nothing = (
        uuid.uuid4() for _ in range(8)
    )

    # In-flight phases: queued, running (submitting), editing, composing; non-take kinds excluded
    await repo.create(make_job(video_request(), owner_user_id=owner, conversation_id=queued_only))
    await repo.create(make_job(video_request(), owner_user_id=owner, conversation_id=running))
    submitting = await repo.create(
        make_job(video_request(), owner_user_id=owner, conversation_id=running)
    )
    await repo.mark_submitting(submitting.id)
    settled = await finished(repo, owner, newest, "take")
    edit_q = await repo.create(make_edit(settled, owner_user_id=owner, conversation_id=editing))
    comp_r = await repo.create(
        make_composite(edit_q, owner_user_id=owner, conversation_id=composing)
    )
    await repo.mark_submitting(comp_r.id)

    # Non-take kinds (image, music, subtitle, whole_film, enhance) never count as in-flight or master
    quiet_conv = uuid.uuid4()
    quiet_take = await finished(repo, owner, quiet_conv, "quiet-take")
    film = await complete(
        repo,
        await repo.create(
            make_job(
                whole_film_request(quiet_take.id),
                owner_user_id=owner,
                conversation_id=quiet_conv,
                provider=RENDER_PROVIDER,
            )
        ),
        "https://cdn.example.test/film.mp4",
    )
    for non_take in (
        make_job(image_request(), owner_user_id=owner, conversation_id=nothing),
        make_music(owner_user_id=owner, conversation_id=nothing),
        make_subtitle(quiet_take, conversation_id=nothing),
        make_enhancement(quiet_take, "1080p", owner_user_id=owner),
        make_enhancement(film, "1080p", owner_user_id=owner),
    ):
        row = await repo.create(non_take)
        await repo.mark_submitting(row.id)
    done_music = await repo.create(make_music(owner_user_id=owner, conversation_id=quiet_conv))
    await repo.mark_submitting(done_music.id)
    await repo.mark_completed(
        done_music.id,
        output=GenerationOutput(url="https://cdn.example.test/m.m4a", duration_ms=1000),
        provider_status="succeeded",
    )
    for src in (quiet_take, film):
        await complete(
            repo,
            await repo.create(make_enhancement(src, "720p", owner_user_id=owner)),
            "https://cdn.example.test/hd.mp4",
        )

    assert await repo.in_flight_by_conversation(owner=owner, kind="video") == {
        queued_only: "queued",
        running: "running",
        editing: "queued",
        composing: "running",
    }
    assert await repo.in_flight_by_conversation(owner=await make_user(engine), kind="video") == {}

    # Latest master picks newest completed take/composite, breaks ties by id, ignores edits/no-url
    started_first = await repo.create(
        make_job(video_request(), owner_user_id=owner, conversation_id=newest)
    )
    started_first = await complete(repo, started_first, "https://example.test/started-first.mp4")
    await complete(
        repo,
        await repo.create(make_edit(settled, owner_user_id=owner, conversation_id=newest)),
        "https://example.test/edit.mp4",
    )
    no_url = await finished(repo, owner, newest, "no-url")
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE iclip.generation_jobs SET output = NULLIF(output - 'url', '{}'::jsonb)"
                " WHERE id = :id"
            ),
            {"id": no_url.id},
        )
    base = await finished(repo, owner, composed, "base")
    comp_edit = await complete(
        repo,
        await repo.create(make_edit(base, owner_user_id=owner, conversation_id=composed)),
        "https://example.test/composed-edit.mp4",
    )
    composite = await complete(
        repo,
        await repo.create(make_composite(comp_edit, owner_user_id=owner, conversation_id=composed)),
        "https://example.test/composite.mp4",
    )
    pair = [await finished(repo, owner, tied, name) for name in ("tie-a", "tie-b")]
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE iclip.generation_jobs SET finished_at = :at"
                " WHERE id = ANY(CAST(:ids AS uuid[]))"
            ),
            {"at": datetime.now(UTC), "ids": [j.id for j in pair]},
        )
    tie_winner = max(pair, key=lambda j: j.id)

    assert await repo.latest_master_by_conversation(
        [quiet_conv, newest, composed, tied, nothing, uuid.uuid4()]
    ) == {
        quiet_conv: quiet_take.output.url,
        newest: started_first.output.url,
        composed: composite.output.url,
        tied: tie_winner.output.url,
    }
    assert await repo.latest_master_by_conversation([]) == {}


async def test_settled_cuts_output_shapes_validation_trials_transitions_and_output_urls(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    stale = datetime.now(UTC) - timedelta(days=365)

    # Settled cut rows land once on DB clock with SQL NULL request
    grid = await finished(repo, owner, uuid.uuid4(), "grid", image_request())
    first = make_cut(grid, created_at=stale, finished_at=stale)
    cells = [first, make_cut(grid)]
    landed = await repo.create_settled(cells)
    assert [j.id for j in landed] == [c.id for c in cells]
    assert {j.provider for j in landed} == {None}
    assert (
        await repo.create_settled(
            [replace(first, output=GenerationOutput(url="https://example.test/replaced.png"))]
        )
        == ()
    )
    stored_cut = await repo.get(first.id, owner=None)
    assert (stored_cut.operation, stored_cut.request, stored_cut.output.url) == (
        "cut",
        None,
        first.output.url,
    )
    assert stored_cut.created_at == stored_cut.finished_at
    assert stored_cut.created_at > stale + timedelta(days=1)
    async with engine.connect() as conn:
        assert (
            await conn.execute(
                text(
                    "SELECT bool_and(request IS NULL) FROM iclip.generation_jobs"
                    " WHERE operation = 'cut'"
                )
            )
        ).scalar_one() is True

    # Output JSONB stores only present keys; unknown key fails read; empty sentences is JSON array
    take = await finished(repo, owner, uuid.uuid4(), "take")
    subtitle = await repo.create(make_subtitle(take))
    empty_sub = await repo.create(make_subtitle(take))
    sentences = (
        SubtitleSentence(
            start_ms=0,
            end_ms=900,
            text="好。",
            speaker=None,
            words=(SubtitleWord(start_ms=0, end_ms=900, text="好", punctuation="。"),),
        ),
        SubtitleSentence(start_ms=900, end_ms=1500, text="走。", speaker=1),
    )
    await repo.mark_submitting(subtitle.id)
    done_sub = await repo.mark_transcribed(
        subtitle.id,
        sentences=sentences,
        provider_status="succeeded",
        provider_task_id="r",
        only_if_status=STATUS_SUBMITTING,
    )
    await repo.mark_submitting(empty_sub.id)
    await repo.mark_transcribed(
        empty_sub.id, sentences=(), provider_status="no_audio", provider_task_id="r0"
    )
    video = await repo.create(make_job(video_request(), owner_user_id=owner))
    full = GenerationOutput(
        url="https://cdn.test/v.mp4", watermark_url="https://cdn.test/v-wm.mp4", duration_ms=5040
    )
    await repo.mark_completed(video.id, output=full, provider_status="succeeded")
    pending = await insert_job(repo, owner, video_request())

    async with engine.connect() as conn:
        found = await conn.execute(
            text(
                "SELECT id, output FROM iclip.generation_jobs WHERE id = ANY(CAST(:ids AS uuid[]))"
            ),
            {"ids": [subtitle.id, empty_sub.id, video.id, pending.id]},
        )
        rows: dict[uuid.UUID, Any] = {row.id: row.output for row in found}
    assert rows[subtitle.id] == {
        "sentences": [
            {
                "start_ms": 0,
                "end_ms": 900,
                "text": "好。",
                "speaker": None,
                "words": [{"start_ms": 0, "end_ms": 900, "text": "好", "punctuation": "。"}],
            },
            {"start_ms": 900, "end_ms": 1500, "text": "走。", "speaker": 1, "words": []},
        ]
    }
    assert rows[empty_sub.id] == {"sentences": []}
    assert rows[video.id] == {
        "url": "https://cdn.test/v.mp4",
        "watermark_url": "https://cdn.test/v-wm.mp4",
        "duration_ms": 5040,
    }
    assert rows[pending.id] is None
    assert (
        done_sub is not None
        and (await repo.get(subtitle.id, owner=owner)).output.sentences == sentences
    )
    assert (await repo.get(video.id, owner=owner)).output == full
    assert (await repo.get(pending.id, owner=owner)).output == GenerationOutput()

    # Trial operation isolation, transition request round-trip, and output_urls batch lookup
    trial = await repo.create(make_job(trial_request(), owner_user_id=owner))
    assert (trial.kind, trial.operation, trial.request) == ("video", "trial", trial_request())
    assert [j.id for j in await repo.list_for_owner(owner=owner, limit=10, operation="trial")] == [
        trial.id
    ]
    assert trial.id not in {
        j.id for j in await repo.list_for_owner(owner=owner, limit=50, operation="generate")
    }

    trans_req = transition_request(left_job_id=take.id, right_job_id=video.id)
    transition = await repo.create(
        make_job(trans_req, owner_user_id=owner, source_job_id=take.id, root_job_id=take.id)
    )
    read_trans = await repo.get(transition.id, owner=owner)
    assert (
        isinstance(read_trans.request, VideoTransitionRequest) and read_trans.request == trans_req
    )
    assert await repo.output_urls([]) == {}
    assert await repo.output_urls([grid.id, pending.id, uuid.uuid4()]) == {grid.id: grid.output.url}

    # Corrupt output key fails read
    corrupt = await finished(repo, owner, uuid.uuid4(), "corrupt")
    async with engine.begin() as conn:
        await conn.execute(
            text(
                'UPDATE iclip.generation_jobs SET output = output || \'{"output_url": "x"}\''
                " WHERE id = :id"
            ),
            {"id": corrupt.id},
        )
    with pytest.raises(ValidationFailed, match="生成产出的形状不合法"):
        await repo.get(corrupt.id, owner=owner)
