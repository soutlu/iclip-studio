from __future__ import annotations

import uuid
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.generation.model_groups import ModelGroup, ModelGroups
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    GenerationJob,
    GenerationOutput,
)
from iclip.domains.generation.ports import VoiceSample
from iclip.domains.generation.provider import ProviderSubmission
from iclip.domains.generation.schemas import (
    DubbedLine,
    DubbingLine,
    DubbingOriginalReference,
    DubbingRequest,
    DubbingSpeechSpan,
    DubbingUploadReference,
    DubbingVoiceReference,
    SpeechRequest,
)
from tests.helpers.generation import (
    FAKE_DUBBING_PROVIDER,
    FakeReferenceAssets,
    FixedLineage,
    make_dubbing,
    make_edit,
    make_job,
    make_music,
    trial_request,
    video_request,
)
from tests.helpers.generation_world import build_world, make_principal

TAKE_URL = "https://cdn.example.test/iclip/agent/video-masters/take.mp4"
TAKE_MS = 8_000
DUBBING_URL = "https://cdn.example.test/iclip/agent/generated-dubbing/d.m4a"
VOICE_URL = "https://cdn.example.test/iclip/agent/uploads/voice.wav"
UPLOAD_URL = "https://cdn.example.test/iclip/agent/uploads/mine.m4a"
VOICE_ID = uuid.UUID("00000000-0000-4000-8000-00000000a0ce")
UPLOAD_ID = uuid.UUID("00000000-0000-4000-8000-0000000001ad")

LINES: list[dict[str, Any]] = [
    {"startMs": 500, "endMs": 2_000, "text": "Hello there."},
    {"startMs": 2_500, "endMs": 5_000, "text": "These shoes are light."},
]


def _completed_take(**fields: Any) -> GenerationJob:
    fields.setdefault("output", GenerationOutput(url=TAKE_URL, duration_ms=TAKE_MS))
    fields.setdefault("finished_at", datetime.now(UTC))
    return make_job(video_request(), status=STATUS_COMPLETED, **fields)


def _assets(me: uuid.UUID) -> FakeReferenceAssets:
    return FakeReferenceAssets(
        voices={VOICE_ID: VoiceSample(url=VOICE_URL, transcript="你好，欢迎光临。")},
        audio_uploads={(me, UPLOAD_ID): UPLOAD_URL},
    )


def _body(take: GenerationJob, **overrides: Any) -> dict[str, Any]:
    return {
        "sourceJobId": str(take.id),
        "locale": "en",
        "lines": LINES,
        "reference": {"kind": "original"},
        **overrides,
    }


def _speech_body(**overrides: Any) -> dict[str, Any]:
    return {
        "text": "欢迎来到新品发布会",
        "reference": {"kind": "reference_audio", "referenceId": str(VOICE_ID)},
        **overrides,
    }


