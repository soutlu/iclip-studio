from __future__ import annotations

import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_SUBMITTED,
    GenerationJob,
    GenerationOutput,
)
from iclip.domains.generation.provider import ProviderError, ProviderSubmission
from iclip.domains.generation.schemas import SubtitleRequest, SubtitleSentence, SubtitleWord
from iclip.domains.generation.service import ProviderTarget
from iclip.domains.identity.acting import placeholder_email
from iclip.domains.identity.rbac import ACT_AS_PERMISSION
from tests.helpers.generation import (
    FAKE_SUBTITLE_PROVIDER,
    FixedLineage,
    image_request,
    make_composite,
    make_edit,
    make_job,
    make_subtitle,
    trial_request,
    video_request,
)
from tests.helpers.generation_world import build_world, make_api_key, make_principal

TAKE_URL = "https://cdn.test/video/take.mp4"
TAKE_WATERMARK_URL = "https://cdn.test/video/take-wm.mp4"
COMPOSITE_URL = "https://cdn.test/video/composite.mp4"
MODEL = "qwen-audio-3.1-asr-flash"
SUBTITLES = ProviderTarget(provider=FAKE_SUBTITLE_PROVIDER, model=MODEL)

SENTENCES = (
    SubtitleSentence(
        start_ms=100,
        end_ms=1800,
        text="第一句。",
        speaker=0,
        words=(
            SubtitleWord(start_ms=100, end_ms=900, text="第一"),
            SubtitleWord(start_ms=900, end_ms=1800, text="句", punctuation="。"),
        ),
    ),
    SubtitleSentence(start_ms=2000, end_ms=3000, text="第二句。", speaker=None),
)


def _completed_take(**fields: Any) -> GenerationJob:
    fields.setdefault("output", GenerationOutput(url=TAKE_URL, watermark_url=TAKE_WATERMARK_URL))
    fields.setdefault("finished_at", datetime.now(UTC))
    return make_job(video_request(), status=STATUS_COMPLETED, **fields)


async def test_subtitle_queue_handles_sentences_empty_and_failure(engine: AsyncEngine) -> None:
    t1, t2, t3 = _completed_take(), _completed_take(), _completed_take()
    s1, s2, s3 = make_subtitle(t1), make_subtitle(t2), make_subtitle(t3)

    w1 = await build_world(
        engine,
        [t1, s1],
        subtitles=SUBTITLES,
        asr_submission=ProviderSubmission(
            provider_task_id="req-1", provider_status="succeeded", sentences=SENTENCES
        ),
    )
    await w1.queue.run_submit(str(s1.id))
    stored1 = await w1.repo.get(s1.id, owner=None)
    assert (stored1.status, stored1.output.sentences, stored1.output.url) == (
        STATUS_COMPLETED,
        SENTENCES,
        None,
    )
    assert stored1.provider_task_id == "req-1"
    assert w1.tasks("generation.poll") == []

    w2 = await build_world(
        engine,
        [t2, s2],
        subtitles=SUBTITLES,
        asr_submission=ProviderSubmission(
            provider_task_id=str(s2.id), provider_status="no_audio", sentences=()
        ),
    )
    await w2.queue.run_submit(str(s2.id))
    stored2 = await w2.repo.get(s2.id, owner=None)
    assert (stored2.status, stored2.output.sentences) == (STATUS_COMPLETED, ())

    w3 = await build_world(
        engine,
        [t3, s3],
        subtitles=SUBTITLES,
        asr_submission=ProviderError("等不到结果", code="PROVIDER_RESULT_UNKNOWN", retryable=True),
    )
    await w3.queue.run_submit(str(s3.id))
    await w3.queue.run_submit(str(s3.id))
    stored3 = await w3.repo.get(s3.id, owner=None)
    assert (stored3.status, stored3.error_code, stored3.error_message) == (
        STATUS_FAILED,
        "PROVIDER_RESULT_UNKNOWN",
        "等不到结果",
    )
    assert w3.asr.submit_calls == [s3.id]
    assert w3.tasks("generation.submit", FAKE_SUBTITLE_PROVIDER) == []


