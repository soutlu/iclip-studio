from __future__ import annotations

import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.generation import service as generation_service
from iclip.domains.generation.clip_models import ClipModel
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_PENDING,
    STATUS_SUBMITTED,
    STATUS_SUBMITTING,
    GenerationJob,
    GenerationOutput,
)
from iclip.domains.generation.schemas import (
    ClipImageDurationOut,
    VideoClipModelOut,
    VideoComposeRequest,
    VideoTransitionRequest,
    request_to_payload,
)
from iclip.domains.identity.acting import placeholder_email
from iclip.domains.identity.rbac import ACT_AS_PERMISSION
from iclip.platform.object_store.layout import MEDIA_PATHS
from tests.helpers.generation import (
    FixedLineage,
    edit_range,
    image_request,
    make_composite,
    make_enhancement,
    make_job,
    public_url,
    stored_request,
    transition_request,
    trial_request,
    video_request,
)
from tests.helpers.generation_world import (
    BASE_URL,
    EDITED_URL,
    OTHER_URL,
    RIGHT_URL,
    VIDEO_MODELS,
    build_world,
    make_api_key,
    make_principal,
    seed_edit,
    seed_job,
    seed_take,
)

EDIT_BODY: dict[str, Any] = {
    "mode": "edit",
    "model": "vendor-a-seedance-2-5",
    "prompt": "把凉鞋换成编织款",
    "range_start_ms": 1000,
    "range_end_ms": 5000,
    "reference_image_urls": ["https://cdn.test/sandal.png"],
}
TRANSITION_BODY: dict[str, Any] = {
    "mode": "first_last_frame",
    "model": "vendor-a-seedance-2-5",
    "prompt": "人物从门口走到窗边",
    "left_end_ms": 3000,
    "right_start_ms": 1000,
    "seconds": 5,
}


def _splice_body(edit: GenerationJob, **fields: object) -> dict[str, object]:
    assert edit.source_job_id is not None
    start_ms, end_ms = edit_range(edit)
    assert start_ms is not None and end_ms is not None
    base = str(edit.source_job_id)
    head = [{"sourceJobId": base, "start": 0, "end": start_ms / 1000}] if start_ms > 0 else []
    return {
        "baseJobId": base,
        "segments": [
            *head,
            {"sourceJobId": str(edit.id), "start": 0},
            {"sourceJobId": base, "start": end_ms / 1000},
        ],
        **fields,
    }


async def _seed_pair(
    engine: AsyncEngine,
    *,
    owner: uuid.UUID,
    conversation: uuid.UUID | None = None,
    duration_ms: int | None = 6000,
) -> tuple[GenerationJob, GenerationJob]:
    left = await seed_take(
        engine,
        owner=owner,
        conversation=conversation,
        shot_index=3,
        request=video_request(resolution="720p"),
        duration_ms=duration_ms,
    )
    right = await seed_take(
        engine,
        owner=owner,
        conversation=conversation,
        shot_index=5,
        url=RIGHT_URL,
        watermark_url=RIGHT_URL,
        duration_ms=duration_ms,
    )
    return left, right


def _transition_body(
    left: GenerationJob, right: GenerationJob, **fields: object
) -> dict[str, object]:
    return {
        **TRANSITION_BODY,
        "left_job_id": str(left.id),
        "right_job_id": str(right.id),
        **fields,
    }


def _without_edit(model: str) -> ClipModel:
    return ClipModel(
        VideoClipModelOut(
            id=model,
            max_reference_images=10,
            image=ClipImageDurationOut(min_seconds=4, max_seconds=30, default_seconds=5),
            edit=None,
        )
    )


