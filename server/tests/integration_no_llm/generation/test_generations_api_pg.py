from __future__ import annotations

import json
import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_PENDING,
    STATUS_SUBMITTED,
    STATUS_SUBMITTING,
    GenerationJob,
    GenerationOutput,
    GenerationStatus,
)
from iclip.domains.generation.schemas import (
    MAX_METADATA_CHARS,
    VideoGenerationIn,
)
from iclip.domains.identity.rbac import ACT_AS_PERMISSION
from tests.helpers.generation import (
    SHOT_IMAGE_URLS,
    SHOT_PROMPT,
    FixedLineage,
    edit_request,
    external_base,
    image_request,
    make_composite,
    make_cut,
    make_edit,
    make_job,
    stored_request,
    video_request,
    video_shot,
)
from tests.helpers.generation_world import (
    BASE_URL,
    VIDEO_MODELS,
    GenerationWorld,
    build_world,
    make_api_key,
    make_principal,
    seed_edit,
    seed_job,
    seed_take,
)

VIDEO_BODY: dict[str, Any] = {
    "model": "vendor-a-seedance-2-5",
    "prompt": "一只猫跳上窗台",
    "aspect_ratio": "16:9",
    "seconds": 5,
}
IMAGE_BODY: dict[str, Any] = {"prompt": "一只猫的正面特写", "aspectRatio": "1:1"}
SHOT_BODY: dict[str, Any] = {
    "model": "vendor-a-seedance-2-5",
    "aspect_ratio": "16:9",
    "seconds": 6,
    "reference_image_urls": SHOT_IMAGE_URLS,
    "shot": video_shot(),
}


def _url_of(name: str, *, ext: str = "png") -> str:
    return f"https://cdn.test/{name}.{ext}"


async def _seed_composite(engine: AsyncEngine, owner: uuid.UUID, **fields: Any) -> GenerationJob:
    take = await seed_take(engine, owner=owner)
    edit = await seed_edit(engine, take)
    comp = make_composite(edit, owner_user_id=owner, **fields)
    return await seed_job(engine, comp)


async def test_video_submit_models_draft_passthrough_shot_and_reference_ids(
    engine: AsyncEngine,
) -> None:
    me = await make_principal(engine, "generation:submit", "generation:read")
    listed, missing = uuid.uuid4(), uuid.uuid4()
    world = await build_world(engine, video_provider_name="video_api", listed=[listed], drafts=True)

    async with world.client(me) as http:
        for model in VIDEO_MODELS:
            resp = await http.post("/generations/video", json={**VIDEO_BODY, "model": model})
            assert resp.status_code == 202, resp.text
            job = await world.repo.get(uuid.UUID(resp.json()["task_id"]), owner=None)
            assert resp.json() == {"task_id": str(job.id)}
            assert (job.status, job.kind, job.provider) == (STATUS_PENDING, "video", "video_api")
            payload = stored_request(job).model_dump()
            assert (payload["model"], payload["user_name"]) == (model, "tester")

        r_draft = await http.post(
            "/generations/video",
            json={**VIDEO_BODY, "resolution": "480p", "provider_options": {"draft": True}},
        )
        assert r_draft.status_code == 202, r_draft.text
        draft_job = await world.repo.get(uuid.UUID(r_draft.json()["task_id"]), owner=None)
        assert (draft_job.kind, draft_job.operation, draft_job.source_job_id) == (
            "video",
            "generate",
            None,
        )
        assert isinstance(draft_job.request, VideoGenerationIn)
        assert (draft_job.request.provider_options, draft_job.request.resolution) == (
            {"draft": True},
            "480p",
        )

        r_bad_ref = await http.post(
            "/generations/video", json={**VIDEO_BODY, "reference_ids": [str(listed), str(missing)]}
        )
        assert r_bad_ref.status_code == 422 and str(missing) in r_bad_ref.json()["detail"]
        r_ok_ref = await http.post(
            "/generations/video", json={**VIDEO_BODY, "reference_ids": [str(listed)]}
        )
        assert r_ok_ref.status_code == 202
        ref_job = await world.repo.get(uuid.UUID(r_ok_ref.json()["task_id"]), owner=None)
        assert stored_request(ref_job).model_dump()["reference_ids"] == [listed]

        r_pass = await http.post(
            "/generations/video",
            json={
                **VIDEO_BODY,
                "aspect_ratio": "7:3",
                "seconds": -1,
                "resolution": "1440p-SR",
                "generate_audio": False,
                "provider_options": {"output_format": "mov"},
                "reference_video_urls": ["https://cdn.test/ref.mp4"],
            },
        )
        assert r_pass.status_code == 202
        pass_payload = stored_request(
            await world.repo.get(uuid.UUID(r_pass.json()["task_id"]), owner=None)
        ).model_dump()
        assert (
            pass_payload["provider_options"],
            pass_payload["seconds"],
            pass_payload["resolution"],
            pass_payload["generate_audio"],
        ) == ({"output_format": "mov"}, -1, "1440p-SR", False)

        r_shot = await http.post("/generations/video", json=SHOT_BODY)
        assert r_shot.status_code == 202, r_shot.text
        shot_payload = stored_request(
            await world.repo.get(uuid.UUID(r_shot.json()["task_id"]), owner=None)
        ).model_dump()
        assert shot_payload["prompt"] == SHOT_PROMPT
        assert shot_payload["shot"] == {
            "global_settings": "人物保持一致。",
            "timeline": [
                {
                    "timestamps": (0, 6),
                    "prompt": "走向镜头 @Image1，停下 @Image2。",
                    "image_indexes": [1, 2],
                }
            ],
        }
        assert world.cleared.calls == [], "没传 conversationId 不触发回调"


