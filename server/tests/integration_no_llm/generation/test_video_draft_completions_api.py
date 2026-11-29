from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_PENDING,
    STATUS_SUBMITTED,
    GenerationJob,
    GenerationOutput,
)
from iclip.domains.generation.schemas import (
    READ_BACK_CONTEXT,
    VideoDraftCompletionRequest,
    VideoGenerationIn,
)
from iclip.domains.identity.acting import placeholder_email
from iclip.domains.identity.rbac import ACT_AS_PERMISSION
from tests.helpers.generation import (
    LEGACY_SHOT_PROMPT,
    SHOT_IMAGE_URLS,
    FixedLineage,
    compose_request,
    draft_completion_request,
    make_job,
    stored_request,
    trial_request,
    video_request,
    video_shot,
)
from tests.helpers.generation_world import (
    BASE_URL,
    build_world,
    make_api_key,
    make_principal,
    seed_edit,
    seed_job,
    seed_take,
)

DRAFT_COMPLETIONS = "/generations/video-draft-completions"
DRAFT_TASK = "up-draft-1"


def _draft_request(**overrides: object) -> VideoGenerationIn:
    fields: dict[str, object] = {
        "resolution": "480p",
        "provider_options": {"draft": True},
        "generate_audio": True,
        "reference_image_urls": ["https://cdn.test/a.png"],
    }
    return video_request(**{**fields, **overrides})


async def _seed_draft(
    engine: AsyncEngine,
    *,
    owner: uuid.UUID,
    conversation: uuid.UUID,
    **overrides: Any,
) -> GenerationJob:
    defaults: dict[str, Any] = {
        "shot_index": 3,
        "request": _draft_request(),
        "provider_task_id": DRAFT_TASK,
    }
    defaults.update(overrides)
    return await seed_take(engine, owner=owner, conversation=conversation, **defaults)


async def test_draft_completion_happy_path_legacy_shot_and_inherited_fork(
    engine: AsyncEngine,
) -> None:
    owner = await make_principal(engine, "generation:submit", "generation:read")
    other = await make_principal(engine, "generation:submit")
    conversation, task, ancestor, fork = uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    draft = await _seed_draft(
        engine,
        owner=owner.user_id,
        conversation=conversation,
        task_id=task,
        metadata={"film_node": "video01"},
        model_group="mkt",
        upstream_model="mkt-seedance-2-5",
    )
    shot_draft = _draft_request(
        prompt=None, shot=video_shot(), reference_image_urls=SHOT_IMAGE_URLS
    )
    legacy_req = VideoGenerationIn.model_validate(
        {**shot_draft.model_dump(), "prompt": LEGACY_SHOT_PROMPT},
        context={READ_BACK_CONTEXT: True},
    )
    legacy_draft = await _seed_draft(
        engine, owner=owner.user_id, conversation=conversation, request=legacy_req
    )
    inherited = await _seed_draft(engine, owner=other.user_id, conversation=ancestor)

    world = await build_world(
        engine, drafts=True, lineage=FixedLineage({fork: ((ancestor, datetime.now(UTC)),)})
    )
    async with world.client(owner) as http:
        r_main = await http.post(
            DRAFT_COMPLETIONS,
            json={"draftJobId": str(draft.id), "conversationId": str(conversation)},
        )
        r_legacy = await http.post(
            DRAFT_COMPLETIONS,
            json={"draftJobId": str(legacy_draft.id), "conversationId": str(conversation)},
        )
        r_fork = await http.post(
            DRAFT_COMPLETIONS,
            json={"draftJobId": str(inherited.id), "conversationId": str(fork)},
        )
        r_read_draft = await http.get(f"/generations/{draft.id}")

    assert r_main.status_code == 202, r_main.text
    job = await world.repo.get(uuid.UUID(r_main.json()["generation"]["id"]), owner=None)
    assert (job.kind, job.operation, job.status, job.source_job_id, job.root_job_id) == (
        "video",
        "generate",
        STATUS_PENDING,
        None,
        None,
    )
    assert (job.conversation_id, job.task_id, job.metadata, job.shot_index) == (
        conversation,
        task,
        {"film_node": "video01"},
        3,
    )
    assert (job.model_group, job.upstream_model) == ("mkt", "mkt-seedance-2-5")
    assert isinstance(draft.request, VideoGenerationIn)
    assert job.request == VideoDraftCompletionRequest(
        **draft.request.model_dump(exclude={"resolution", "provider_options"}),
        resolution="1080p",
        provider_options=None,
        draft_job_id=draft.id,
        draft_task_id=DRAFT_TASK,
    )
    sent = r_main.json()["generation"]["request"]
    assert (sent["draft_job_id"], sent["resolution"], sent["provider_options"]) == (
        str(draft.id),
        "1080p",
        None,
    )
    assert "draft_task_id" not in sent
    draft_read = r_read_draft.json()["generation"]["request"]
    assert draft_read["provider_options"] == {"draft": True} and "draft_job_id" not in draft_read
    assert (conversation, owner.user_id) in world.cleared.calls

    assert r_legacy.status_code == 202
    legacy_job = await world.repo.get(uuid.UUID(r_legacy.json()["generation"]["id"]), owner=None)
    assert stored_request(legacy_job).model_dump()["prompt"] == LEGACY_SHOT_PROMPT

    assert r_fork.status_code == 202
    fork_job = await world.repo.get(uuid.UUID(r_fork.json()["generation"]["id"]), owner=None)
    assert (fork_job.conversation_id, fork_job.shot_index, fork_job.owner_user_id) == (
        fork,
        3,
        owner.user_id,
    )
    assert stored_request(fork_job).model_dump()["user_name"] == "logan"