async def test_transcribing_own_take_and_composite(engine: AsyncEngine) -> None:
    owner = await make_principal(engine, "generation:submit")
    conversation, task = uuid.uuid4(), uuid.uuid4()
    take = _completed_take(owner_user_id=owner.user_id, conversation_id=conversation)
    composite = make_composite(
        make_edit(take),
        owner_user_id=owner.user_id,
        conversation_id=conversation,
        status=STATUS_COMPLETED,
        output=GenerationOutput(url=COMPOSITE_URL),
    )
    world = await build_world(engine, [take, composite], subtitles=SUBTITLES)

    async with world.client(owner) as http:
        r_take = await http.post(
            "/generations/subtitles",
            json={
                "sourceJobId": str(take.id),
                "conversationId": str(conversation),
                "taskId": str(task),
                "metadata": {"film": "春季上新"},
            },
        )
        r_comp = await http.post(
            "/generations/subtitles",
            json={"sourceJobId": str(composite.id), "conversationId": str(conversation)},
        )

    assert r_take.status_code == 202, r_take.text
    assert r_comp.status_code == 202, r_comp.text
    by_source = {job.source_job_id: job for job in await world.by_kind("subtitle")}
    sub_take, sub_comp = by_source[take.id], by_source[composite.id]
    gen = r_take.json()["generation"]
    assert (gen["id"], gen["kind"], gen["status"], gen["sourceUrl"]) == (
        str(sub_take.id),
        "subtitle",
        "pending",
        TAKE_URL,
    )
    assert gen["sentences"] is None and gen["outputUrl"] is None
    assert (sub_take.owner_user_id, sub_take.conversation_id, sub_take.task_id) == (
        owner.user_id,
        conversation,
        task,
    )
    assert sub_take.metadata == {"film": "春季上新"}
    assert sub_take.request == SubtitleRequest(model=MODEL, video_url=TAKE_URL)
    assert sub_comp.request == SubtitleRequest(model=MODEL, video_url=COMPOSITE_URL)
    assert len(world.tasks("generation.submit", FAKE_SUBTITLE_PROVIDER)) == 2
    assert world.cleared.calls == []


async def test_inherited_take_transcribed_into_fork_only_when_readable(engine: AsyncEngine) -> None:
    forker = await make_principal(engine, "generation:submit")
    source, fork = uuid.uuid4(), uuid.uuid4()
    forked_at = datetime.now(UTC)
    inherited = _completed_take(
        conversation_id=source,
        created_at=forked_at - timedelta(minutes=2),
        finished_at=forked_at - timedelta(minutes=1),
    )
    for idx, readable in enumerate((False, True)):
        world = await build_world(
            engine,
            [inherited] if idx == 0 else [],
            subtitles=SUBTITLES,
            lineage=FixedLineage({fork: ((source, forked_at),)}, readable=readable),
        )
        async with world.client(forker) as http:
            response = await http.post(
                "/generations/subtitles",
                json={"sourceJobId": str(inherited.id), "conversationId": str(fork)},
            )
        assert response.status_code == (202 if readable else 404), response.text
        if readable:
            (subtitle,) = await world.by_kind("subtitle")
            assert (subtitle.conversation_id, subtitle.owner_user_id, subtitle.source_job_id) == (
                fork,
                forker.user_id,
                inherited.id,
            )
        else:
            assert await world.by_kind("subtitle") == []


async def test_subtitle_rejects_unreadable_non_master_unconfigured_and_missing_perm(
    engine: AsyncEngine,
) -> None:
    me = await make_principal(engine, "generation:submit")
    reader = await make_principal(engine, "generation:read")
    conversation = uuid.uuid4()
    own_take = _completed_take(owner_user_id=me.user_id, conversation_id=None)
    others_take = _completed_take(conversation_id=conversation)
    elsewhere_take = _completed_take(owner_user_id=me.user_id, conversation_id=uuid.uuid4())
    non_masters = [
        replace(
            make_edit(own_take),
            owner_user_id=me.user_id,
            conversation_id=None,
            status=STATUS_COMPLETED,
            output=GenerationOutput(url=TAKE_URL),
        ),
        make_job(
            image_request(),
            owner_user_id=me.user_id,
            status=STATUS_COMPLETED,
            output=GenerationOutput(url="https://a/b.png"),
        ),
        make_job(video_request(), owner_user_id=me.user_id, status=STATUS_SUBMITTED),
        make_job(video_request(), owner_user_id=me.user_id, status=STATUS_FAILED),
        make_subtitle(
            own_take,
            owner_user_id=me.user_id,
            conversation_id=None,
            status=STATUS_COMPLETED,
            output=GenerationOutput(sentences=SENTENCES),
        ),
        make_job(
            trial_request(),
            owner_user_id=me.user_id,
            status=STATUS_COMPLETED,
            output=GenerationOutput(url=TAKE_URL),
            finished_at=datetime.now(UTC),
        ),
    ]
    seeded_jobs = [own_take, others_take, elsewhere_take, *non_masters]
    world = await build_world(engine, seeded_jobs, subtitles=SUBTITLES)
    seeded = {job.id for job in seeded_jobs}

    async with world.client(me) as http:
        for target_id in (uuid.uuid4(), others_take.id, elsewhere_take.id):
            r404 = await http.post(
                "/generations/subtitles",
                json={"sourceJobId": str(target_id), "conversationId": str(conversation)},
            )
            assert r404.status_code == 404, r404.text
        for bad in non_masters:
            r422 = await http.post("/generations/subtitles", json={"sourceJobId": str(bad.id)})
            assert r422.status_code == 422, r422.text
            assert "素材片" in r422.json()["detail"]

    async with world.client(reader) as http:
        assert (
            await http.post("/generations/subtitles", json={"sourceJobId": str(own_take.id)})
        ).status_code == 403

    disabled = await build_world(engine, subtitles=None)
    async with disabled.client(me) as http:
        r_off = await http.post("/generations/subtitles", json={"sourceJobId": str(own_take.id)})
        assert r_off.status_code == 422 and r_off.json()["detail"]

    assert await world.new_jobs(seeded) == []