async def test_video_rejects_unallowed_models_validation_envelope_and_broken_queue(
    engine: AsyncEngine,
) -> None:
    me = await make_principal(engine, "generation:submit")
    broken = await build_world(engine, broken_queue=True)
    async with broken.client(me) as http:
        for bad_model in (
            "vendor-b-seedance-2-5",
            "vendor-c-seedance-2-5",
            "vendor-a-seedance-unknown",
        ):
            r = await http.post("/generations/video", json={**VIDEO_BODY, "model": bad_model})
            assert r.status_code == 422 and "vendor-a-seedance-2-5" in r.json()["detail"]

        r_ftp = await http.post(
            "/generations/video", json={**VIDEO_BODY, "reference_image_urls": ["ftp://cdn/a.png"]}
        )
        assert r_ftp.status_code == 422
        assert r_ftp.json() == {
            "detail": "reference_image_urls: [0] 必须是 http:// 或 https:// 地址"
        }
    assert await broken.all_jobs() == []

    async with broken.client(me) as http:
        with pytest.raises(RuntimeError, match="排队失败"):
            await http.post("/generations/video", json=VIDEO_BODY)
    stored = await broken.only_new()
    assert (stored.status, stored.error_code) == (STATUS_FAILED, "QUEUE_DEFER_FAILED")