async def test_dubbing_records_lines_reference_locale_spans_and_tolerance(
    engine: AsyncEngine,
) -> None:
    me = await make_principal(engine, "generation:submit")
    conversation, task = uuid.uuid4(), uuid.uuid4()
    take = _completed_take(owner_user_id=me.user_id, conversation_id=conversation)
    world = await build_world(
        engine, [take], dubbing=FAKE_DUBBING_PROVIDER, references=_assets(me.user_id)
    )

    async with world.client(me) as http:
        r_main = await http.post(
            "/generations/dubbings",
            json=_body(
                take, conversationId=str(conversation), taskId=str(task), metadata={"locale": "en"}
            ),
        )
        no_locale = _body(take, conversationId=str(conversation))
        del no_locale["locale"]
        r_none = await http.post("/generations/dubbings", json=no_locale)
        r_voice = await http.post(
            "/generations/dubbings",
            json=_body(
                take,
                conversationId=str(conversation),
                reference={"kind": "reference_audio", "referenceId": str(VOICE_ID)},
            ),
        )
        r_upload = await http.post(
            "/generations/dubbings",
            json=_body(
                take,
                conversationId=str(conversation),
                reference={"kind": "upload", "uploadId": str(UPLOAD_ID)},
            ),
        )
        r_spans = await http.post(
            "/generations/dubbings",
            json=_body(
                take,
                conversationId=str(conversation),
                reference={
                    "kind": "original",
                    "spans": [
                        {"startMs": 0, "endMs": 1_500},
                        {"startMs": 2_000, "endMs": 6_000},
                    ],
                },
            ),
        )
        r_tol = await http.post(
            "/generations/dubbings",
            json=_body(
                take,
                conversationId=str(conversation),
                lines=[{"startMs": 7_000, "endMs": TAKE_MS + 50, "text": "Hi"}],
            ),
        )

    for resp in (r_main, r_none, r_voice, r_upload, r_spans, r_tol):
        assert resp.status_code == 202, resp.text

    main_id = uuid.UUID(r_main.json()["generation"]["id"])
    dubbing = await world.repo.get(main_id, owner=None)
    gen = r_main.json()["generation"]
    assert (gen["kind"], gen["status"], gen["sourceUrl"], gen["outputUrl"], gen["dubbedLines"]) == (
        "dubbing",
        "pending",
        TAKE_URL,
        None,
        None,
    )
    assert (dubbing.source_job_id, dubbing.conversation_id, dubbing.task_id) == (
        take.id,
        conversation,
        task,
    )
    assert dubbing.request == DubbingRequest(
        video_url=TAKE_URL,
        video_duration_ms=TAKE_MS,
        locale="en",
        lines=[
            DubbingLine(start_ms=500, end_ms=2_000, text="Hello there."),
            DubbingLine(start_ms=2_500, end_ms=5_000, text="These shoes are light."),
        ],
        reference=DubbingOriginalReference(kind="original"),
    )
    assert len(world.tasks("generation.submit", FAKE_DUBBING_PROVIDER)) == 6

    none_job = await world.repo.get(uuid.UUID(r_none.json()["generation"]["id"]), owner=None)
    assert isinstance(none_job.request, DubbingRequest) and none_job.request.locale is None

    expected_voice = DubbingVoiceReference(
        kind="reference_audio",
        reference_id=VOICE_ID,
        url=VOICE_URL,
        transcript="你好，欢迎光临。",
    )
    voice_job = await world.repo.get(uuid.UUID(r_voice.json()["generation"]["id"]), owner=None)
    assert isinstance(voice_job.request, DubbingRequest)
    assert voice_job.request.reference == expected_voice
    assert r_voice.json()["generation"]["request"]["reference"] == expected_voice.model_dump(
        mode="json", by_alias=True
    )

    expected_upload = DubbingUploadReference(kind="upload", upload_id=UPLOAD_ID, url=UPLOAD_URL)
    upload_job = await world.repo.get(uuid.UUID(r_upload.json()["generation"]["id"]), owner=None)
    assert isinstance(upload_job.request, DubbingRequest)
    assert upload_job.request.reference == expected_upload

    spans_job = await world.repo.get(uuid.UUID(r_spans.json()["generation"]["id"]), owner=None)
    assert isinstance(spans_job.request, DubbingRequest)
    assert spans_job.request.reference == DubbingOriginalReference(
        kind="original",
        spans=[
            DubbingSpeechSpan(start_ms=0, end_ms=1_500),
            DubbingSpeechSpan(start_ms=2_000, end_ms=6_000),
        ],
    )


async def test_dubbing_records_owners_model_group(engine: AsyncEngine) -> None:
    me = await make_principal(engine, "generation:submit")
    take = _completed_take(owner_user_id=me.user_id)
    current_group: str | None = "mkt"

    async def group_of(user_id: uuid.UUID) -> str | None:
        return current_group if user_id == me.user_id else None

    groups = ModelGroups(
        ModelGroup(name="default", video_api_key="vk-default", video_models={}),
        (ModelGroup(name="mkt", video_api_key="vk-mkt", video_models={}),),
        group_of=group_of,
    )
    world = await build_world(engine, [take], dubbing=FAKE_DUBBING_PROVIDER, model_groups=groups)
    async with world.client(me) as http:
        for group in ("mkt", None):
            current_group = group
            resp = await http.post("/generations/dubbings", json=_body(take))
            assert resp.status_code == 202, resp.text
            job = await world.repo.get(uuid.UUID(resp.json()["generation"]["id"]), owner=None)
            assert job.model_group == group


async def test_unmeasured_take_is_probed_before_dubbing_acceptance(engine: AsyncEngine) -> None:
    me = await make_principal(engine, "generation:submit")
    take = _completed_take(owner_user_id=me.user_id, output=GenerationOutput(url=TAKE_URL))
    world = await build_world(
        engine, [take], dubbing=FAKE_DUBBING_PROVIDER, durations={TAKE_URL: 4_000}
    )

    async with world.client(me) as http:
        accepted = await http.post("/generations/dubbings", json=_body(take, lines=LINES[:1]))
        too_long = await http.post("/generations/dubbings", json=_body(take))

    assert accepted.status_code == 202, accepted.text
    (dubbing,) = await world.by_kind("dubbing")
    assert isinstance(dubbing.request, DubbingRequest)
    assert dubbing.request.video_duration_ms == 4_000
    assert too_long.status_code == 422
    assert world.probe.probed == [TAKE_URL, TAKE_URL]