async def test_draft_completion_guards_dedup_and_act_as(engine: AsyncEngine) -> None:
    owner = await make_principal(engine, "generation:submit")
    reader = await make_principal(engine, "generation:read", user_id=owner.user_id)
    stranger = await make_principal(engine, "generation:submit")
    conversation, ancestor, fork = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    valid = await _seed_draft(engine, owner=owner.user_id, conversation=conversation)
    parent_take = await seed_take(engine, owner=owner.user_id, conversation=conversation)
    non_drafts = [
        await _seed_draft(
            engine,
            owner=owner.user_id,
            conversation=conversation,
            request=_draft_request(provider_options=None),
        ),
        await _seed_draft(
            engine,
            owner=owner.user_id,
            conversation=conversation,
            request=_draft_request(provider_options={"draft": False}),
        ),
        await _seed_draft(
            engine, owner=owner.user_id, conversation=conversation, status=STATUS_SUBMITTED
        ),
        await _seed_draft(
            engine, owner=owner.user_id, conversation=conversation, status=STATUS_FAILED
        ),
        await _seed_draft(
            engine, owner=owner.user_id, conversation=conversation, provider_task_id=None
        ),
        await seed_job(
            engine,
            make_job(
                trial_request(resolution="480p", provider_options={"draft": True}),
                status=STATUS_COMPLETED,
                owner_user_id=owner.user_id,
                conversation_id=conversation,
                provider_task_id=DRAFT_TASK,
                output=GenerationOutput(url=BASE_URL),
                finished_at=datetime.now(UTC),
            ),
        ),
        await seed_edit(engine, parent_take),
        await seed_job(
            engine,
            make_job(
                compose_request(),
                status=STATUS_COMPLETED,
                owner_user_id=owner.user_id,
                conversation_id=conversation,
                source_job_id=parent_take.id,
                provider_task_id=DRAFT_TASK,
                output=GenerationOutput(url=BASE_URL),
            ),
        ),
        await seed_job(
            engine,
            make_job(
                draft_completion_request(valid.id),
                status=STATUS_COMPLETED,
                owner_user_id=owner.user_id,
                conversation_id=conversation,
                provider_task_id=DRAFT_TASK,
                output=GenerationOutput(url=BASE_URL),
            ),
        ),
        await _seed_draft(engine, owner=owner.user_id, conversation=uuid.uuid4()),
        await _seed_draft(engine, owner=stranger.user_id, conversation=conversation),
    ]

    disabled = await build_world(engine, drafts=False)
    async with disabled.client(owner) as http:
        r_off = await http.post(
            DRAFT_COMPLETIONS,
            json={"draftJobId": str(valid.id), "conversationId": str(conversation)},
        )
        assert r_off.status_code == 422 and r_off.json()["detail"]

    world = await build_world(
        engine, drafts=True, lineage=FixedLineage({fork: ((ancestor, datetime.now(UTC)),)})
    )
    seeded = await world.job_ids()
    async with world.client(owner) as http:
        for bad in non_drafts:
            r = await http.post(
                DRAFT_COMPLETIONS,
                json={"draftJobId": str(bad.id), "conversationId": str(conversation)},
            )
            assert r.status_code == 422 and r.json()["detail"]
    async with world.client(reader) as http:
        assert (
            await http.post(
                DRAFT_COMPLETIONS,
                json={"draftJobId": str(valid.id), "conversationId": str(conversation)},
            )
        ).status_code == 403
    assert await world.new_jobs(seeded) == []

    for status in (STATUS_PENDING, STATUS_SUBMITTED, STATUS_COMPLETED):
        d = await _seed_draft(engine, owner=owner.user_id, conversation=conversation)
        earlier = await seed_job(
            engine,
            make_job(
                draft_completion_request(d.id, draft_task_id=DRAFT_TASK),
                status=status,
                owner_user_id=owner.user_id,
                conversation_id=conversation,
            ),
        )
        before = await world.job_ids()
        async with world.client(owner) as http:
            r = await http.post(
                DRAFT_COMPLETIONS,
                json={"draftJobId": str(d.id), "conversationId": str(conversation)},
            )
        assert r.status_code == 202 and r.json()["generation"]["id"] == str(earlier.id)
        assert await world.new_jobs(before) == []

    anc_draft = await _seed_draft(engine, owner=owner.user_id, conversation=ancestor)
    await seed_job(
        engine,
        make_job(
            draft_completion_request(anc_draft.id, draft_task_id=DRAFT_TASK),
            status=STATUS_FAILED,
            owner_user_id=owner.user_id,
            conversation_id=fork,
        ),
    )
    await seed_job(
        engine,
        make_job(
            draft_completion_request(anc_draft.id, draft_task_id=DRAFT_TASK),
            status=STATUS_PENDING,
            owner_user_id=owner.user_id,
            conversation_id=ancestor,
        ),
    )
    before_retry = await world.job_ids()
    async with world.client(owner) as http:
        r_new = await http.post(
            DRAFT_COMPLETIONS, json={"draftJobId": str(anc_draft.id), "conversationId": str(fork)}
        )
    assert r_new.status_code == 202
    new_job = await world.only_new(before_retry)
    assert (r_new.json()["generation"]["id"], new_job.conversation_id) == (str(new_job.id), fork)

    sara = await world.users.ensure_by_name("Sara.Hong", email=placeholder_email("Sara.Hong"))
    sara_draft = await _seed_draft(engine, owner=sara, conversation=conversation)
    key = await make_api_key(engine, "generation:submit", ACT_AS_PERMISSION)
    before_act = await world.job_ids()
    async with world.client(key) as http:
        r_no_name = await http.post(
            DRAFT_COMPLETIONS,
            json={"draftJobId": str(sara_draft.id), "conversationId": str(conversation)},
        )
        r_act = await http.post(
            DRAFT_COMPLETIONS,
            json={
                "draftJobId": str(sara_draft.id),
                "conversationId": str(conversation),
                "userName": "Sara.Hong",
            },
        )
    assert r_no_name.status_code == 422
    assert r_act.status_code == 202
    acted = await world.only_new(before_act)
    assert (acted.owner_user_id, acted.api_key_id) == (sara, key.api_key_id)
    assert stored_request(acted).model_dump()["user_name"] == "logan"