async def test_caller_user_name_rules_and_submit_permissions(engine: AsyncEngine) -> None:
    me = await make_principal(engine, "generation:submit")
    reader = await make_principal(engine, "generation:read")
    key = await make_api_key(engine, "generation:submit")
    world = await build_world(engine)

    async with world.client(key) as http:
        v_nameless = await http.post("/generations/video", json=VIDEO_BODY)
        v_named = await http.post(
            "/generations/video", json={**VIDEO_BODY, "user_name": "designer-zhang"}
        )
        i_nameless = await http.post("/generations/image", json=IMAGE_BODY)
    assert v_nameless.status_code == 422 and "user_name" in v_nameless.json()["detail"]
    assert v_named.status_code == 202 and i_nameless.status_code == 422
    v_job = await world.repo.get(uuid.UUID(v_named.json()["task_id"]), owner=None)
    assert v_job.api_key_id == key.api_key_id
    assert stored_request(v_job).model_dump()["user_name"] == "designer-zhang"

    async with world.client(me) as http:
        assert (
            await http.post("/generations/video", json={**VIDEO_BODY, "user_name": "bob"})
        ).status_code == 422
        assert (
            await http.post("/generations/video", json={**VIDEO_BODY, "user_name": "tester"})
        ).status_code == 202
        i_ok = await http.post("/generations/image", json=IMAGE_BODY)
        assert (
            i_ok.status_code == 202 and i_ok.json()["generation"]["request"]["userName"] == "tester"
        )
        assert (
            await http.post("/generations/image", json={**IMAGE_BODY, "userName": "bob"})
        ).status_code == 422

    endpoints: list[tuple[str, dict[str, Any]]] = [
        ("/generations/video", VIDEO_BODY),
        ("/generations/image", IMAGE_BODY),
        (
            "/generations/video-edits",
            {
                "mode": "edit",
                "model": "vendor-a-seedance-2-5",
                "prompt": "改",
                "range_start_ms": 1000,
                "range_end_ms": 5000,
                "source_job_id": str(uuid.uuid4()),
            },
        ),
        (
            "/generations/video-transitions",
            {
                "mode": "first_last_frame",
                "model": "vendor-a-seedance-2-5",
                "prompt": "转场",
                "left_end_ms": 3000,
                "right_start_ms": 1000,
                "seconds": 5,
                "left_job_id": str(uuid.uuid4()),
                "right_job_id": str(uuid.uuid4()),
            },
        ),
        (
            "/generations/video-composites",
            {
                "baseJobId": str(uuid.uuid4()),
                "segments": [{"sourceJobId": str(uuid.uuid4()), "start": 0}],
            },
        ),
    ]
    async with world.client(reader) as http_403, world.client(None) as http_401:
        for path, body in endpoints:
            assert (await http_403.post(path, json=body)).status_code == 403
            assert (await http_401.post(path, json=body)).status_code == 401


async def test_read_ownership_historical_model_origin_columns_and_list_guards(
    engine: AsyncEngine,
) -> None:
    owner = await make_principal(engine, "generation:submit", "generation:read")
    stranger = await make_principal(engine, "generation:read")
    manager = await make_principal(engine, "generation:read", "users:manage")
    historical = replace(
        make_job(video_request(model="vendor-b-retired-video"), owner_user_id=owner.user_id),
        provider="partner-app",
    )
    world = await build_world(engine, [historical])

    async with world.client(stranger) as http:
        assert (await http.get(f"/generations/{historical.id}")).status_code == 404
        assert (await http.get(f"/generations/video/{historical.id}")).status_code == 404

    async with world.client(manager) as http:
        assert (await http.get(f"/generations/{historical.id}")).status_code == 200
        assert (await http.get(f"/generations/video/{historical.id}")).status_code == 200

    conversation_id, task_id = uuid.uuid4(), uuid.uuid4()
    async with world.client(owner) as http:
        hist = (await http.get(f"/generations/{historical.id}")).json()["generation"]
        assert hist["request"]["model"] == "vendor-b-retired-video"
        assert {"provider", "providerTaskId", "providerStatus", "submittedAt"}.isdisjoint(hist)
        assert {"taskId", "watermarkOutputUrl"} <= set(hist)

        r_origin = await http.post(
            "/generations/video",
            json={
                **VIDEO_BODY,
                "conversation_id": str(conversation_id),
                "metadata": {"path": "video_shot.json", "shot": 3},
                "task_id": str(task_id),
            },
        )
        r_shot = await http.post(
            "/generations/video", json={**VIDEO_BODY, "shot_index": 3, "metadata": {"frame": 1}}
        )
        r_tag = await http.post("/generations/video", json={**VIDEO_BODY, "metadata": {"shot": 9}})
        rec_origin = (await http.get(f"/generations/{r_origin.json()['task_id']}")).json()[
            "generation"
        ]
        rec_shot = (await http.get(f"/generations/{r_shot.json()['task_id']}")).json()["generation"]
        rec_tag = (await http.get(f"/generations/{r_tag.json()['task_id']}")).json()["generation"]

        for bad_params in (
            {"metadata": "not json"},
            {"metadata": "[1]"},
            {"limit": "0"},
            {"limit": "1000"},
            {"shotIndex": "0"},
            {"operation": "clip"},
        ):
            assert (await http.get("/generations", params=bad_params)).status_code == 422
        r_over = await http.get(
            "/generations", params={"metadata": json.dumps({"note": "x" * 2001})}
        )
        assert r_over.status_code == 422
        detail = r_over.json()["detail"]
        assert str(MAX_METADATA_CHARS) in detail and not detail.startswith("Value error")

    assert (rec_origin["metadata"], rec_origin["taskId"]) == (
        {"path": "video_shot.json", "shot": 3},
        str(task_id),
    )
    assert {"conversation_id", "metadata", "task_id"}.isdisjoint(rec_origin["request"])
    assert (rec_shot["shotIndex"], rec_shot["metadata"]) == (3, {"frame": 1})
    assert (rec_tag["shotIndex"], rec_tag["metadata"]) == (None, {"shot": 9})
    assert "shot_index" not in rec_shot["request"]


