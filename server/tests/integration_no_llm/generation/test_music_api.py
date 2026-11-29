from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_PENDING,
    GenerationOutput,
)
from iclip.domains.generation.provider import ProviderError, ProviderSubmission
from iclip.domains.generation.schemas import MusicRequest
from iclip.domains.generation.service import ProviderTarget
from iclip.domains.identity.acting import placeholder_email
from iclip.domains.identity.rbac import ACT_AS_PERMISSION
from tests.helpers.generation import (
    FAKE_MUSIC_PROVIDER,
    MUSIC_PROMPT,
    FixedLineage,
    make_music,
)
from tests.helpers.generation_world import build_world, make_api_key, make_principal

MODEL = "qwen-audio-3.1-tts-next"
MUSIC = ProviderTarget(provider=FAKE_MUSIC_PROVIDER, model=MODEL)
MUSIC_URL = "https://cdn.test/iclip/agent/generated-music/m.m4a"


async def test_music_prompt_is_recorded_and_queued_verbatim(engine: AsyncEngine) -> None:
    me = await make_principal(engine, "generation:submit")
    conversation, task = uuid.uuid4(), uuid.uuid4()
    prompt = "  轻快的城市流行节拍，\n适合鞋款种草短视频  "
    world = await build_world(engine, music=MUSIC)
    async with world.client(me) as http:
        response = await http.post(
            "/generations/music",
            json={
                "prompt": prompt,
                "conversationId": str(conversation),
                "taskId": str(task),
                "metadata": {"film": "春季上新"},
            },
        )

    assert response.status_code == 202, response.text
    (music,) = await world.by_kind("audio")
    generation = response.json()["generation"]
    assert (generation["id"], generation["kind"], generation["operation"]) == (
        str(music.id),
        "audio",
        "generate",
    )
    assert (generation["status"], generation["outputUrl"], generation["durationMs"]) == (
        STATUS_PENDING,
        None,
        None,
    )
    assert generation["request"] == {
        "model": MODEL,
        "prompt": prompt,
        "format": "wav",
        "sampleRate": 48000,
        "channels": 2,
    }
    assert music.request == MusicRequest(model=MODEL, prompt=prompt)
    assert (music.owner_user_id, music.conversation_id, music.task_id, music.metadata) == (
        me.user_id,
        conversation,
        task,
        {"film": "春季上新"},
    )
    assert (music.source_job_id, music.root_job_id, music.shot_index) == (None, None, None)
    assert len(world.tasks("generation.submit", FAKE_MUSIC_PROVIDER)) == 1
    assert world.cleared.calls == []


async def test_music_refuses_unreadable_conversation_unconfigured_or_missing_perm(
    engine: AsyncEngine,
) -> None:
    submitter = await make_principal(engine, "generation:submit")
    reader = await make_principal(engine, "generation:read")
    body = {"prompt": MUSIC_PROMPT, "conversationId": str(uuid.uuid4())}

    unreadable = await build_world(engine, music=MUSIC, lineage=FixedLineage(readable=False))
    async with unreadable.client(submitter) as http:
        assert (await http.post("/generations/music", json=body)).status_code == 404

    disabled = await build_world(engine, music=None)
    async with disabled.client(submitter) as http:
        resp = await http.post("/generations/music", json=body)
        assert resp.status_code == 422 and resp.json()["detail"]

    configured = await build_world(engine, music=MUSIC)
    async with configured.client(reader) as http:
        assert (await http.post("/generations/music", json=body)).status_code == 403

    assert await configured.by_kind("audio") == []


async def test_music_settles_author_via_act_as_and_rejects_impersonation(
    engine: AsyncEngine,
) -> None:
    world = await build_world(engine, music=MUSIC)
    sara = await world.users.ensure_by_name("Sara.Hong", email=placeholder_email("Sara.Hong"))
    key = await make_api_key(engine, "generation:submit", ACT_AS_PERMISSION)
    sara_principal = await make_principal(engine, "generation:submit", user_id=sara)
    body = {"prompt": MUSIC_PROMPT, "conversationId": str(uuid.uuid4())}

    async with world.client(key) as http:
        nameless = await http.post("/generations/music", json=body)
        acting = await http.post("/generations/music", json={**body, "userName": "Sara.Hong"})
    async with world.client(sara_principal) as http:
        someone_else = await http.post("/generations/music", json={**body, "userName": "bob"})

    assert nameless.status_code == 422
    assert acting.status_code == 202, acting.text
    (music,) = await world.by_kind("audio")
    assert (music.owner_user_id, music.api_key_id) == (sara, key.api_key_id)
    assert "userName" not in acting.json()["generation"]["request"]
    assert someone_else.status_code == 422


async def test_music_queue_completion_and_failure_are_synchronous_and_terminal(
    engine: AsyncEngine,
) -> None:
    ok_job = make_music()
    ok_world = await build_world(
        engine,
        [ok_job],
        music=MUSIC,
        music_submission=ProviderSubmission(
            provider_task_id="req-7",
            provider_status="succeeded",
            output_url=MUSIC_URL,
            duration_ms=31_500,
        ),
    )
    await ok_world.queue.run_submit(str(ok_job.id))
    stored_ok = await ok_world.repo.get(ok_job.id, owner=None)
    assert (stored_ok.status, stored_ok.output.url, stored_ok.output.duration_ms) == (
        STATUS_COMPLETED,
        MUSIC_URL,
        31_500,
    )
    assert stored_ok.provider_task_id == "req-7"
    assert ok_world.tasks("generation.poll") == []
    assert ok_world.cleared.calls == []

    fail_job = make_music()
    fail_world = await build_world(
        engine,
        [fail_job],
        music=MUSIC,
        music_submission=ProviderError(
            "音乐已生成但存不进桶", code="OUTPUT_STORE_FAILED", retryable=True
        ),
    )
    await fail_world.queue.run_submit(str(fail_job.id))
    await fail_world.queue.run_submit(str(fail_job.id))
    stored_fail = await fail_world.repo.get(fail_job.id, owner=None)
    assert (stored_fail.status, stored_fail.error_code, stored_fail.output.url) == (
        STATUS_FAILED,
        "OUTPUT_STORE_FAILED",
        None,
    )
    assert fail_world.music.submit_calls == [fail_job.id]
    assert fail_world.tasks("generation.submit", FAKE_MUSIC_PROVIDER) == []


async def test_music_reads_back_by_id_kind_and_conversation_but_not_as_video_task(
    engine: AsyncEngine,
) -> None:
    me = await make_principal(engine, "generation:read")
    conversation = uuid.uuid4()
    music = make_music(
        owner_user_id=me.user_id,
        conversation_id=conversation,
        status=STATUS_COMPLETED,
        output=GenerationOutput(url=MUSIC_URL, duration_ms=31_500),
        finished_at=datetime.now(UTC),
    )
    other = make_music(owner_user_id=me.user_id)
    world = await build_world(engine, [music, other], music=MUSIC)

    async with world.client(me) as http:
        single = await http.get(f"/generations/{music.id}")
        listed = await http.get(f"/generations?kind=audio&conversationId={conversation}")
        as_video_task = await http.get(f"/generations/video/{music.id}")

    assert single.status_code == 200, single.text
    generation = single.json()["generation"]
    assert (generation["kind"], generation["outputUrl"], generation["durationMs"]) == (
        "audio",
        MUSIC_URL,
        31_500,
    )
    assert (generation["sourceJobId"], generation["sourceUrl"], generation["sentences"]) == (
        None,
        None,
        None,
    )
    assert [item["id"] for item in listed.json()["items"]] == [str(music.id)]
    assert as_video_task.status_code == 404