async def test_composite_splices_edit_cuts_base_chains_root_and_cross_takes(
    engine: AsyncEngine,
) -> None:
    owner = await make_principal(engine, "generation:submit")
    conversation, task = uuid.uuid4(), uuid.uuid4()
    take = await seed_take(engine, owner=owner.user_id, conversation=conversation, shot_index=3)
    other = await seed_take(
        engine, owner=owner.user_id, conversation=conversation, shot_index=2, url=OTHER_URL
    )
    edit = await seed_edit(engine, take)
    other_edit = await seed_edit(engine, other)
    previous = await seed_job(
        engine,
        make_composite(
            edit,
            status=STATUS_COMPLETED,
            owner_user_id=owner.user_id,
            conversation_id=conversation,
            output=GenerationOutput(url="https://example.com/v2.mp4"),
        ),
    )
    world = await build_world(engine)

    async with world.client(owner) as http:
        r_splice = await http.post(
            "/generations/video-composites",
            json=_splice_body(
                edit, conversationId=str(conversation), taskId=str(task), metadata={"frame": 1}
            ),
        )
        r_cut = await http.post(
            "/generations/video-composites",
            json={
                "baseJobId": str(take.id),
                "conversationId": str(conversation),
                "segments": [
                    {"sourceJobId": str(take.id), "start": 0, "end": 1.5},
                    {"sourceJobId": str(take.id), "start": 3},
                ],
            },
        )
        r_chain = await http.post(
            "/generations/video-composites",
            json={
                "baseJobId": str(previous.id),
                "conversationId": str(conversation),
                "segments": [{"sourceJobId": str(previous.id), "start": 1}],
            },
        )
        r_cross = await http.post(
            "/generations/video-composites",
            json={
                "baseJobId": str(take.id),
                "conversationId": str(conversation),
                "segments": [
                    {"sourceJobId": str(take.id), "start": 0, "end": 1},
                    {"sourceJobId": str(other.id), "start": 0, "end": 2},
                    {"sourceJobId": str(other_edit.id), "start": 0},
                ],
            },
        )

    assert r_splice.status_code == 202, r_splice.text
    spliced = await world.repo.get(uuid.UUID(r_splice.json()["generation"]["id"]), owner=None)
    assert (spliced.kind, spliced.operation, spliced.provider) == ("video", "compose", "ffmpeg")
    assert (spliced.source_job_id, spliced.root_job_id, spliced.shot_index) == (
        take.id,
        take.id,
        3,
    )
    assert (spliced.conversation_id, spliced.task_id, spliced.metadata) == (
        conversation,
        task,
        {"frame": 1},
    )
    assert edit_range(spliced) == (None, None)
    assert (
        isinstance(spliced.request, VideoComposeRequest) and spliced.request.user_name == "tester"
    )
    assert stored_request(spliced).model_dump(mode="json", by_alias=True)["segments"] == [
        {"sourceJobId": str(take.id), "url": BASE_URL, "start": 0, "end": 1},
        {"sourceJobId": str(edit.id), "url": EDITED_URL, "start": 0, "end": None},
        {"sourceJobId": str(take.id), "url": BASE_URL, "start": 4, "end": None},
    ]
    gen = r_splice.json()["generation"]
    assert (gen["sourceJobId"], gen["sourceUrl"], gen["request"]["userName"]) == (
        str(take.id),
        BASE_URL,
        "tester",
    )

    assert r_cut.status_code == 202
    cut = await world.repo.get(uuid.UUID(r_cut.json()["generation"]["id"]), owner=None)
    assert stored_request(cut).model_dump(mode="json", by_alias=True)["segments"] == [
        {"sourceJobId": str(take.id), "url": BASE_URL, "start": 0, "end": 1.5},
        {"sourceJobId": str(take.id), "url": BASE_URL, "start": 3, "end": None},
    ]

    assert r_chain.status_code == 202
    chained = await world.repo.get(uuid.UUID(r_chain.json()["generation"]["id"]), owner=None)
    assert (chained.source_job_id, chained.root_job_id, chained.shot_index) == (
        previous.id,
        take.id,
        3,
    )

    assert r_cross.status_code == 202
    crossed = await world.repo.get(uuid.UUID(r_cross.json()["generation"]["id"]), owner=None)
    assert (crossed.source_job_id, crossed.root_job_id, crossed.shot_index) == (
        take.id,
        take.id,
        3,
    )
    assert stored_request(crossed).model_dump(mode="json", by_alias=True)["segments"] == [
        {"sourceJobId": str(take.id), "url": BASE_URL, "start": 0, "end": 1},
        {"sourceJobId": str(other.id), "url": OTHER_URL, "start": 0, "end": 2},
        {"sourceJobId": str(other_edit.id), "url": EDITED_URL, "start": 0, "end": None},
    ]