async def test_subtitle_settles_author_via_act_as_and_rejects_impersonation(
    engine: AsyncEngine,
) -> None:
    world = await build_world(engine, subtitles=SUBTITLES)
    sara = await world.users.ensure_by_name("Sara.Hong", email=placeholder_email("Sara.Hong"))
    take = _completed_take(owner_user_id=sara)
    from tests.helpers.generation_world import seed_job

    await seed_job(engine, take)
    key = await make_api_key(engine, "generation:submit", ACT_AS_PERMISSION)
    sara_principal = await make_principal(engine, "generation:submit", user_id=sara)
    body = {"sourceJobId": str(take.id)}

    async with world.client(key) as http:
        nameless = await http.post("/generations/subtitles", json=body)
        acting = await http.post("/generations/subtitles", json={**body, "userName": "Sara.Hong"})
    async with world.client(sara_principal) as http:
        someone_else = await http.post("/generations/subtitles", json={**body, "userName": "bob"})

    assert nameless.status_code == 422
    assert acting.status_code == 202, acting.text
    (subtitle,) = await world.by_kind("subtitle")
    assert (subtitle.owner_user_id, subtitle.api_key_id) == (sara, key.api_key_id)
    assert someone_else.status_code == 422


async def test_finished_subtitle_reads_back_by_id_kind_source_and_conversation(
    engine: AsyncEngine,
) -> None:
    me = await make_principal(engine, "generation:read")
    for sentences in (SENTENCES, ()):
        conversation = uuid.uuid4()
        take = _completed_take(owner_user_id=me.user_id, conversation_id=conversation)
        subtitle = make_subtitle(
            take,
            status=STATUS_COMPLETED,
            output=GenerationOutput(sentences=sentences),
            finished_at=datetime.now(UTC),
        )
        world = await build_world(engine, [take, subtitle], subtitles=SUBTITLES)

        async with world.client(me) as http:
            single = await http.get(f"/generations/{subtitle.id}")
            by_kind = await http.get(f"/generations?kind=subtitle&sourceJobId={take.id}")
            by_conversation = await http.get(f"/generations?conversationId={conversation}")
            as_video_task = await http.get(f"/generations/video/{subtitle.id}")

        assert single.status_code == 200, single.text
        generation = single.json()["generation"]
        expected = (
            [
                {
                    "startMs": 100,
                    "endMs": 1800,
                    "text": "第一句。",
                    "speaker": 0,
                    "words": [
                        {"startMs": 100, "endMs": 900, "text": "第一", "punctuation": ""},
                        {"startMs": 900, "endMs": 1800, "text": "句", "punctuation": "。"},
                    ],
                },
                {"startMs": 2000, "endMs": 3000, "text": "第二句。", "speaker": None, "words": []},
            ]
            if sentences
            else []
        )
        assert generation["status"] == STATUS_COMPLETED and generation["sentences"] == expected
        assert (generation["outputUrl"], generation["sourceJobId"], generation["sourceUrl"]) == (
            None,
            str(take.id),
            TAKE_URL,
        )
        assert [item["id"] for item in by_kind.json()["items"]] == [str(subtitle.id)]
        assert by_kind.json()["items"][0]["sentences"] == expected
        assert {item["id"] for item in by_conversation.json()["items"]} == {
            str(take.id),
            str(subtitle.id),
        }
        assert as_video_task.status_code == 404