async def test_fork_listing_includes_inherited_only_when_readable(engine: AsyncEngine) -> None:
    forker = await make_principal(engine, "generation:read")
    source, fork = uuid.uuid4(), uuid.uuid4()
    forked_at = datetime.now(UTC)
    inherited = make_job(
        video_request(),
        status=STATUS_COMPLETED,
        conversation_id=source,
        created_at=forked_at - timedelta(minutes=2),
        finished_at=forked_at - timedelta(minutes=1),
        output=GenerationOutput(url="https://example.com/source.mp4"),
    )
    own = make_job(video_request(), owner_user_id=forker.user_id, conversation_id=fork)
    for idx, readable in enumerate((True, False)):
        world = await build_world(
            engine,
            [inherited, own] if idx == 0 else [],
            lineage=FixedLineage({fork: ((source, forked_at),)}, readable=readable),
        )
        async with world.client(forker) as http:
            response = await http.get(f"/generations?conversationId={fork}")
        assert response.status_code == 200
        listed = {item["id"] for item in response.json()["items"]}
        assert listed == ({str(own.id), str(inherited.id)} if readable else {str(own.id)})


async def test_read_back_fields_clip_stages_and_video_task_endpoint(engine: AsyncEngine) -> None:
    owner = await make_principal(engine, "generation:read")
    finished_at = datetime.now(UTC)
    take = await seed_take(engine, owner=owner.user_id, duration_ms=None)
    edit = await seed_job(
        engine,
        make_edit(
            take,
            owner_user_id=owner.user_id,
            status=STATUS_COMPLETED,
            range_start_ms=800,
            range_end_ms=4000,
            output=GenerationOutput(
                url="https://cdn.test/edit.mp4", watermark_url="https://cdn.test/edit-wm.mp4"
            ),
            finished_at=finished_at,
        ),
    )
    frame_edit = await seed_job(
        engine,
        make_job(
            image_request(source_url="https://elsewhere.test/base.png"),
            owner_user_id=owner.user_id,
            status=STATUS_COMPLETED,
        ),
    )
    comp_measured = await _seed_composite(
        engine,
        owner.user_id,
        status=STATUS_COMPLETED,
        output=GenerationOutput(url="https://cdn.test/master.mp4", duration_ms=7040),
    )
    comp_uploading = await _seed_composite(engine, owner.user_id, status=STATUS_SUBMITTING)
    comp_uploading = await seed_job(
        engine,
        replace(
            make_composite(await seed_edit(engine, take), owner_user_id=owner.user_id),
            status=STATUS_SUBMITTING,
            provider_status="uploading",
        ),
    )
    edit_processing = await seed_job(
        engine,
        replace(
            make_edit(take, owner_user_id=owner.user_id, status=STATUS_SUBMITTING),
            provider_status="processing",
        ),
    )
    img_clip = await seed_job(
        engine,
        replace(
            make_job(
                edit_request(reference_video_urls=[], seconds=5),
                owner_user_id=owner.user_id,
                source_job_id=take.id,
                root_job_id=take.id,
                status=STATUS_SUBMITTING,
            ),
            provider_status="processing",
        ),
    )
    stage_checks: list[tuple[GenerationStatus, str | None]] = [
        (STATUS_PENDING, None),
        (STATUS_FAILED, "uploading"),
        (STATUS_SUBMITTING, "whatever"),
        (STATUS_SUBMITTED, "queued"),
    ]
    non_stages = [
        await seed_job(
            engine,
            replace(
                make_composite(await seed_edit(engine, take), owner_user_id=owner.user_id),
                status=st,
                provider_status=ps,
            ),
        )
        for st, ps in stage_checks
    ]
    in_flight = [
        await seed_job(engine, make_job(video_request(), owner_user_id=owner.user_id, status=st))
        for st in (STATUS_PENDING, STATUS_SUBMITTING, STATUS_SUBMITTED)
    ]
    done_vid = await seed_job(
        engine,
        make_job(
            video_request(),
            owner_user_id=owner.user_id,
            status=STATUS_COMPLETED,
            output=GenerationOutput(
                url="https://cdn.test/v.mp4", watermark_url="https://cdn.test/v-wm.mp4"
            ),
        ),
    )
    failed_vid = await seed_job(
        engine,
        make_job(
            video_request(),
            owner_user_id=owner.user_id,
            status=STATUS_FAILED,
            error_code="PROVIDER_ERROR",
            error_message="Reference video duration exceeds the limit.",
        ),
    )
    img_job = await seed_job(engine, make_job(image_request(), owner_user_id=owner.user_id))
    cell = await seed_job(engine, make_cut(img_job))
    world = await build_world(engine)

    async with world.client(owner) as http:
        edit_body = (await http.get(f"/generations/{edit.id}")).json()["generation"]
        assert (
            edit_body["kind"],
            edit_body["operation"],
            edit_body["sourceJobId"],
            edit_body["rootJobId"],
            edit_body["rangeStartMs"],
            edit_body["rangeEndMs"],
        ) == ("video", "generate", str(take.id), str(take.id), 800, 4000)
        assert datetime.fromisoformat(str(edit_body["finishedAt"])) == finished_at
        assert {"range_start_ms", "range_end_ms"}.isdisjoint(edit_body["request"])

        frame_body = (await http.get(f"/generations/{frame_edit.id}")).json()["generation"]
        assert (frame_body["sourceJobId"], frame_body["sourceUrl"]) == (
            None,
            "https://elsewhere.test/base.png",
        )
        assert "sourceUrl" not in frame_body["request"]

        assert (await http.get(f"/generations/{comp_measured.id}")).json()["generation"][
            "durationMs"
        ] == 7040
        assert (await http.get(f"/generations/{take.id}")).json()["generation"][
            "durationMs"
        ] is None
        assert (await http.get(f"/generations/{comp_uploading.id}")).json()["generation"][
            "clipStage"
        ] == "uploading"
        assert (await http.get(f"/generations/{edit_processing.id}")).json()["generation"][
            "clipStage"
        ] == "processing"
        assert (await http.get(f"/generations/{img_clip.id}")).json()["generation"][
            "clipStage"
        ] is None
        for job in non_stages:
            assert (await http.get(f"/generations/{job.id}")).json()["generation"][
                "clipStage"
            ] is None

        for job, word in zip(in_flight, ("queued", "running", "running"), strict=True):
            body = (await http.get(f"/generations/video/{job.id}")).json()
            assert (body["task_id"], body["type"], body["status"]) == (str(job.id), "video", word)
            assert body["result"] is None and body["error"] is None

        succ = (await http.get(f"/generations/video/{done_vid.id}")).json()
        assert succ["status"] == "succeeded" and succ["result"] == {
            "output_url": "https://cdn.test/v.mp4",
            "watermark_output_url": "https://cdn.test/v-wm.mp4",
        }
        err = (await http.get(f"/generations/video/{failed_vid.id}")).json()
        assert err["status"] == "failed" and err["error"] == {
            "code": "PROVIDER_ERROR",
            "message": "Reference video duration exceeds the limit.",
        }

        assert (await http.get(f"/generations/video/{img_job.id}")).status_code == 404
        assert (await http.get(f"/generations/video/{comp_measured.id}")).status_code == 404
        assert (await http.get(f"/generations/video/{edit.id}")).status_code == 200
        cell_body = (await http.get(f"/generations/{cell.id}")).json()["generation"]
        assert (cell_body["operation"], cell_body["request"]) == ("cut", None)


