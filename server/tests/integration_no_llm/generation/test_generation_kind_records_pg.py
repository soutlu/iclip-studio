from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_SUBMITTING,
    GenerationJob,
    GenerationOutput,
)
from iclip.domains.generation.render import PROVIDER_NAME as RENDER_PROVIDER
from iclip.domains.generation.schemas import (
    KIND_VIDEO,
    OPERATION_ENHANCE,
    DubbedLine,
    DubbingLine,
    DubbingUploadReference,
    MusicRequest,
    VideoDraftCompletionRequest,
    VideoGenerationIn,
    generation_out,
)
from tests.helpers.fork_lineage import complete, finished, make_user
from tests.helpers.generation import (
    MUSIC_PROMPT,
    draft_completion_request,
    make_dubbing,
    make_enhancement,
    make_job,
    make_music,
    make_subtitle,
    video_request,
    whole_film_request,
)

MUSIC_URL = "https://cdn.example.test/iclip/agent/generated-music/m.m4a"
TAKE_URL = "https://cdn.example.test/take.mp4"
VOICE_URL = "https://cdn.example.test/iclip/agent/uploads/voice.wav"
DUBBING_URL = "https://cdn.example.test/iclip/agent/generated-dubbing/d.m4a"
HD_URL = "https://cdn.example.test/hd.mp4"
HD_WATERMARK_URL = "https://cdn.example.test/hd-wm.mp4"

DUBBING_LINES = [
    DubbingLine(start_ms=0, end_ms=1_500, text="These shoes are light."),
    DubbingLine(start_ms=1_600, end_ms=2_400, text="Really light."),
]
DUBBING_RESULTS = (
    DubbedLine(index=0, speed=1.125, trimmed=False),
    DubbedLine(index=1, speed=1.25, trimmed=True),
)


async def completed_take(
    repo: SqlGenerationRepository, owner: uuid.UUID, conversation: uuid.UUID | None = None
) -> GenerationJob:
    take = await repo.create(
        make_job(video_request(), owner_user_id=owner, conversation_id=conversation)
    )
    done = await repo.mark_completed(
        take.id,
        output=GenerationOutput(url=TAKE_URL, watermark_url="https://cdn.example.test/take-wm.mp4"),
        provider_status="succeeded",
    )
    assert done is not None
    return done


def draft_request() -> VideoGenerationIn:
    return video_request(resolution="480p", provider_options={"draft": True})


async def stored_request(engine: AsyncEngine, job_id: uuid.UUID) -> dict[str, Any]:
    async with engine.connect() as conn:
        payload = (
            await conn.execute(
                text("SELECT request FROM iclip.generation_jobs WHERE id = :id"), {"id": job_id}
            )
        ).scalar_one()
    assert isinstance(payload, dict)
    return payload