async def test_composite_rejects_bad_bases_segments_out_of_scope_and_duration_bounds(
    engine: AsyncEngine,
) -> None:
    owner = await make_principal(engine, "generation:submit")
    other_user = await make_principal(engine, "generation:submit")
    conversation, parent = uuid.uuid4(), uuid.uuid4()
    forked_at = datetime.now(UTC)

    take = await seed_take(engine, owner=owner.user_id, conversation=conversation)
    edit = await seed_edit(engine, take)
    running_take = await seed_take(
        engine, owner=owner.user_id, conversation=conversation, status=STATUS_SUBMITTED
    )
    img = await seed_job(
        engine,
        make_job(
            image_request(),
            status=STATUS_COMPLETED,
            owner_user_id=owner.user_id,
            conversation_id=conversation,
        ),
    )
    running_edit = await seed_edit(engine, take, status=STATUS_SUBMITTED)
    trial = await seed_job(
        engine,
        make_job(
            trial_request(),
            status=STATUS_COMPLETED,
            owner_user_id=owner.user_id,
            conversation_id=conversation,
            output=GenerationOutput(url=OTHER_URL),
        ),
    )
    enhanced = await seed_job(
        engine,
        make_enhancement(
            take,
            status=STATUS_COMPLETED,
            owner_user_id=owner.user_id,
            conversation_id=conversation,
            output=GenerationOutput(url=OTHER_URL),
        ),
    )
    other_owner = await seed_take(engine, owner=other_user.user_id, conversation=conversation)
    other_conv_take = await seed_take(engine, owner=owner.user_id, conversation=uuid.uuid4())
    other_conv_edit = await seed_edit(engine, other_conv_take)
    late_parent = await seed_take(
        engine,
        owner=owner.user_id,
        conversation=parent,
        finished_at=forked_at + timedelta(minutes=1),
    )
    world = await build_world(engine, lineage=FixedLineage({conversation: ((parent, forked_at),)}))
    seeded = await world.job_ids()

    async with world.client(owner) as http:
        missing_base = await http.post(
            "/generations/video-composites",
            json={
                "baseJobId": str(uuid.uuid4()),
                "segments": [{"sourceJobId": str(take.id), "start": 0}],
                "conversationId": str(conversation),
            },
        )
        assert missing_base.status_code == 422
        for bad_scope in (other_owner.id, other_conv_take.id, late_parent.id):
            r = await http.post(
                "/generations/video-composites",
                json={
                    "baseJobId": str(bad_scope),
                    "segments": [{"sourceJobId": str(bad_scope), "start": 0}],
                    "conversationId": str(conversation),
                },
            )
            assert r.status_code == 422 and r.json()["detail"] == missing_base.json()["detail"]

        for bad_base in (edit.id, running_take.id, img.id):
            r = await http.post(
                "/generations/video-composites",
                json={
                    "baseJobId": str(bad_base),
                    "segments": [{"sourceJobId": str(bad_base), "start": 0}],
                    "conversationId": str(conversation),
                },
            )
            assert r.status_code == 422 and "基底必须是一条已完成的素材片" in r.json()["detail"]

        for bad_seg in (running_edit.id, trial.id, enhanced.id):
            r = await http.post(
                "/generations/video-composites",
                json={
                    "baseJobId": str(take.id),
                    "conversationId": str(conversation),
                    "segments": [
                        {"sourceJobId": str(take.id), "start": 0, "end": 1},
                        {"sourceJobId": str(bad_seg), "start": 0},
                    ],
                },
            )
            assert r.status_code == 422
            assert r.json()["detail"] == "每段须出自本对话的素材片或已完成的编辑段"

        missing_seg = await http.post(
            "/generations/video-composites",
            json={
                "baseJobId": str(take.id),
                "conversationId": str(conversation),
                "segments": [{"sourceJobId": str(uuid.uuid4()), "start": 0}],
            },
        )
        for out_seg in (other_conv_take.id, other_conv_edit.id):
            r = await http.post(
                "/generations/video-composites",
                json={
                    "baseJobId": str(take.id),
                    "conversationId": str(conversation),
                    "segments": [{"sourceJobId": str(out_seg), "start": 0}],
                },
            )
            assert r.status_code == 422 and r.json()["detail"] == missing_seg.json()["detail"]

    assert await world.new_jobs(seeded) == []

    # Segment end tolerance bounds
    for duration_ms, end, accepted in (
        (7000, 7.04, True),
        (7000, 7.06, False),
        (1957, 2.007, True),
        (1957, 2.008, False),
        (None, 30, True),
    ):
        t = await seed_take(engine, owner=owner.user_id, duration_ms=duration_ms)
        async with world.client(owner) as http:
            r = await http.post(
                "/generations/video-composites",
                json={
                    "baseJobId": str(t.id),
                    "segments": [{"sourceJobId": str(t.id), "start": 1, "end": end}],
                },
            )
        assert r.status_code == (202 if accepted else 422), f"{duration_ms}/{end}: {r.text}"


