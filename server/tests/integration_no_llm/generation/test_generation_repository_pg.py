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
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_PENDING,
    STATUS_SUBMITTED,
    STATUS_SUBMITTING,
    GenerationJob,
    GenerationOutput,
)
from iclip.domains.generation.schemas import (
    SubtitleSentence,
    SubtitleWord,
    VideoTransitionRequest,
)
from iclip.domains.generation.stored_requests import GenerationRequest
from iclip.domains.identity.acting import ActAs
from iclip.domains.identity.infra_sql import SqlUserRepository
from iclip.domains.identity.public import Principal
from tests.helpers.app import app_with_principal, make_client
from tests.helpers.fork_lineage import complete, finished, make_user
from tests.helpers.generation import (
    edit_range,
    film_image_service,
    image_request,
    make_composite,
    make_cut,
    make_edit,
    make_job,
    make_subtitle,
    transition_request,
    trial_request,
    video_request,
)


def query_client(
    engine: AsyncEngine, repo: SqlGenerationRepository, owner: uuid.UUID
) -> httpx.AsyncClient:
    principal = Principal(
        kind="user", user_id=owner, permissions=frozenset({"generation:read"}), audit_label="reader"
    )
    app = app_with_principal(principal)
    act_as = ActAs(SqlUserRepository(async_sessionmaker(engine, expire_on_commit=False)))
    app.include_router(create_generations_router(film_image_service(engine), act_as=act_as))
    return make_client(app)


async def insert_job(
    repo: SqlGenerationRepository,
    owner: uuid.UUID,
    request: GenerationRequest | None = None,
) -> GenerationJob:
    return await repo.create(make_job(request or video_request(), owner_user_id=owner))