async def test_generated_music_round_trips_its_request_address_and_duration(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    conversation = uuid.uuid4()

    created = await repo.create(make_music(owner_user_id=owner, conversation_id=conversation))
    assert created.request == MusicRequest(model="qwen-audio-3.1-tts-next", prompt=MUSIC_PROMPT)
    await repo.mark_submitting(created.id)
    done = await repo.mark_completed(
        created.id,
        output=GenerationOutput(url=MUSIC_URL, duration_ms=31_500),
        provider_status="succeeded",
        provider_task_id="req-7",
        only_if_status=STATUS_SUBMITTING,
    )

    assert done is not None
    assert (done.status, done.output.url, done.output.duration_ms) == (
        STATUS_COMPLETED,
        MUSIC_URL,
        31_500,
    )
    assert (await repo.get(created.id, owner=owner)).request == created.request
    listed = await repo.list_for_owner(
        owner=owner, limit=10, kind="audio", conversation_id=conversation
    )
    assert [job.id for job in listed] == [created.id]


async def test_a_dubbing_record_round_trips_its_request_track_and_per_line_results(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    conversation = uuid.uuid4()
    take = await completed_take(repo, owner, conversation)
    upload_id = uuid.uuid4()
    job = make_dubbing(
        take,
        DUBBING_LINES,
        duration_ms=3_000,
        reference=DubbingUploadReference(kind="upload", upload_id=upload_id, url=VOICE_URL),
    )

    created = await repo.create(job)
    await repo.mark_submitting(created.id)
    done = await repo.mark_completed(
        created.id,
        output=GenerationOutput(url=DUBBING_URL, duration_ms=3_000, dubbed_lines=DUBBING_RESULTS),
        provider_status="succeeded",
        provider_task_id=str(created.id),
        only_if_status=STATUS_SUBMITTING,
    )

    assert done is not None
    read = await repo.get(created.id, owner=owner)
    assert read.request == job.request
    assert (read.status, read.output.url, read.output.dubbed_lines) == (
        STATUS_COMPLETED,
        DUBBING_URL,
        DUBBING_RESULTS,
    )
    assert [
        item.id
        for item in await repo.list_for_owner(
            owner=owner, limit=10, kind="dubbing", source_job_id=take.id
        )
    ] == [created.id]
    assert await repo.list_for_owner(owner=owner, limit=10, kind="audio") == ()
    out = generation_out(read, source_address=TAKE_URL).model_dump(mode="json", by_alias=True)
    assert out["dubbedLines"] == [
        {"index": 0, "speed": 1.125, "trimmed": False},
        {"index": 1, "speed": 1.25, "trimmed": True},
    ]
    assert out["request"]["reference"] == {
        "kind": "upload",
        "uploadId": str(upload_id),
        "url": VOICE_URL,
    }


async def test_no_voice_over_is_stored_as_an_empty_array(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    created = await repo.create(make_subtitle(await completed_take(repo, owner)))
    await repo.mark_submitting(created.id)

    await repo.mark_transcribed(
        created.id, sentences=(), provider_status="no_audio", provider_task_id=str(created.id)
    )

    async with engine.connect() as conn:
        stored = (
            await conn.execute(
                text(
                    "SELECT jsonb_typeof(output -> 'sentences') FROM iclip.generation_jobs"
                    " WHERE id = :id"
                ),
                {"id": created.id},
            )
        ).scalar_one()
    assert stored == "array"
    read = await repo.get(created.id, owner=owner)
    assert read.output.sentences == ()
    out = generation_out(read, source_address=None).model_dump(mode="json", by_alias=True)
    assert out["sentences"] == [], "接口给空数组"


async def test_a_completion_reads_back_as_one_and_a_draft_stores_no_draft_keys(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    conversation = uuid.uuid4()
    draft = await finished(repo, owner, conversation, "draft", draft_request(), shot_index=2)
    completion = await repo.create(
        make_job(
            draft_completion_request(draft.id), owner_user_id=owner, conversation_id=conversation
        )
    )

    read = await repo.get(completion.id, owner=owner)
    assert isinstance(read.request, VideoDraftCompletionRequest)
    assert read.request == completion.request
    assert (read.source_job_id, read.root_job_id) == (None, None)
    read_draft = await repo.get(draft.id, owner=owner)
    assert type(read_draft.request) is VideoGenerationIn
    stored_draft = await stored_request(engine, draft.id)
    assert stored_draft["provider_options"] == {"draft": True}
    assert "draft_job_id" not in stored_draft and "draft_task_id" not in stored_draft


async def test_completions_of_a_draft_are_scoped_to_conversation_or_loose(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    me, someone = await make_user(engine), await make_user(engine)
    here, there = uuid.uuid4(), uuid.uuid4()
    draft = await finished(repo, me, here, "draft", draft_request())
    other_draft = await finished(repo, me, here, "other-draft", draft_request())

    first = await repo.create(
        make_job(draft_completion_request(draft.id), owner_user_id=me, conversation_id=here)
    )
    await repo.mark_failed(first.id, error_code="X", error_message="不行")
    second = await repo.create(
        make_job(draft_completion_request(draft.id), owner_user_id=someone, conversation_id=here)
    )
    await repo.create(
        make_job(draft_completion_request(draft.id), owner_user_id=me, conversation_id=there)
    )
    loose = await repo.create(make_job(draft_completion_request(draft.id), owner_user_id=me))
    await repo.create(
        make_job(draft_completion_request(other_draft.id), owner_user_id=me, conversation_id=here)
    )
    await repo.create(make_job(video_request(), owner_user_id=me, conversation_id=here))

    assert [job.id for job in await repo.draft_completions_of(draft.id, conversation_id=here)] == [
        second.id,
        first.id,
    ]
    assert [job.id for job in await repo.draft_completions_of(draft.id, conversation_id=None)] == [
        loose.id
    ]
    assert await repo.draft_completions_of(uuid.uuid4(), conversation_id=here) == ()


async def test_enhancements_round_trip_and_list_newest_first(engine: AsyncEngine) -> None:
    repo = SqlGenerationRepository(engine)
    me, someone = await make_user(engine), await make_user(engine)
    take = await finished(repo, me, uuid.uuid4(), "take", shot_index=4)
    other = await finished(repo, me, uuid.uuid4(), "other")
    film = await complete(
        repo,
        await repo.create(
            make_job(
                whole_film_request(take.id),
                owner_user_id=me,
                conversation_id=uuid.uuid4(),
                provider=RENDER_PROVIDER,
            )
        ),
        "https://cdn.example.test/film.mp4",
    )

    for source in (take, film):
        created = await repo.create(make_enhancement(source, owner_user_id=me))
        await repo.mark_submitting(created.id)
        await repo.mark_submitted(created.id, provider_task_id="e-1", provider_status="queued")
        await repo.mark_completed(
            created.id,
            output=GenerationOutput(url=HD_URL, watermark_url=HD_WATERMARK_URL),
            provider_status="succeeded",
        )
        read = await repo.get(created.id, owner=me)
        assert (read.kind, read.operation, read.source_job_id, read.root_job_id) == (
            KIND_VIDEO,
            OPERATION_ENHANCE,
            source.id,
            None,
        )
        assert read.request == created.request and read.shot_index == source.shot_index
        assert (read.status, read.output.url, read.output.watermark_url) == (
            STATUS_COMPLETED,
            HD_URL,
            HD_WATERMARK_URL,
        )

    first = await repo.create(make_enhancement(other, "1080p", owner_user_id=someone))
    await repo.mark_failed(first.id, error_code="X", error_message="不行")
    second = await repo.create(make_enhancement(other, "720p", owner_user_id=me))
    third = await repo.create(make_enhancement(other, "1080p", owner_user_id=me))
    await repo.create(make_subtitle(other))

    found = await repo.enhancements_of(other.id)
    assert [job.id for job in found] == [third.id, second.id, first.id]
    assert found[-1].status == STATUS_FAILED
    assert await repo.enhancements_of(uuid.uuid4()) == ()


async def test_non_take_kinds_do_not_count_as_videos_in_flight_or_masters(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    owner = await make_user(engine)
    quiet, busy = uuid.uuid4(), uuid.uuid4()
    take = await completed_take(repo, owner, quiet)
    film = await complete(
        repo,
        await repo.create(
            make_job(
                whole_film_request(take.id),
                owner_user_id=owner,
                conversation_id=quiet,
                provider=RENDER_PROVIDER,
            )
        ),
        "https://cdn.example.test/film.mp4",
    )

    for pending_job in (
        make_music(owner_user_id=owner, conversation_id=quiet),
        make_subtitle(take),
    ):
        await repo.create(pending_job)
    for running_job in (
        make_music(owner_user_id=owner, conversation_id=busy),
        make_subtitle(take, conversation_id=busy),
        make_enhancement(take, "1080p", owner_user_id=owner),
        make_enhancement(film, "1080p", owner_user_id=owner),
    ):
        created = await repo.create(running_job)
        await repo.mark_submitting(created.id)
    done_music = await repo.create(make_music(owner_user_id=owner, conversation_id=quiet))
    await repo.mark_submitting(done_music.id)
    await repo.mark_completed(
        done_music.id,
        output=GenerationOutput(url=MUSIC_URL, duration_ms=1000),
        provider_status="succeeded",
    )
    done_sub = await repo.create(make_subtitle(take))
    await repo.mark_submitting(done_sub.id)
    await repo.mark_transcribed(
        done_sub.id, sentences=(), provider_status="succeeded", provider_task_id="r"
    )
    for source in (take, film):
        done_hd = await repo.create(make_enhancement(source, "720p", owner_user_id=owner))
        await complete(repo, done_hd, HD_URL)

    assert await repo.in_flight_by_conversation(owner=owner, kind="video") == {}
    assert await repo.latest_master_by_conversation([quiet, busy]) == {quiet: TAKE_URL}