async def test_edits_transitions_and_composites_settle_author_via_act_as(
    engine: AsyncEngine,
) -> None:
    owner = await make_principal(engine, "generation:submit")
    source = await seed_take(engine, owner=owner.user_id)
    other = await seed_take(engine, owner=owner.user_id)
    world = await build_world(engine)
    sara = await world.users.ensure_by_name("Sara.Hong", email=placeholder_email("Sara.Hong"))
    key = await make_api_key(engine, "generation:submit", ACT_AS_PERMISSION)

    for path in (
        "/generations/video-edits",
        "/generations/video-transitions",
        "/generations/video-composites",
    ):
        before = await world.job_ids()

        def _body(user_name: str | None, p: str = path) -> dict[str, object]:
            if p.endswith("video-edits"):
                b: dict[str, object] = {**EDIT_BODY, "source_job_id": str(source.id)}
                return b if user_name is None else {**b, "user_name": user_name}
            if p.endswith("video-transitions"):
                b = _transition_body(source, other)
                return b if user_name is None else {**b, "user_name": user_name}
            b = {
                "baseJobId": str(source.id),
                "segments": [{"sourceJobId": str(source.id), "start": 0}],
            }
            return b if user_name is None else {**b, "userName": user_name}

        async with world.client(key) as http:
            nameless = await http.post(path, json=_body(None))
            acting = await http.post(path, json=_body("Sara.Hong"))
        async with world.client(owner) as http:
            someone_else = await http.post(path, json=_body("bob"))

        assert nameless.status_code == 422
        assert acting.status_code == 202, acting.text
        stored = await world.only_new(before)
        assert (stored.owner_user_id, stored.api_key_id) == (sara, key.api_key_id)
        assert stored_request(stored).model_dump()["user_name"] == "Sara.Hong"
        assert someone_else.status_code == 422