async def test_timestamps_come_from_the_database_clock(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    stale = datetime.now(UTC) - timedelta(days=365)

    job = await repo.create(make_job(video_request(), owner_user_id=owner, created_at=stale))

    assert job.status == STATUS_PENDING
    assert job.created_at.tzinfo is not None
    assert job.created_at > stale + timedelta(days=1), "应用传进来的时刻被数据库改写了"
    assert job.submitted_at is None and job.finished_at is None


async def test_state_transitions_round_trip_through_the_table(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    request = video_request(reference_image_urls=["https://example.test/first.png"])
    job = await insert_job(repo, owner, request)

    submitting = await repo.mark_submitting(job.id)
    assert submitting is not None and submitting.status == STATUS_SUBMITTING
    assert await repo.mark_submitting(job.id) is None, "只有还在排队的才改成提交中"
    submitted = await repo.mark_submitted(job.id, provider_task_id="t-1", provider_status="queued")
    assert submitted.status == STATUS_SUBMITTED
    assert submitted.submitted_at is not None

    running = await repo.record_progress(job.id, provider_status="running")
    assert running is not None
    assert running.provider_status == "running"
    assert running.status == STATUS_SUBMITTED, "还在跑不改状态"

    completed = await repo.mark_completed(
        job.id,
        output=GenerationOutput(
            url="https://cdn.test/v.mp4", watermark_url="https://cdn.test/v-wm.mp4"
        ),
        provider_status="succeeded",
    )
    assert completed is not None
    assert completed.finished_at is not None
    assert completed.output.watermark_url == "https://cdn.test/v-wm.mp4"
    assert completed.submitted_at == submitted.submitted_at, "别把发出去的时刻改成拿到结果的时刻"
    assert completed.request == request, "请求体读回来必须还是原来那个"


async def test_sync_result_backfills_the_submitted_moment(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    job = await insert_job(repo, owner, image_request())

    await repo.mark_submitting(job.id)
    completed = await repo.mark_completed(
        job.id,
        output=GenerationOutput(url="https://cdn.test/out.png"),
        provider_status="succeeded",
        provider_task_id="img-1",
    )
    assert completed is not None
    assert completed.provider_task_id == "img-1", "对账 id 错过这一步就永远没人写它"
    assert completed.submitted_at is not None


async def test_status_guard_blocks_stale_transitions_and_allows_matching(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)

    done_job = await insert_job(repo, owner, image_request())
    await repo.mark_submitting(done_job.id)
    reported = await repo.record_progress(
        done_job.id, provider_status="processing", only_if_status=STATUS_SUBMITTING
    )
    assert reported is not None and reported.provider_status == "processing"
    await repo.mark_completed(
        done_job.id,
        output=GenerationOutput(url="https://cdn.test/out.png"),
        provider_status="succeeded",
    )
    assert (
        await repo.mark_failed(
            done_job.id,
            error_code="SUBMIT_INTERRUPTED",
            error_message="不知道发出去没有",
            only_if_status=STATUS_SUBMITTING,
        )
        is None
    )
    assert (
        await repo.record_progress(
            done_job.id, provider_status="uploading", only_if_status=STATUS_SUBMITTING
        )
        is None
    )
    stored_done = await repo.get(done_job.id, owner=owner)
    assert (stored_done.status, stored_done.output.url, stored_done.provider_status) == (
        STATUS_COMPLETED,
        "https://cdn.test/out.png",
        "succeeded",
    )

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


async def test_polling_skips_an_unchanged_upstream_status_and_writes_a_changed_one(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    job = await insert_job(repo, owner, video_request())
    await repo.mark_submitting(job.id)
    await repo.mark_submitted(job.id, provider_task_id="t-1", provider_status="queued")

    unchanged = await repo.record_progress(
        job.id, provider_status="queued", only_if_status=STATUS_SUBMITTED, skip_unchanged=True
    )
    changed = await repo.record_progress(
        job.id, provider_status="running", only_if_status=STATUS_SUBMITTED, skip_unchanged=True
    )

    assert unchanged is None, "状态没变就不写"
    assert changed is not None and changed.provider_status == "running"
    assert (await repo.get(job.id, owner=owner)).provider_status == "running"


async def test_reads_are_scoped_to_the_owner(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    mine = await make_user(engine)
    theirs = await make_user(engine)
    job = await insert_job(repo, theirs)

    with pytest.raises(NotFound):
        await repo.get(job.id, owner=mine)
    assert (await repo.get(job.id, owner=theirs)).id == job.id
    assert (await repo.get(job.id, owner=None)).id == job.id, "治理者视角不过滤"

    assert await repo.list_for_owner(owner=mine, limit=10) == ()
    assert len(await repo.list_for_owner(owner=None, limit=10)) == 1


async def test_origin_and_model_group_round_trip_and_filter_by_conversation(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    conversation_id, task_id = uuid.uuid4(), uuid.uuid4()
    tagged = await repo.create(
        replace(
            make_job(
                video_request(),
                owner_user_id=owner,
                conversation_id=conversation_id,
                metadata={"path": "video_shot.json", "shot": 3},
                task_id=task_id,
            ),
            model_group="mkt",
            upstream_model="mkt-seedance",
        )
    )
    await insert_job(repo, owner)

    read_back = await repo.get(tagged.id, owner=owner)
    assert (
        read_back.conversation_id,
        read_back.metadata,
        read_back.task_id,
        read_back.model_group,
        read_back.upstream_model,
    ) == (
        conversation_id,
        {"path": "video_shot.json", "shot": 3},
        task_id,
        "mkt",
        "mkt-seedance",
    )

    listed = await repo.list_for_owner(owner=owner, limit=10, conversation_id=conversation_id)
    assert [job.id for job in listed] == [tagged.id]
    by_task = await repo.list_for_owner(owner=owner, limit=10, task_id=task_id)
    assert [job.id for job in by_task] == [tagged.id]
    assert len(await repo.list_for_owner(owner=owner, limit=10)) == 2, "不给就是不筛"


async def test_deleting_the_owner_takes_their_generations_with_it(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    job = await insert_job(repo, owner)

    async with engine.begin() as conn:
        await conn.execute(text("DELETE FROM iclip.users WHERE id = :id"), {"id": owner})
    with pytest.raises(NotFound):
        await repo.get(job.id, owner=None)


async def test_metadata_containment_filtering_pagination_and_owner_scope(
    engine: AsyncEngine,
) -> None:
    def coordinate(frame: int) -> dict[str, Any]:
        return {"path": "video_shot.json", "shot": 1, "frame": frame}

    def edit(frame: int, owner_id: uuid.UUID) -> GenerationJob:
        return make_job(
            image_request(metadata=coordinate(frame)),
            owner_user_id=owner_id,
            metadata=coordinate(frame),
        )

    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    other = await make_user(engine)
    first = await repo.create(edit(1, owner))
    second = await repo.create(edit(1, owner))
    other_frame = await repo.create(edit(2, owner))
    await repo.create(make_job(owner_user_id=owner))
    foreign = await repo.create(edit(1, other))

    async with query_client(engine, repo, owner) as http:

        async def page_before(before: uuid.UUID | None = None) -> httpx.Response:
            params = {
                "limit": "1",
                "kind": "image",
                "metadata": json.dumps({"shot": 1, "frame": 1}),
            }
            if before is not None:
                params["before"] = str(before)
            return await http.get("/generations", params=params)

        page = await page_before()
        assert page.status_code == 200, page.text
        assert [job["id"] for job in page.json()["items"]] == [str(second.id)]
        assert [job["id"] for job in (await page_before(second.id)).json()["items"]] == [
            str(first.id)
        ]
        assert (await page_before(first.id)).json()["items"] == []
        assert (await page_before(foreign.id)).status_code == 404
        by_shot = await http.get("/generations", params={"metadata": json.dumps({"shot": 1})})
        assert {job["id"] for job in by_shot.json()["items"]} == {
            str(first.id),
            str(second.id),
            str(other_frame.id),
        }
    assert (await repo.get(second.id, owner=owner)).request == second.request


async def test_in_flight_by_conversation_summarises_unfinished_video_jobs(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    queued_only, running, settled, images_only, editing, composing = (
        uuid.uuid4() for _ in range(6)
    )

    await repo.create(make_job(video_request(), owner_user_id=owner, conversation_id=queued_only))
    await repo.create(make_job(video_request(), owner_user_id=owner, conversation_id=running))
    submitted = await repo.create(
        make_job(video_request(), owner_user_id=owner, conversation_id=running)
    )
    await repo.mark_submitting(submitted.id)
    finished_job = await repo.create(
        make_job(video_request(), owner_user_id=owner, conversation_id=settled)
    )
    await repo.mark_completed(
        finished_job.id,
        output=GenerationOutput(url="https://cdn.example.test/a.mp4"),
        provider_status="succeeded",
    )
    await repo.create(make_job(image_request(), owner_user_id=owner, conversation_id=images_only))
    edit = await repo.create(make_edit(finished_job, owner_user_id=owner, conversation_id=editing))
    composite = await repo.create(
        make_composite(edit, owner_user_id=owner, conversation_id=composing)
    )
    await repo.mark_submitting(composite.id)

    phases = await repo.in_flight_by_conversation(owner=owner, kind="video")

    assert phases == {
        queued_only: "queued",
        running: "running",
        editing: "queued",
        composing: "running",
    }
    assert await repo.in_flight_by_conversation(owner=await make_user(engine), kind="video") == {}


async def test_latest_master_by_conversation_takes_each_conversations_newest_master(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    newest, composed, tied, nothing = (uuid.uuid4() for _ in range(4))

    started_first = await repo.create(
        make_job(video_request(), owner_user_id=owner, conversation_id=newest)
    )
    take = await finished(repo, owner, newest, "take")
    started_first = await complete(repo, started_first, "https://example.test/started-first.mp4")
    await complete(
        repo,
        await repo.create(make_edit(take, owner_user_id=owner, conversation_id=newest)),
        "https://example.test/edit.mp4",
    )
    failed = await repo.create(
        make_job(video_request(), owner_user_id=owner, conversation_id=newest)
    )
    await repo.mark_failed(failed.id, error_code="UPSTREAM_FAILED", error_message="上游拒了")
    await repo.create(make_job(video_request(), owner_user_id=owner, conversation_id=newest))
    await finished(repo, owner, newest, "image", image_request())
    no_address = await finished(repo, owner, newest, "no-address")
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE iclip.generation_jobs SET output = NULLIF(output - 'url', '{}'::jsonb)"
                " WHERE id = :id"
            ),
            {"id": no_address.id},
        )

    base = await finished(repo, owner, composed, "base")
    edit = await complete(
        repo,
        await repo.create(make_edit(base, owner_user_id=owner, conversation_id=composed)),
        "https://example.test/composed-edit.mp4",
    )
    composite = await complete(
        repo,
        await repo.create(make_composite(edit, owner_user_id=owner, conversation_id=composed)),
        "https://example.test/composite.mp4",
    )

    pair = [await finished(repo, owner, tied, name) for name in ("tie-a", "tie-b")]
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE iclip.generation_jobs SET finished_at = :at"
                " WHERE id = ANY(CAST(:ids AS uuid[]))"
            ),
            {"at": datetime.now(UTC), "ids": [job.id for job in pair]},
        )
    tie_winner = max(pair, key=lambda job: job.id)

    await finished(repo, owner, nothing, "nothing-image", image_request())
    await finished(repo, owner, uuid.uuid4(), "outsider")

    latest = await repo.latest_master_by_conversation(
        [newest, composed, tied, nothing, uuid.uuid4()]
    )

    assert latest == {
        newest: started_first.output.url,
        composed: composite.output.url,
        tied: tie_winner.output.url,
    }
    assert await repo.latest_master_by_conversation([]) == {}


async def test_operation_source_and_range_round_trip_and_filter(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    take = await repo.create(make_job(video_request(), owner_user_id=owner))
    edit = await repo.create(
        make_edit(take, owner_user_id=owner, range_start_ms=0, range_end_ms=2500)
    )
    composite = await repo.create(make_composite(edit, owner_user_id=owner))
    other_edit = await repo.create(make_edit(take, owner_user_id=owner))
    other_take = await repo.create(make_job(video_request(), owner_user_id=owner))
    unrelated_edit = await repo.create(make_edit(other_take, owner_user_id=owner))

    read_back = await repo.get(edit.id, owner=owner)
    assert (
        read_back.operation,
        read_back.source_job_id,
        read_back.root_job_id,
        *edit_range(read_back),
    ) == ("generate", take.id, take.id, 0, 2500)
    assert read_back.request == edit.request
    stored = await repo.get(composite.id, owner=owner)
    assert (stored.kind, stored.operation, stored.source_job_id, stored.root_job_id) == (
        "video",
        "compose",
        take.id,
        take.id,
    )
    assert stored.request == composite.request

    async with query_client(engine, repo, owner) as http:

        async def listed(**filters: str) -> set[uuid.UUID]:
            response = await http.get("/generations", params=filters)
            assert response.status_code == 200, response.text
            return {uuid.UUID(job["id"]) for job in response.json()["items"]}

        assert await listed(sourceJobId=str(take.id)) == {edit.id, other_edit.id, composite.id}
        assert await listed(sourceJobId=str(edit.id)) == set(), "合成的来源是基底，不是夹入的编辑段"
        assert await listed(sourceJobId=str(take.id), operation="generate") == {
            edit.id,
            other_edit.id,
        }
        assert await listed(operation="compose") == {composite.id}
        assert await listed(rootJobId=str(take.id)) == {edit.id, other_edit.id, composite.id}
        assert await listed(operation="generate", rootJobId=str(take.id)) == {
            edit.id,
            other_edit.id,
        }
        assert await listed(operation="generate") == {
            take.id,
            edit.id,
            other_edit.id,
            other_take.id,
            unrelated_edit.id,
        }


async def test_shot_index_round_trips_and_filters_alongside_the_coordinates(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    conversation = uuid.uuid4()
    take = await repo.create(
        make_job(
            video_request(),
            owner_user_id=owner,
            conversation_id=conversation,
            shot_index=2,
            metadata={"frame": 1},
        )
    )
    edit = await repo.create(make_edit(take, owner_user_id=owner, conversation_id=conversation))
    other_shot = await repo.create(
        make_job(video_request(), owner_user_id=owner, conversation_id=conversation, shot_index=3)
    )
    tagged_only = await repo.create(
        make_job(
            video_request(), owner_user_id=owner, conversation_id=conversation, metadata={"shot": 2}
        )
    )

    assert (await repo.get(take.id, owner=owner)).shot_index == 2
    assert (await repo.get(edit.id, owner=owner)).shot_index == 2
    assert (await repo.get(tagged_only.id, owner=owner)).shot_index is None

    async with query_client(engine, repo, owner) as http:

        async def listed(**filters: str) -> set[uuid.UUID]:
            response = await http.get("/generations", params=filters)
            assert response.status_code == 200, response.text
            return {uuid.UUID(job["id"]) for job in response.json()["items"]}

        assert await listed(shotIndex="2") == {take.id, edit.id}
        assert await listed(shotIndex="2", conversationId=str(uuid.uuid4())) == set()
        assert await listed(shotIndex="2", metadata=json.dumps({"frame": 1})) == {take.id}
        assert await listed(shotIndex="3") == {other_shot.id}
        assert await listed(shotIndex="4") == set()


async def test_duration_is_written_only_when_completion_brings_one(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    take = await repo.create(make_job(video_request(), owner_user_id=owner))
    edit = await repo.create(make_edit(take, owner_user_id=owner))
    composite = await repo.create(make_composite(edit, owner_user_id=owner))
    image = await insert_job(repo, owner, image_request())

    await repo.mark_submitting(composite.id)
    measured = await repo.mark_completed(
        composite.id,
        output=GenerationOutput(url="https://cdn.test/master.mp4", duration_ms=7040),
        provider_status="completed",
        only_if_status=STATUS_SUBMITTING,
    )
    await repo.mark_completed(
        image.id,
        output=GenerationOutput(url="https://cdn.test/out.png"),
        provider_status="succeeded",
    )

    assert measured is not None and measured.output.duration_ms == 7040
    stored = await repo.get(composite.id, owner=owner)
    assert stored.output.duration_ms == 7040
    assert (await repo.get(image.id, owner=owner)).output.duration_ms is None


async def test_settled_rows_land_once_on_the_database_clock_without_a_request(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    stale = datetime.now(UTC) - timedelta(days=365)
    grid = await finished(repo, owner, uuid.uuid4(), "grid", image_request())
    first = make_cut(grid, created_at=stale, finished_at=stale)
    cells = [first, make_cut(grid)]

    landed = await repo.create_settled(cells)
    again = await repo.create_settled(
        [replace(first, output=GenerationOutput(url="https://example.test/replaced.png"))]
    )

    assert [job.id for job in landed] == [cell.id for cell in cells]
    assert again == ()
    stored = await repo.get(first.id, owner=None)
    assert (stored.operation, stored.request, stored.output.url) == (
        "cut",
        None,
        first.output.url,
    )
    assert {job.provider for job in landed} == {None}, "切图不交给执行方"
    assert stored.created_at == stored.finished_at
    assert stored.created_at > stale + timedelta(days=1), "应用传进来的时刻被数据库改写了"
    async with engine.connect() as conn:
        nulls = (
            await conn.execute(
                text(
                    "SELECT bool_and(request IS NULL) FROM iclip.generation_jobs "
                    "WHERE operation = 'cut'"
                )
            )
        ).scalar_one()
    assert nulls is True, "没有请求落的是 SQL NULL，不是 JSON null"


async def test_an_output_round_trips_and_stores_only_its_present_top_level_keys(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    conversation = uuid.uuid4()
    take = await finished(repo, owner, conversation, "take")
    subtitle = await repo.create(make_subtitle(take))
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
    done = await repo.mark_transcribed(
        subtitle.id,
        sentences=sentences,
        provider_status="succeeded",
        provider_task_id="r",
        only_if_status=STATUS_SUBMITTING,
    )
    video = await repo.create(make_job(video_request(), owner_user_id=owner))
    full = GenerationOutput(
        url="https://cdn.test/v.mp4", watermark_url="https://cdn.test/v-wm.mp4", duration_ms=5040
    )
    await repo.mark_completed(video.id, output=full, provider_status="succeeded")
    pending = await repo.create(make_job(video_request(), owner_user_id=owner))

    async with engine.connect() as conn:
        found = await conn.execute(
            text(
                "SELECT id, output FROM iclip.generation_jobs WHERE id = ANY(CAST(:ids AS uuid[]))"
            ),
            {"ids": [subtitle.id, video.id, pending.id]},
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
    assert rows[video.id] == {
        "url": "https://cdn.test/v.mp4",
        "watermark_url": "https://cdn.test/v-wm.mp4",
        "duration_ms": 5040,
    }
    assert rows[pending.id] is None
    assert done is not None and done.output == GenerationOutput(sentences=sentences)
    assert (await repo.get(subtitle.id, owner=owner)).output.sentences == sentences
    assert [
        job.id
        for job in await repo.list_for_owner(
            owner=owner, limit=10, kind="subtitle", source_job_id=take.id
        )
    ] == [subtitle.id]
    assert (await repo.get(video.id, owner=owner)).output == full
    assert (await repo.get(pending.id, owner=owner)).output == GenerationOutput()


async def test_an_output_with_an_unknown_key_fails_to_read(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    take = await finished(repo, owner, uuid.uuid4(), "take")
    async with engine.begin() as conn:
        await conn.execute(
            text(
                'UPDATE iclip.generation_jobs SET output = output || \'{"output_url": "x"}\''
                " WHERE id = :id"
            ),
            {"id": take.id},
        )

    with pytest.raises(ValidationFailed, match="生成产出的形状不合法"):
        await repo.get(take.id, owner=owner)


async def test_a_trial_is_stored_as_its_own_operation_and_read_back_like_a_take(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    trial = await repo.create(make_job(trial_request(), owner_user_id=owner))
    take = await repo.create(make_job(video_request(), owner_user_id=owner))

    read = await repo.get(trial.id, owner=owner)
    takes = await repo.list_for_owner(owner=owner, limit=10, operation="generate")
    trials = await repo.list_for_owner(owner=owner, limit=10, operation="trial")

    assert (read.kind, read.operation) == ("video", "trial")
    assert read.request == trial_request()
    assert [job.id for job in takes] == [take.id], "按 generate 筛不含试生成"
    assert [job.id for job in trials] == [trial.id]


async def test_a_transition_reads_back_as_a_transition_not_an_edit(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    left = await repo.create(make_job(video_request(), owner_user_id=owner))
    right = await repo.create(make_job(video_request(), owner_user_id=owner))
    stored = transition_request(left_job_id=left.id, right_job_id=right.id)
    transition = await repo.create(
        make_job(stored, owner_user_id=owner, source_job_id=left.id, root_job_id=left.id)
    )

    read = await repo.get(transition.id, owner=owner)

    assert (read.kind, read.operation, read.source_job_id) == ("video", "generate", left.id)
    assert isinstance(read.request, VideoTransitionRequest)
    assert read.request == stored


async def test_output_urls_answer_only_for_rows_that_have_one(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    done = await finished(repo, owner, uuid.uuid4(), "done", image_request())
    pending = await insert_job(repo, owner, image_request())

    assert await repo.output_urls([]) == {}
    assert await repo.output_urls([done.id, pending.id, uuid.uuid4()]) == {done.id: done.output.url}