async def test_video_and_image_models_endpoints_and_image_intake(engine: AsyncEngine) -> None:
    caller = await make_principal(engine, "generation:submit", "generation:read")
    no_perm = await make_principal(engine)
    world = await build_world(engine)

    async with world.client(caller) as http:
        v_models = (await http.get("/generations/video-models")).json()
        assert v_models == {
            "default": "vendor-a-seedance-2-5",
            "items": list(VIDEO_MODELS),
            "clipModels": [
                {
                    "id": "vendor-a-seedance-2-5-flash",
                    "maxReferenceImages": 10,
                    "image": {"minSeconds": 4, "maxSeconds": 30, "defaultSeconds": 5},
                    "edit": {"minSeconds": 4, "maxSeconds": 30},
                },
                {
                    "id": "vendor-a-seedance-2-5",
                    "maxReferenceImages": 30,
                    "image": {"minSeconds": 4, "maxSeconds": 30, "defaultSeconds": 5},
                    "edit": {"minSeconds": 4, "maxSeconds": 30},
                },
                {
                    "id": "happywan",
                    "maxReferenceImages": 30,
                    "image": {"minSeconds": 2, "maxSeconds": 45, "defaultSeconds": 5},
                    "edit": {"minSeconds": 2, "maxSeconds": 45},
                },
                {
                    "id": "wan3.0-video-prime",
                    "maxReferenceImages": 10,
                    "image": {"minSeconds": 2, "maxSeconds": 30, "defaultSeconds": 5},
                    "edit": {"minSeconds": 1, "maxSeconds": 15},
                },
            ],
            "draftModels": [],
        }

        i_models = (await http.get("/generations/image-models")).json()
        assert i_models["default"] == "nano_banana_pro"
        assert [item["model"] for item in i_models["items"]] == [
            "nano_banana_pro",
            "seedream_v5_pro",
        ]
        narrow = i_models["items"][1]
        assert (narrow["label"], narrow["resolutions"], narrow["channels"]) == (
            "Seedream 5.0 Pro",
            ["1k", "2k"],
            [],
        )
        assert "4:5" not in narrow["aspectRatios"]

        r_default = await http.post("/generations/image", json=IMAGE_BODY)
        assert r_default.status_code == 202
        assert r_default.json()["generation"]["request"]["model"] == "nano_banana_pro"
        assert r_default.json()["generation"]["request"]["channel"] == "dev"
        default_job = await world.repo.get(
            uuid.UUID(r_default.json()["generation"]["id"]), owner=None
        )
        assert default_job.provider == "nano_banana_pro"

        r_custom = await http.post(
            "/generations/image",
            json={**IMAGE_BODY, "model": "seedream_v5_pro", "resolution": "1k"},
        )
        assert r_custom.status_code == 202
        assert r_custom.json()["generation"]["request"]["channel"] is None
        custom_job = await world.repo.get(
            uuid.UUID(r_custom.json()["generation"]["id"]), owner=None
        )
        assert custom_job.provider == "seedream_v5_pro"

        for bad in (
            {"model": "没装配过的一家"},
            {"model": "seedream_v5_pro", "aspectRatio": "4:5"},
            {"model": "seedream_v5_pro", "resolution": "4k"},
            {"model": "seedream_v5_pro", "channel": "dev"},
        ):
            r = await http.post("/generations/image", json={**IMAGE_BODY, **bad})
            assert r.status_code == 422 and r.json()["detail"]

    async with world.client(no_perm) as http:
        assert (await http.get("/generations/video-models")).status_code == 403
        assert (await http.get("/generations/image-models")).status_code == 403

    drafts_world = await build_world(
        engine,
        video_models=(
            "mmt-seedance-2-5-flash",
            "mmt-seedance-2-0",
            "mmt-seedance-2-5",
            "mmt-seedance-2-6",
            "mmt-seedance-2-6-flash",
            "happywan-prime",
            "wan3.0-video-prime",
        ),
        drafts=True,
    )
    async with drafts_world.client(caller) as http:
        dm = (await http.get("/generations/video-models")).json()
    assert dm["draftModels"] == ["mmt-seedance-2-5"]
    assert {clip["id"]: clip["maxReferenceImages"] for clip in dm["clipModels"]} == {
        "mmt-seedance-2-5-flash": 10,
        "mmt-seedance-2-5": 30,
        "mmt-seedance-2-6": 30,
        "mmt-seedance-2-6-flash": 10,
        "happywan-prime": 30,
        "wan3.0-video-prime": 10,
    }
    assert {
        "id": "mmt-seedance-2-6",
        "maxReferenceImages": 30,
        "image": {"minSeconds": 4, "maxSeconds": 30, "defaultSeconds": 5},
        "edit": {"minSeconds": 4, "maxSeconds": 30},
    } in dm["clipModels"]