async def test_dubbing_rejects_unresolved_refs_unconfigured_404_non_master_and_out_of_bounds(
    engine: AsyncEngine,
) -> None:
    me = await make_principal(engine, "generation:submit")
    take = _completed_take(owner_user_id=me.user_id)
    theirs = _completed_take()
    non_masters = [
        replace(
            make_edit(take),
            owner_user_id=me.user_id,
            conversation_id=None,
            status=STATUS_COMPLETED,
            output=GenerationOutput(url=TAKE_URL),
        ),
        make_job(
            trial_request(),
            owner_user_id=me.user_id,
            status=STATUS_COMPLETED,
            output=GenerationOutput(url=TAKE_URL, duration_ms=TAKE_MS),
            finished_at=datetime.now(UTC),
        ),
        make_music(
            owner_user_id=me.user_id,
            conversation_id=None,
            status=STATUS_COMPLETED,
            output=GenerationOutput(url=DUBBING_URL, duration_ms=TAKE_MS),
        ),
        make_dubbing(
            take,
            [DubbingLine(start_ms=0, end_ms=1_000, text="Hi")],
            duration_ms=TAKE_MS,
            owner_user_id=me.user_id,
            conversation_id=None,
            status=STATUS_COMPLETED,
            output=GenerationOutput(url=DUBBING_URL, duration_ms=TAKE_MS),
        ),
    ]
    all_seeded = [take, theirs, *non_masters]
    world = await build_world(
        engine, all_seeded, dubbing=FAKE_DUBBING_PROVIDER, references=_assets(me.user_id)
    )
    seeded = {job.id for job in all_seeded}

    async with world.client(me) as http:
        for ref in (
            {"kind": "reference_audio", "referenceId": str(uuid.uuid4())},
            {"kind": "upload", "uploadId": str(uuid.uuid4())},
        ):
            assert (
                await http.post("/generations/dubbings", json=_body(take, reference=ref))
            ).status_code == 422

        for missing_id in (uuid.uuid4(), theirs.id):
            assert (
                await http.post(
                    "/generations/dubbings", json=_body(take, sourceJobId=str(missing_id))
                )
            ).status_code == 404

        for bad in non_masters:
            resp = await http.post(
                "/generations/dubbings", json=_body(take, sourceJobId=str(bad.id))
            )
            assert resp.status_code == 422 and "素材片" in resp.json()["detail"]

        for out_of_bounds in (
            _body(
                take,
                lines=[
                    {"startMs": 0, "endMs": 1_000, "text": "Hi"},
                    {"startMs": TAKE_MS, "endMs": TAKE_MS + 10, "text": "Hi"},
                ],
            ),
            _body(
                take,
                lines=[
                    {"startMs": 0, "endMs": 1_000, "text": "Hi"},
                    {"startMs": 7_000, "endMs": TAKE_MS + 100, "text": "Hi"},
                ],
            ),
            _body(
                take,
                reference={
                    "kind": "original",
                    "spans": [
                        {"startMs": 0, "endMs": 1_000},
                        {"startMs": TAKE_MS, "endMs": TAKE_MS + 10},
                    ],
                },
            ),
            _body(
                take,
                reference={
                    "kind": "original",
                    "spans": [
                        {"startMs": 0, "endMs": 1_000},
                        {"startMs": 7_000, "endMs": TAKE_MS + 100},
                    ],
                },
            ),
        ):
            assert (await http.post("/generations/dubbings", json=out_of_bounds)).status_code == 422

    disabled = await build_world(engine, dubbing=None)
    async with disabled.client(me) as http:
        off = await http.post("/generations/dubbings", json=_body(take))
        assert off.status_code == 422 and off.json()["detail"]

    assert await world.new_jobs(seeded) == []


