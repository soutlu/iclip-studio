from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_PENDING,
    STATUS_SUBMITTED,
    GenerationOutput,
)
from tests.helpers.generation import (
    FixedLineage,
    edit_range,
    edit_reference_url,
    image_request,
    make_composite,
    make_job,
    stored_request,
    video_request,
)
from tests.helpers.generation_world import (
    BASE_URL,
    DURATIONS_MS,
    build_world,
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
IMAGE_CLIP: dict[str, Any] = {"mode": "image", "seconds": 5}


async def test_edit_on_take_and_composite_lineage_and_shot_index(engine: AsyncEngine) -> None:
    owner = await make_principal(engine, "generation:submit")
    conversation, task = uuid.uuid4(), uuid.uuid4()
    take = await seed_take(engine, owner=owner.user_id, conversation=conversation, shot_index=4)
    prev_edit = await seed_edit(engine, take)
    composite = await seed_job(
        engine,
        make_composite(
            prev_edit,
            status=STATUS_COMPLETED,
            owner_user_id=owner.user_id,
            conversation_id=conversation,
            output=GenerationOutput(url=BASE_URL),
        ),
    )
    world = await build_world(engine, video_provider_name="video_api")

    async with world.client(owner) as http:
        r_take = await http.post(
            "/generations/video-edits",
            json={
                **EDIT_BODY,
                "source_job_id": str(take.id),
                "conversation_id": str(conversation),
                "task_id": str(task),
                "metadata": {"frame": 1},
            },
        )
        r_comp = await http.post(
            "/generations/video-edits",
            json={
                **EDIT_BODY,
                "source_job_id": str(composite.id),
                "conversation_id": str(conversation),
            },
        )
        r_named_shot = await http.post(
            "/generations/video-edits",
            json={
                **EDIT_BODY,
                "source_job_id": str(take.id),
                "conversation_id": str(conversation),
                "shot_index": 1,
            },
        )

    assert r_take.status_code == 202, r_take.text
    assert r_comp.status_code == 202, r_comp.text
    assert r_named_shot.status_code == 422

    stored = await world.repo.get(uuid.UUID(r_take.json()["generation"]["id"]), owner=None)
    assert (stored.kind, stored.operation, stored.provider, stored.status) == (
        "video",
        "generate",
        "video_api",
        STATUS_PENDING,
    )
    assert (stored.source_job_id, stored.root_job_id, stored.shot_index) == (take.id, take.id, 4)
    assert edit_range(stored) == (1000, 5000)
    assert (stored.conversation_id, stored.task_id, stored.metadata) == (
        conversation,
        task,
        {"frame": 1},
    )
    req = stored_request(stored).model_dump()
    assert req["reference_video_urls"] == [edit_reference_url(stored.id)]
    assert "mode" not in req
    assert req["provider_options"] == {"omni_reference_task_type": "edit"}
    assert (req["user_name"], req["seconds"], req["reference_image_urls"]) == (
        "tester",
        -1,
        ["https://cdn.test/sandal.png"],
    )
    assert world.cleared.calls == [(conversation, owner.user_id), (conversation, owner.user_id)]

    on_comp = await world.repo.get(uuid.UUID(r_comp.json()["generation"]["id"]), owner=None)
    assert (on_comp.source_job_id, on_comp.root_job_id, on_comp.shot_index) == (
        composite.id,
        take.id,
        4,
    )


async def test_inherited_edit_base_requires_readable_fork(engine: AsyncEngine) -> None:
    forker = await make_principal(engine, "generation:submit")
    source, fork = uuid.uuid4(), uuid.uuid4()
    forked_at = datetime.now(UTC)
    inherited = await seed_job(
        engine,
        make_job(
            video_request(),
            status=STATUS_COMPLETED,
            conversation_id=source,
            created_at=forked_at - timedelta(minutes=2),
            finished_at=forked_at - timedelta(minutes=1),
            output=GenerationOutput(url="https://example.com/source.mp4"),
        ),
    )
    for readable in (False, True):
        world = await build_world(
            engine, lineage=FixedLineage({fork: ((source, forked_at),)}, readable=readable)
        )
        async with world.client(forker) as http:
            resp = await http.post(
                "/generations/video-edits",
                json={
                    **EDIT_BODY,
                    "conversation_id": str(fork),
                    "source_job_id": str(inherited.id),
                },
            )
        assert resp.status_code == (202 if readable else 422), resp.text
        if readable:
            edit = await world.repo.get(uuid.UUID(resp.json()["generation"]["id"]), owner=None)
            assert (edit.conversation_id, edit.owner_user_id, edit.root_job_id) == (
                fork,
                forker.user_id,
                inherited.id,
            )


async def test_edit_rejects_out_of_scope_non_master_and_invalid_inputs(
    engine: AsyncEngine,
) -> None:
    owner = await make_principal(engine, "generation:submit")
    other_user = await make_principal(engine, "generation:submit")
    conversation, parent = uuid.uuid4(), uuid.uuid4()
    forked_at = datetime.now(UTC)

    own_take = await seed_take(engine, owner=owner.user_id, conversation=conversation)
    other_owner_take = await seed_take(engine, owner=other_user.user_id, conversation=conversation)
    other_conv_take = await seed_take(engine, owner=owner.user_id, conversation=uuid.uuid4())
    late_parent_take = await seed_take(
        engine,
        owner=owner.user_id,
        conversation=parent,
        finished_at=forked_at + timedelta(minutes=1),
    )
    in_flight = await seed_take(
        engine, owner=owner.user_id, conversation=conversation, status=STATUS_SUBMITTED
    )
    edit_src = await seed_edit(engine, own_take)
    img_src = await seed_job(
        engine,
        make_job(
            image_request(),
            status=STATUS_COMPLETED,
            owner_user_id=owner.user_id,
            conversation_id=conversation,
        ),
    )
    world = await build_world(
        engine,
        broken_queue=True,
        lineage=FixedLineage({conversation: ((parent, forked_at),)}),
    )
    seeded = await world.job_ids()

    async with world.client(owner) as http:
        missing = await http.post(
            "/generations/video-edits",
            json={
                **EDIT_BODY,
                "source_job_id": str(uuid.uuid4()),
                "conversation_id": str(conversation),
            },
        )
        assert missing.status_code == 422
        missing_detail = missing.json()["detail"]

        for bad_scope in (other_owner_take.id, other_conv_take.id, late_parent_take.id):
            r = await http.post(
                "/generations/video-edits",
                json={
                    **EDIT_BODY,
                    "source_job_id": str(bad_scope),
                    "conversation_id": str(conversation),
                },
            )
            assert r.status_code == 422 and r.json()["detail"] == missing_detail

        for non_master in (in_flight.id, edit_src.id, img_src.id):
            r = await http.post(
                "/generations/video-edits",
                json={
                    **EDIT_BODY,
                    "source_job_id": str(non_master),
                    "conversation_id": str(conversation),
                },
            )
            assert r.status_code == 422 and "素材片" in r.json()["detail"]

        for flaw in (
            {"range_start_ms": -1},
            {"range_end_ms": 1000},
            {"model": "vendor-c-seedance-2-5"},
            {"mode": "replace"},
            {"reference_video_urls": ["https://cdn.test/clip.mp4"]},
            {"seconds": -1},
            {"mode": "image"},
            {"mode": "image", "seconds": -1},
            {**IMAGE_CLIP, "reference_image_urls": []},
            {**IMAGE_CLIP, "seconds": None},
            {**IMAGE_CLIP, "seconds": 0},
            {**IMAGE_CLIP, "range_end_ms": 7000},
            {
                "model": "vendor-a-seedance-2-5",
                "provider_options": {"omni_reference_task_type": "reference"},
            },
            {
                "model": "vendor-a-seedance-2-5",
                "provider_options": {"omni_reference_task_type": "extend"},
            },
            {
                "model": "vendor-a-seedance-2-5-flash",
                "provider_options": {"omni_reference_task_type": "reference"},
            },
        ):
            r = await http.post(
                "/generations/video-edits",
                json={
                    **EDIT_BODY,
                    "source_job_id": str(own_take.id),
                    "conversation_id": str(conversation),
                    **flaw,
                },
            )
            assert r.status_code == 422, f"{flaw}: {r.text}"

    assert await world.new_jobs(seeded) == []


async def test_edit_and_image_clip_model_duration_and_base_probe_bounds(
    engine: AsyncEngine,
) -> None:
    owner = await make_principal(engine, "generation:submit")
    long_take = await seed_take(engine, owner=owner.user_id, duration_ms=40000)
    longer_take = await seed_take(engine, owner=owner.user_id, duration_ms=50000)
    short_measured = await seed_take(engine, owner=owner.user_id, duration_ms=6000, shot_index=3)
    short_unmeasured = await seed_take(engine, owner=owner.user_id, duration_ms=None)
    world = await build_world(engine, durations=DURATIONS_MS)

    async with world.client(owner) as http:
        edit_cases = [
            (long_take, "vendor-a-seedance-2-5", 1000, 5000, True),
            (long_take, "vendor-a-seedance-2-5", 0, 30000, True),
            (long_take, "vendor-a-seedance-2-5", 1000, 4999, False),
            (long_take, "vendor-a-seedance-2-5", 0, 30001, False),
            (long_take, "vendor-a-seedance-2-5", 36000, 40050, True),
            (long_take, "vendor-a-seedance-2-5", 36001, 40050, False),
            (long_take, "vendor-a-seedance-2-5-flash", 1000, 5000, True),
            (long_take, "vendor-a-seedance-2-5-flash", 1001, 5000, False),
            (longer_take, "happywan", 1000, 3000, True),
            (longer_take, "happywan", 0, 45000, True),
            (longer_take, "happywan", 1000, 2999, False),
            (longer_take, "happywan", 0, 45001, False),
            (long_take, "wan3.0-video-prime", 1000, 2000, True),
            (long_take, "wan3.0-video-prime", 0, 15000, True),
            (long_take, "wan3.0-video-prime", 1000, 1999, False),
            (long_take, "wan3.0-video-prime", 0, 15001, False),
        ]
        for take, model, start_ms, end_ms, ok in edit_cases:
            r = await http.post(
                "/generations/video-edits",
                json={
                    **EDIT_BODY,
                    "source_job_id": str(take.id),
                    "model": model,
                    "range_start_ms": start_ms,
                    "range_end_ms": end_ms,
                },
            )
            assert r.status_code == (202 if ok else 422), f"{model} {start_ms}-{end_ms}: {r.text}"
            if ok:
                job = await world.repo.get(uuid.UUID(r.json()["generation"]["id"]), owner=None)
                assert edit_range(job) == (start_ms, end_ms)
                assert stored_request(job).model_dump()["seconds"] == -1
        assert world.probe.probed == []

        img_cases: list[tuple[str, float, bool]] = [
            ("vendor-a-seedance-2-5-flash", 4, True),
            ("vendor-a-seedance-2-5-flash", 30, True),
            ("vendor-a-seedance-2-5-flash", 3, False),
            ("vendor-a-seedance-2-5-flash", 31, False),
            ("vendor-a-seedance-2-5", 4, True),
            ("vendor-a-seedance-2-5", 30, True),
            ("vendor-a-seedance-2-5", 3, False),
            ("vendor-a-seedance-2-5", 31, False),
            ("happywan", 2, True),
            ("happywan", 45, True),
            ("happywan", 1, False),
            ("happywan", 46, False),
            ("happywan", 2.5, False),
            ("wan3.0-video-prime", 2, True),
            ("wan3.0-video-prime", 30, True),
            ("wan3.0-video-prime", 1, False),
            ("wan3.0-video-prime", 31, False),
        ]
        for model, secs, ok in img_cases:
            r = await http.post(
                "/generations/video-edits",
                json={
                    **EDIT_BODY,
                    "source_job_id": str(short_measured.id),
                    "mode": "image",
                    "model": model,
                    "seconds": secs,
                    "range_end_ms": 2000,
                },
            )
            assert r.status_code == (202 if ok else 422), f"{model} {secs}s: {r.text}"
            if ok:
                job = await world.repo.get(uuid.UUID(r.json()["generation"]["id"]), owner=None)
                payload = stored_request(job).model_dump()
                assert (
                    payload["seconds"],
                    payload["reference_video_urls"],
                    payload["provider_options"],
                ) == (
                    secs,
                    [],
                    None,
                )
        assert world.probe.probed == []

        for base_take, measured in ((short_measured, True), (short_unmeasured, False)):
            world.probe.probed.clear()
            for start_ms, end_ms, ok in (
                (4000, 6000, True),
                (4000, 6050, True),
                (4000, 6051, False),
                (6000, 8000, False),
            ):
                r = await http.post(
                    "/generations/video-edits",
                    json={
                        **EDIT_BODY,
                        "source_job_id": str(base_take.id),
                        "model": "happywan",
                        "range_start_ms": start_ms,
                        "range_end_ms": end_ms,
                    },
                )
                assert r.status_code == (202 if ok else 422), r.text
                if not ok:
                    assert "基底" in r.json()["detail"]
            assert (BASE_URL in world.probe.probed) is not measured

    unreadable = await build_world(engine, durations={})
    async with unreadable.client(owner) as http:
        r_err = await http.post(
            "/generations/video-edits",
            json={**EDIT_BODY, "source_job_id": str(short_unmeasured.id)},
        )
        assert r_err.status_code == 422 and "基底" in r_err.json()["detail"]


async def test_edit_aspect_ratio_resolution_upstream_edit_modes_reference_limits_and_unknown_model(
    engine: AsyncEngine,
) -> None:
    owner = await make_principal(engine, "generation:submit", "generation:read")
    portrait = await seed_take(
        engine,
        owner=owner.user_id,
        request=video_request(aspect_ratio="9:16", resolution="1080p"),
        duration_ms=6000,
    )
    portrait_comp = await seed_job(
        engine,
        make_composite(
            await seed_edit(engine, portrait),
            status=STATUS_COMPLETED,
            owner_user_id=owner.user_id,
            output=GenerationOutput(url=BASE_URL, duration_ms=6000),
        ),
    )
    world = await build_world(engine)

    async with world.client(owner) as http:
        three_urls = [f"https://cdn.test/ref-{i}.png" for i in range(3)]
        for base in (portrait, portrait_comp):
            r3 = await http.post(
                "/generations/video-edits",
                json={
                    **EDIT_BODY,
                    "source_job_id": str(base.id),
                    **IMAGE_CLIP,
                    "reference_image_urls": three_urls,
                },
            )
            assert r3.status_code == 202, r3.text
            p3 = stored_request(
                await world.repo.get(uuid.UUID(r3.json()["generation"]["id"]), owner=None)
            ).model_dump()
            assert (p3["aspect_ratio"], p3["resolution"]) == ("9:16", "1080p")

            r_edit = await http.post(
                "/generations/video-edits", json={**EDIT_BODY, "source_job_id": str(base.id)}
            )
            assert r_edit.status_code == 202
            pe = stored_request(
                await world.repo.get(uuid.UUID(r_edit.json()["generation"]["id"]), owner=None)
            ).model_dump()
            assert (pe["aspect_ratio"], pe["resolution"], pe["prompt"]) == (
                None,
                "1080p",
                EDIT_BODY["prompt"],
            )

        for one_or_two in (
            {**IMAGE_CLIP, "reference_image_urls": ["https://cdn.test/first.png"]},
            {
                **IMAGE_CLIP,
                "reference_image_urls": ["https://cdn.test/first.png", "https://cdn.test/last.png"],
            },
            {"reference_image_urls": three_urls},
        ):
            r = await http.post(
                "/generations/video-edits",
                json={**EDIT_BODY, "source_job_id": str(portrait.id), **one_or_two},
            )
            assert r.status_code == 202
            p = stored_request(
                await world.repo.get(uuid.UUID(r.json()["generation"]["id"]), owner=None)
            ).model_dump()
            assert p["aspect_ratio"] is None

        for ratio in (None, "adaptive"):
            no_ratio = await seed_take(
                engine,
                owner=owner.user_id,
                request=video_request(aspect_ratio=ratio),
                duration_ms=6000,
            )
            comp = await seed_job(
                engine,
                make_composite(
                    await seed_edit(engine, no_ratio),
                    status=STATUS_COMPLETED,
                    owner_user_id=owner.user_id,
                    output=GenerationOutput(url=BASE_URL, duration_ms=6000),
                ),
            )
            r = await http.post(
                "/generations/video-edits",
                json={
                    **EDIT_BODY,
                    "source_job_id": str(comp.id),
                    **IMAGE_CLIP,
                    "reference_image_urls": three_urls,
                },
            )
            assert r.status_code == 422 and "画幅" in r.json()["detail"]

        r_happywan = await http.post(
            "/generations/video-edits",
            json={**EDIT_BODY, "source_job_id": str(portrait.id), "model": "happywan"},
        )
        assert r_happywan.status_code == 202, r_happywan.text
        ph = stored_request(
            await world.repo.get(uuid.UUID(r_happywan.json()["generation"]["id"]), owner=None)
        ).model_dump()
        assert (ph["prompt"], ph["provider_options"], ph["seconds"], ph["aspect_ratio"]) == (
            EDIT_BODY["prompt"],
            {"omni_reference_task_type": "edit"},
            -1,
            None,
        )

        for prompt in ("换成编织凉鞋", "编辑视频，换成编织凉鞋"):
            r = await http.post(
                "/generations/video-edits",
                json={
                    **EDIT_BODY,
                    "source_job_id": str(portrait.id),
                    "model": "wan3.0-video-prime",
                    "prompt": prompt,
                },
            )
            assert r.status_code == 202, r.text
            pw = stored_request(
                await world.repo.get(uuid.UUID(r.json()["generation"]["id"]), owner=None)
            ).model_dump()
            assert (pw["prompt"], pw["provider_options"]) == ("编辑视频，换成编织凉鞋", None)

        for prompt, status in (
            ("改" * 3995, 202),
            ("改" * 3996, 422),
            ("编辑视频，" + "改" * 3995, 202),
        ):
            r = await http.post(
                "/generations/video-edits",
                json={
                    **EDIT_BODY,
                    "source_job_id": str(portrait.id),
                    "model": "wan3.0-video-prime",
                    "prompt": prompt,
                },
            )
            assert r.status_code == status, r.text
            if status == 422:
                assert r.json()["detail"] == "编辑修改要求最多 3995 字，请缩短后重试"
            else:
                sent = stored_request(
                    await world.repo.get(uuid.UUID(r.json()["generation"]["id"]), owner=None)
                ).model_dump()["prompt"]
                assert len(sent) == 4000
        assert len(ph["reference_video_urls"]) == 1

        for model, limit in (
            ("vendor-a-seedance-2-5-flash", 10),
            ("vendor-a-seedance-2-5", 30),
            ("happywan", 30),
            ("wan3.0-video-prime", 10),
        ):
            for editing in (False, True):
                for over in (False, True):
                    urls = [f"https://cdn.test/r-{i}.png" for i in range(limit + over)]
                    r = await http.post(
                        "/generations/video-edits",
                        json={
                            **EDIT_BODY,
                            "source_job_id": str(portrait.id),
                            "model": model,
                            "reference_image_urls": urls,
                            **({} if editing else IMAGE_CLIP),
                        },
                    )
                    assert r.status_code == (422 if over else 202)

    mixed_models = (
        "other-model",
        "atlas-seedance-2-5",
        "atlas-seedance-2-6",
        "atlas-seedance-2-6-flash",
        "happywan-prime",
    )
    mixed = await build_world(engine, video_models=mixed_models)
    async with mixed.client(owner) as http:
        models = (await http.get("/generations/video-models")).json()
        assert models["items"] == list(mixed_models)
        assert [c["id"] for c in models["clipModels"]] == [
            "atlas-seedance-2-5",
            "atlas-seedance-2-6",
            "atlas-seedance-2-6-flash",
            "happywan-prime",
        ]
        for sd26 in ("atlas-seedance-2-6", "atlas-seedance-2-6-flash"):
            r_sd26 = await http.post(
                "/generations/video-edits",
                json={**EDIT_BODY, "source_job_id": str(portrait.id), "model": sd26},
            )
            assert r_sd26.status_code == 202, r_sd26.text
            assert stored_request(
                await mixed.repo.get(uuid.UUID(r_sd26.json()["generation"]["id"]), owner=None)
            ).model_dump()["provider_options"] == {"omni_reference_task_type": "edit"}
        assert (
            await http.post(
                "/generations/video-edits",
                json={
                    **EDIT_BODY,
                    "source_job_id": str(portrait.id),
                    **IMAGE_CLIP,
                    "model": "other-model",
                },
            )
        ).status_code == 422
        assert (
            await http.post(
                "/generations/video",
                json={
                    "model": "other-model",
                    "prompt": "猫",
                    "aspect_ratio": "16:9",
                    "seconds": 5,
                },
            )
        ).status_code == 202