async def test_frame_edit_source_resolution_and_sourced_read_back(engine: AsyncEngine) -> None:
    me = await make_principal(engine, "generation:submit", "generation:read")
    manager = await make_principal(
        engine, "generation:submit", "generation:read", "users:manage", user_id=me.user_id
    )
    key = await make_api_key(engine, "generation:submit", "generation:read", ACT_AS_PERMISSION)
    someone = await make_principal(engine, "generation:read")
    conversation, source, elsewhere = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    forked_at = datetime.now(UTC) - timedelta(minutes=30)
    done = forked_at - timedelta(minutes=10)

    def _img(
        name: str,
        *,
        owner: uuid.UUID,
        conv: uuid.UUID,
        src: uuid.UUID | None = None,
        fin: datetime | None = None,
    ) -> GenerationJob:
        at = fin or datetime.now(UTC) - timedelta(minutes=5)
        return make_job(
            image_request(),
            status=STATUS_COMPLETED,
            owner_user_id=owner,
            conversation_id=conv,
            source_job_id=src,
            output=GenerationOutput(url=_url_of(name)),
            created_at=at - timedelta(minutes=1),
            finished_at=at,
        )

    mine = _img("mine", owner=me.user_id, conv=conversation)
    my_edit = _img("my-edit", owner=me.user_id, conv=conversation, src=mine.id)
    ancestor = _img("ancestor", owner=someone.user_id, conv=source, fin=done)
    foreign = _img("foreign", owner=me.user_id, conv=elsewhere)
    theirs = _img("theirs", owner=someone.user_id, conv=uuid.uuid4(), fin=done)
    inherited_edit = _img(
        "inherited-edit", owner=someone.user_id, conv=source, src=theirs.id, fin=done
    )
    take = make_job(
        video_request(),
        status=STATUS_COMPLETED,
        owner_user_id=me.user_id,
        conversation_id=conversation,
        output=GenerationOutput(url=_url_of("take", ext="mp4")),
        finished_at=done,
    )
    base_jobs = [mine, my_edit, ancestor, foreign, theirs, inherited_edit, take]
    targets = {"mine": mine, "my_edit": my_edit, "ancestor": ancestor}

    async def _post_frame(
        world: GenerationWorld, granted: Any, url: str, extra: dict[str, Any]
    ) -> tuple[GenerationJob, dict[str, Any]]:
        before = await world.job_ids()
        async with world.client(granted) as http:
            r = await http.post(
                "/generations/image",
                json={**IMAGE_BODY, "conversationId": str(conversation), "sourceUrl": url, **extra},
            )
        assert r.status_code == 202, r.text
        return await world.only_new(before), r.json()["generation"]

    w_read = await build_world(
        engine,
        base_jobs,
        lineage=FixedLineage({conversation: ((source, forked_at),)}, readable=True),
    )
    cases = [
        ("mine", me, "mine", {}),
        ("my-edit", me, "my_edit", {}),
        ("ancestor", me, "ancestor", {}),
        ("my-upload", me, None, {}),
        ("theirs", manager, None, {}),
        ("theirs", key, None, {"userName": "Sara.Hong"}),
        ("foreign", me, None, {}),
        ("take", me, None, {}),
    ]
    for name, caller, expected, extra in cases:
        url = _url_of(name, ext="mp4" if name == "take" else "png")
        job, gen = await _post_frame(w_read, caller, url, extra)
        expected_id = None if expected is None else targets[expected].id
        assert (job.source_job_id, external_base(job)) == (
            (expected_id, None) if expected_id is not None else (None, url)
        )
        assert (gen["sourceUrl"], gen["sourceJobId"]) == (
            url,
            None if expected_id is None else str(expected_id),
        )
        assert "sourceUrl" not in gen["request"]

    w_unreadable = await build_world(
        engine, lineage=FixedLineage({conversation: ((source, forked_at),)}, readable=False)
    )
    job_unr, _ = await _post_frame(w_unreadable, me, _url_of("ancestor"), {})
    assert (job_unr.source_job_id, external_base(job_unr)) == (None, _url_of("ancestor"))

    # Plain image & metadata with sourceUrl key do not record a source
    tag = {"shot": 1, "frame": 2, "sourceUrl": mine.output.url}
    async with w_read.client(me) as http:
        r_plain = await http.post(
            "/generations/image", json={**IMAGE_BODY, "conversationId": str(conversation)}
        )
        r_meta = await http.post(
            "/generations/image",
            json={**IMAGE_BODY, "conversationId": str(conversation), "metadata": tag},
        )
        listed = await http.get(
            "/generations", params={"conversationId": str(conversation), "kind": "image"}
        )
        base_404 = await http.get(f"/generations/{theirs.id}")
    assert r_plain.json()["generation"]["sourceUrl"] is None
    assert (r_meta.json()["generation"]["sourceUrl"], r_meta.json()["generation"]["metadata"]) == (
        None,
        tag,
    )
    by_id = {item["id"]: item for item in listed.json()["items"]}
    assert by_id[str(inherited_edit.id)]["sourceUrl"] == theirs.output.url
    assert base_404.status_code == 404

    # Sourced read-back across take/edit/composite/grid/cut/external-frame
    conv2 = uuid.uuid4()
    t2 = await seed_take(engine, owner=me.user_id, conversation=conv2)
    e2 = await seed_edit(engine, t2)
    c2 = await seed_job(engine, make_composite(e2, owner_user_id=me.user_id, conversation_id=conv2))
    g2 = await seed_job(
        engine,
        make_job(
            image_request(),
            status=STATUS_COMPLETED,
            owner_user_id=me.user_id,
            conversation_id=conv2,
            output=GenerationOutput(url=_url_of("grid")),
        ),
    )
    cell2 = await seed_job(engine, make_cut(g2))
    f2 = await seed_job(
        engine,
        make_job(
            image_request(source_url=_url_of("old-cell")),
            owner_user_id=me.user_id,
            conversation_id=conv2,
        ),
    )
    expected_urls = {
        t2.id: None,
        e2.id: BASE_URL,
        c2.id: BASE_URL,
        g2.id: None,
        cell2.id: _url_of("grid"),
        f2.id: _url_of("old-cell"),
    }
    async with w_read.client(me) as http:
        list2 = await http.get("/generations", params={"conversationId": str(conv2)})
        single2 = {
            j.id: (await http.get(f"/generations/{j.id}")).json()["generation"]["sourceUrl"]
            for j in (t2, e2, c2, g2, cell2, f2)
        }
    assert {
        uuid.UUID(item["id"]): item["sourceUrl"] for item in list2.json()["items"]
    } == expected_urls
    assert single2 == expected_urls