async def test_finished_dubbing_reads_back_track_lines_and_isolates_from_music(
    engine: AsyncEngine,
) -> None:
    me = await make_principal(engine, "generation:read")
    conversation = uuid.uuid4()
    take = _completed_take(owner_user_id=me.user_id, conversation_id=conversation)
    dubbing = make_dubbing(
        take,
        [DubbingLine(start_ms=500, end_ms=2_000, text="Hello there.")],
        duration_ms=TAKE_MS,
    )
    music = make_music(
        owner_user_id=me.user_id, conversation_id=conversation, status=STATUS_COMPLETED
    )
    results = (
        DubbedLine(index=0, speed=1.0, trimmed=False),
        DubbedLine(index=1, speed=1.25, trimmed=True),
    )
    world = await build_world(
        engine,
        [take, dubbing, music],
        dubbing=FAKE_DUBBING_PROVIDER,
        dubbing_submission=ProviderSubmission(
            provider_task_id=str(dubbing.id),
            provider_status="succeeded",
            output_url=DUBBING_URL,
            duration_ms=TAKE_MS,
            dubbed_lines=results,
        ),
    )

    await world.queue.run_submit(str(dubbing.id))
    async with world.client(me) as http:
        single = await http.get(f"/generations/{dubbing.id}")
        by_kind = await http.get(f"/generations?kind=dubbing&sourceJobId={take.id}")
        as_music = await http.get(f"/generations?kind=audio&conversationId={conversation}")

    assert single.status_code == 200, single.text
    gen = single.json()["generation"]
    assert (gen["status"], gen["outputUrl"], gen["durationMs"]) == (
        STATUS_COMPLETED,
        DUBBING_URL,
        TAKE_MS,
    )
    assert gen["dubbedLines"] == [
        {"index": 0, "speed": 1.0, "trimmed": False},
        {"index": 1, "speed": 1.25, "trimmed": True},
    ]
    assert gen["sentences"] is None
    assert [item["id"] for item in by_kind.json()["items"]] == [str(dubbing.id)]
    assert [item["id"] for item in as_music.json()["items"]] == [str(music.id)]


async def test_speech_intake_guards_and_read_back(engine: AsyncEngine) -> None:
    me = await make_principal(engine, "generation:submit", "generation:read")
    conversation = uuid.uuid4()
    world = await build_world(
        engine,
        dubbing=FAKE_DUBBING_PROVIDER,
        references=_assets(me.user_id),
        dubbing_submission=ProviderSubmission(
            provider_task_id="sp-1",
            provider_status="succeeded",
            output_url=DUBBING_URL,
            duration_ms=1_000,
            dubbed_lines=(DubbedLine(index=0, speed=1.25, trimmed=True),),
        ),
    )

    async with world.client(me) as http:
        r_full = await http.post(
            "/generations/speeches",
            json=_speech_body(locale="en", maxDurationMs=2_500, conversationId=str(conversation)),
        )
        r_bare = await http.post("/generations/speeches", json=_speech_body())
        r_bad_voice = await http.post(
            "/generations/speeches",
            json=_speech_body(
                reference={"kind": "reference_audio", "referenceId": str(uuid.uuid4())}
            ),
        )

    assert r_full.status_code == 202, r_full.text
    assert r_bare.status_code == 202, r_bare.text
    assert r_bad_voice.status_code == 422

    full_id = uuid.UUID(r_full.json()["generation"]["id"])
    bare_id = uuid.UUID(r_bare.json()["generation"]["id"])
    speech = await world.repo.get(full_id, owner=None)
    bare = await world.repo.get(bare_id, owner=None)
    assert (speech.conversation_id, speech.source_job_id) == (conversation, None)
    assert speech.request == SpeechRequest(
        text="欢迎来到新品发布会",
        locale="en",
        reference=DubbingVoiceReference(
            kind="reference_audio",
            reference_id=VOICE_ID,
            url=VOICE_URL,
            transcript="你好，欢迎光临。",
        ),
        max_duration_ms=2_500,
    )
    assert isinstance(bare.request, SpeechRequest)
    assert (bare.request.locale, bare.request.max_duration_ms) == (None, None)
    assert len(world.tasks("generation.submit", FAKE_DUBBING_PROVIDER)) == 2

    await world.queue.run_submit(str(full_id))
    async with world.client(me) as http:
        listed = await http.get(f"/generations?kind=speech&conversationId={conversation}")
    (item,) = listed.json()["items"]
    assert (item["id"], item["status"], item["outputUrl"], item["durationMs"]) == (
        str(full_id),
        STATUS_COMPLETED,
        DUBBING_URL,
        1_000,
    )
    assert item["dubbedLines"] == [{"index": 0, "speed": 1.25, "trimmed": True}]

    unreadable = await build_world(
        engine,
        dubbing=FAKE_DUBBING_PROVIDER,
        references=_assets(me.user_id),
        lineage=FixedLineage(readable=False),
    )
    async with unreadable.client(me) as http:
        assert (
            await http.post(
                "/generations/speeches", json=_speech_body(conversationId=str(uuid.uuid4()))
            )
        ).status_code == 404

    disabled = await build_world(engine, dubbing=None, references=_assets(me.user_id))
    async with disabled.client(me) as http:
        off = await http.post("/generations/speeches", json=_speech_body())
        assert off.status_code == 422 and off.json()["detail"]