async def test_transitions_first_last_frame_video_edit_settings_one_side_and_read_back(
    engine: AsyncEngine,
) -> None:
    owner = await make_principal(engine, "generation:submit", "generation:read")
    conversation, task = uuid.uuid4(), uuid.uuid4()
    left, right = await _seed_pair(engine, owner=owner.user_id, conversation=conversation)
    world = await build_world(engine, video_provider_name="video_api")

    async with world.client(owner) as http:
        r_flf = await http.post(
            "/generations/video-transitions",
            json=_transition_body(
                left,
                right,
                conversation_id=str(conversation),
                task_id=str(task),
                metadata={"seam": 1},
            ),
        )
        assert r_flf.status_code == 202, r_flf.text
        flf = await world.repo.get(uuid.UUID(r_flf.json()["generation"]["id"]), owner=None)
        assert (flf.kind, flf.operation, flf.provider, flf.status) == (
            "video",
            "generate",
            "video_api",
            STATUS_PENDING,
        )
        assert (flf.source_job_id, flf.root_job_id, flf.shot_index) == (left.id, left.id, 3)
        assert (flf.conversation_id, flf.task_id, flf.metadata) == (
            conversation,
            task,
            {"seam": 1},
        )
        flf_req = stored_request(flf)
        assert isinstance(flf_req, VideoTransitionRequest)
        assert flf_req.reference_image_urls == [
            public_url(MEDIA_PATHS.transition_first_frame(job_id=flf.id)),
            public_url(MEDIA_PATHS.transition_last_frame(job_id=flf.id)),
        ]
        assert (flf_req.reference_video_urls, flf_req.seconds, flf_req.provider_options) == (
            [],
            5,
            None,
        )
        assert (flf_req.resolution, flf_req.aspect_ratio, flf_req.generate_audio) == (
            "720p",
            None,
            None,
        )
        gen = r_flf.json()["generation"]
        assert (gen["sourceJobId"], gen["rangeStartMs"], gen["rangeEndMs"]) == (
            str(left.id),
            None,
            None,
        )
        assert {
            k: gen["request"][k]
            for k in ("mode", "left_job_id", "left_end_ms", "right_job_id", "right_start_ms")
        } == {
            "mode": "first_last_frame",
            "left_job_id": str(left.id),
            "left_end_ms": 3000,
            "right_job_id": str(right.id),
            "right_start_ms": 1000,
        }

        r_custom = await http.post(
            "/generations/video-transitions",
            json=_transition_body(
                left,
                right,
                conversation_id=str(conversation),
                resolution="1080p",
                aspect_ratio="adaptive",
                generate_audio=False,
            ),
        )
        assert r_custom.status_code == 202
        c_req = stored_request(
            await world.repo.get(uuid.UUID(r_custom.json()["generation"]["id"]), owner=None)
        )
        assert isinstance(c_req, VideoTransitionRequest)
        assert (c_req.resolution, c_req.aspect_ratio, c_req.generate_audio) == (
            "1080p",
            "adaptive",
            False,
        )

        # HappyWan 视频编辑模式的画幅须跟随参考片段；Seedance 照旧原样转发固定画幅；
        # Wan3 不带 provider_options，靠提示词前缀识别视频编辑。
        edit_subtask = {"omni_reference_task_type": "edit"}
        for model, aspect_ratio, options, prompt in (
            ("vendor-a-seedance-2-5", None, edit_subtask, "人物从门口走到窗边"),
            ("vendor-a-seedance-2-5", "16:9", edit_subtask, "人物从门口走到窗边"),
            ("happywan", None, edit_subtask, "人物从门口走到窗边"),
            ("happywan", "adaptive", edit_subtask, "人物从门口走到窗边"),
            ("wan3.0-video-prime", None, None, "编辑视频，人物从门口走到窗边"),
        ):
            body = _transition_body(
                left,
                right,
                conversation_id=str(conversation),
                mode="video_edit",
                model=model,
                left_end_ms=2000,
                right_start_ms=1000,
            )
            del body["seconds"]
            if aspect_ratio is not None:
                body["aspect_ratio"] = aspect_ratio
            r_ve = await http.post("/generations/video-transitions", json=body)
            assert r_ve.status_code == 202, r_ve.text
            ve = await world.repo.get(uuid.UUID(r_ve.json()["generation"]["id"]), owner=None)
            ve_req = stored_request(ve)
            assert isinstance(ve_req, VideoTransitionRequest)
            assert ve_req.reference_video_urls == [
                public_url(MEDIA_PATHS.transition_clip(job_id=ve.id))
            ]
            assert (ve_req.reference_image_urls, ve_req.seconds) == ([], -1)
            assert (ve_req.provider_options, ve_req.prompt, ve_req.aspect_ratio) == (
                options,
                prompt,
                aspect_ratio,
            )

        for left_end_ms, right_start_ms in ((6000, 4000), (2000, 0), (6050, 4050)):
            body = _transition_body(
                left,
                right,
                conversation_id=str(conversation),
                mode="video_edit",
                left_end_ms=left_end_ms,
                right_start_ms=right_start_ms,
            )
            del body["seconds"]
            assert (await http.post("/generations/video-transitions", json=body)).status_code == 202

        # Read-back stage for both modes
        for mode in ("first_last_frame", "video_edit"):
            tr = await seed_job(
                engine,
                replace(
                    make_job(
                        transition_request(mode=mode, left_job_id=left.id),
                        owner_user_id=owner.user_id,
                        source_job_id=left.id,
                        root_job_id=left.id,
                        status=STATUS_SUBMITTING,
                    ),
                    provider_status="fetching",
                ),
            )
            body_out = (await http.get(f"/generations/{tr.id}")).json()["generation"]
            assert (body_out["clipStage"], body_out["rangeStartMs"], body_out["rangeEndMs"]) == (
                "fetching",
                None,
                None,
            )
            assert body_out["request"] == request_to_payload(stored_request(tr))


async def test_transitions_refuse_invalid_combinations_and_unreadable_probe(
    engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner = await make_principal(engine, "generation:submit")
    conversation = uuid.uuid4()
    left, right = await _seed_pair(engine, owner=owner.user_id, conversation=conversation)
    long_left, long_right = await _seed_pair(
        engine, owner=owner.user_id, conversation=conversation, duration_ms=30000
    )
    elsewhere = await seed_take(engine, owner=owner.user_id, conversation=uuid.uuid4())
    right_edit = await seed_edit(engine, right)
    trial = await seed_job(
        engine,
        make_job(
            trial_request(),
            status=STATUS_COMPLETED,
            owner_user_id=owner.user_id,
            conversation_id=conversation,
            output=GenerationOutput(url=BASE_URL, duration_ms=6000),
        ),
    )
    world = await build_world(engine, video_models=(*VIDEO_MODELS, "other-model"))
    seeded = await world.job_ids()
    video_edit: dict[str, Any] = {"mode": "video_edit", "seconds": None}

    flaws: list[tuple[str, dict[str, object]]] = [
        ("same_job", {"right_job_id": str(left.id)}),
        ("left_elsewhere", {"left_job_id": str(elsewhere.id)}),
        ("right_is_edit", {"right_job_id": str(right_edit.id)}),
        ("left_is_trial", {"left_job_id": str(trial.id)}),
        ("left_end_over", {"left_end_ms": 6051}),
        ("right_start_over", {"right_start_ms": 6051}),
        ("clip_too_short", {**video_edit, "left_end_ms": 5000, "right_start_ms": 2999}),
        (
            "clip_too_long",
            {
                **video_edit,
                "model": "happywan",
                "left_job_id": str(long_left.id),
                "right_job_id": str(long_right.id),
                "left_end_ms": 4000,
                "right_start_ms": 19001,
            },
        ),
        ("flf_no_seconds", {"seconds": None}),
        ("flf_seconds_over", {"seconds": 31}),
        ("flf_auto_seconds", {"seconds": -1}),
        ("ve_with_seconds", {"mode": "video_edit", "seconds": 5}),
        ("model_not_clip", {"model": "other-model"}),
        ("own_ref_images", {"reference_image_urls": ["https://cdn.test/first.png"]}),
    ]
    async with world.client(owner) as http:
        for name, extra in flaws:
            body = {
                k: v
                for k, v in _transition_body(
                    left, right, conversation_id=str(conversation), **extra
                ).items()
                if v is not None
            }
            r = await http.post("/generations/video-transitions", json=body)
            assert r.status_code == 422, f"{name}: {r.text}"

        fixed_aspect = {
            k: v
            for k, v in _transition_body(
                left,
                right,
                conversation_id=str(conversation),
                **video_edit,
                model="happywan",
                aspect_ratio="16:9",
            ).items()
            if v is not None
        }
        r = await http.post("/generations/video-transitions", json=fixed_aspect)
        assert r.status_code == 422 and "aspect_ratio" in r.json()["detail"], r.text

        with monkeypatch.context() as mp:
            mp.setattr(generation_service, "clip_model", _without_edit)
            body = {
                k: v
                for k, v in _transition_body(
                    left, right, conversation_id=str(conversation), **video_edit
                ).items()
                if v is not None
            }
            r = await http.post("/generations/video-transitions", json=body)
            assert r.status_code == 422, r.text
    assert await world.new_jobs(seeded) == []

    # Unmeasured sides probed; unreadable right side refused
    u_left, u_right = await _seed_pair(engine, owner=owner.user_id, duration_ms=None)
    w_ok = await build_world(engine, durations={BASE_URL: 6000, RIGHT_URL: 6000})
    w_bad = await build_world(engine, durations={BASE_URL: 6000})
    before_probe = await w_ok.job_ids()
    async with w_ok.client(owner) as http:
        r_ok = await http.post(
            "/generations/video-transitions", json=_transition_body(u_left, u_right)
        )
    async with w_bad.client(owner) as http:
        r_bad = await http.post(
            "/generations/video-transitions", json=_transition_body(u_left, u_right)
        )
    assert r_ok.status_code == 202
    assert r_bad.status_code == 422 and "右侧素材片" in r_bad.json()["detail"]
    assert len(await w_ok.new_jobs(before_probe)) == 1
