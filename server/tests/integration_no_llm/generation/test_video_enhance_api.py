from __future__ import annotations

import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta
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
from iclip.domains.generation.queue import submit_queue
from iclip.domains.generation.schemas import VideoEnhanceRequest
from iclip.domains.generation.service import VideoEnhanceSpec
from iclip.domains.identity.acting import placeholder_email
from iclip.domains.identity.rbac import ACT_AS_PERMISSION
from tests.helpers.generation import (
    FAKE_VIDEO_PROVIDER,
    image_request,
    make_composite,
    make_edit,
    make_enhancement,
    make_job,
    make_subtitle,
    trial_request,
    video_request,
    whole_film_request,
)
from tests.helpers.generation_world import (
    GenerationWorld,
    build_world,
    make_api_key,
    make_principal,
    seed_job,
)

ENHANCE = VideoEnhanceSpec(models=("video-enhance",), resolutions=("1080p", "720p"), fps=30)
URL = "/generations/video-enhancements"
NOW = datetime(2026, 10, 20, 9, 0, tzinfo=UTC)


def _take(resolution: str | None = "720p", **fields: Any) -> GenerationJob:
    fields.setdefault("status", STATUS_COMPLETED)
    fields.setdefault("finished_at", NOW)
    fields.setdefault("conversation_id", uuid.uuid4())
    fields.setdefault("shot_index", 3)
    fields.setdefault(
        "output",
        GenerationOutput(
            url=f"https://cdn.test/take-{uuid.uuid4()}.mp4",
            watermark_url="https://cdn.test/take-wm.mp4",
        ),
    )
    return make_job(video_request(resolution=resolution), **fields)


def _composite_of(original: GenerationJob) -> GenerationJob:
    return make_composite(
        make_edit(
            original,
            status=STATUS_COMPLETED,
            output=GenerationOutput(url="https://cdn.test/edit.mp4"),
        ),
        status=STATUS_COMPLETED,
        finished_at=NOW,
        output=GenerationOutput(url=f"https://cdn.test/composite-{uuid.uuid4()}.mp4"),
    )


def _film(*sources: GenerationJob, **fields: Any) -> GenerationJob:
    fields.setdefault("status", STATUS_COMPLETED)
    fields.setdefault("finished_at", NOW)
    fields.setdefault("conversation_id", uuid.uuid4())
    fields.setdefault("output", GenerationOutput(url=f"https://cdn.test/film-{uuid.uuid4()}.mp4"))
    return make_job(whole_film_request(*(source.id for source in sources)), **fields)


async def _tiers_of(world: GenerationWorld, job_id: uuid.UUID, granted: Any) -> list[str]:
    async with world.client(granted) as http:
        response = await http.get(f"/generations/{job_id}/enhancements")
    assert response.status_code == 200, response.text
    return [tier["resolution"] for tier in response.json()["tiers"]]


async def test_take_and_whole_film_enhance_queue_on_video_lane(engine: AsyncEngine) -> None:
    submitter = await make_principal(engine, "generation:submit", "generation:read")
    source = _take("720p", task_id=uuid.uuid4(), metadata={"k": 1})
    first = _take("480p")
    exported = _film(first)
    world = await build_world(engine, [source, first, exported], enhance=ENHANCE)
    seeded = {source.id, first.id, exported.id}

    async with world.client(submitter) as http:
        r_take = await http.post(URL, json={"sourceJobId": str(source.id), "resolution": "1080p"})
        r_film = await http.post(URL, json={"sourceJobId": str(exported.id), "resolution": "720p"})

    assert r_take.status_code == 202, r_take.text
    assert r_film.status_code == 202, r_film.text
    by_source = {job.source_job_id: job for job in await world.new_jobs(seeded)}
    job, film_job = by_source[source.id], by_source[exported.id]

    assert (job.kind, job.operation, job.status) == ("video", "enhance", STATUS_PENDING)
    assert (job.source_job_id, job.root_job_id, job.shot_index) == (source.id, None, 3)
    assert (job.conversation_id, job.task_id, job.metadata) == (None, None, None)
    assert (job.owner_user_id, job.provider) == (submitter.user_id, FAKE_VIDEO_PROVIDER)
    assert job.request == VideoEnhanceRequest(
        model="video-enhance",
        resolution="1080p",
        fps=30,
        video_url=str(source.output.url),
        user_name="tester",
    )
    assert [row["queue_name"] for row in world.tasks("generation.submit")] == [
        submit_queue(FAKE_VIDEO_PROVIDER),
        submit_queue(FAKE_VIDEO_PROVIDER),
    ]
    assert world.cleared.calls == []
    gen = r_take.json()["generation"]
    assert (gen["id"], gen["kind"], gen["operation"], gen["sourceJobId"], gen["sourceUrl"]) == (
        str(job.id),
        "video",
        "enhance",
        str(source.id),
        source.output.url,
    )
    assert gen["request"] == {
        "model": "video-enhance",
        "resolution": "1080p",
        "fps": 30,
        "video_url": source.output.url,
        "user_name": "tester",
    }

    assert (film_job.kind, film_job.operation, film_job.source_job_id) == (
        "video",
        "enhance",
        exported.id,
    )
    assert (film_job.conversation_id, film_job.shot_index) == (None, None)
    assert isinstance(film_job.request, VideoEnhanceRequest)
    assert film_job.request.video_url == exported.output.url


async def test_enhance_rejects_unconfigured_missing_ineligible_bad_tiers_and_missing_perm(
    engine: AsyncEngine,
) -> None:
    submitter = await make_principal(engine, "generation:submit", "generation:read")
    reader = await make_principal(engine, "generation:read")
    base = _take("480p")
    hd = _take("1080p")
    mid = _take("720p")
    ineligible = [
        make_edit(base, status=STATUS_COMPLETED, output=GenerationOutput(url="https://x/e.mp4")),
        _take(status=STATUS_SUBMITTED, output=GenerationOutput()),
        _take(status=STATUS_FAILED, output=GenerationOutput()),
        make_job(
            image_request(), status=STATUS_COMPLETED, output=GenerationOutput(url="https://x/i.png")
        ),
        make_subtitle(base, status=STATUS_COMPLETED),
        _film(base, status=STATUS_SUBMITTED, output=GenerationOutput()),
        make_enhancement(base, status=STATUS_COMPLETED),
        make_job(
            trial_request(resolution="480p"),
            status=STATUS_COMPLETED,
            finished_at=NOW,
            output=GenerationOutput(url="https://x/trial.mp4"),
        ),
    ]
    all_seeded = [base, hd, mid, *ineligible]
    world = await build_world(engine, all_seeded, enhance=ENHANCE)
    seeded = {job.id for job in all_seeded}

    disabled = await build_world(engine, enhance=None)
    async with disabled.client(submitter) as http:
        r_off = await http.post(URL, json={"sourceJobId": str(base.id), "resolution": "1080p"})
        assert r_off.status_code == 422 and r_off.json()["detail"]

    async with world.client(submitter) as http:
        assert (
            await http.post(URL, json={"sourceJobId": str(uuid.uuid4()), "resolution": "1080p"})
        ).status_code == 404
        for bad in ineligible:
            r = await http.post(URL, json={"sourceJobId": str(bad.id), "resolution": "1080p"})
            assert r.status_code == 422, r.text
        for src, asked in ((hd, "1080p"), (hd, "720p"), (mid, "720p"), (base, "4k")):
            r = await http.post(URL, json={"sourceJobId": str(src.id), "resolution": asked})
            assert r.status_code == 422, r.text

    async with world.client(reader) as http:
        assert (
            await http.post(URL, json={"sourceJobId": str(base.id), "resolution": "1080p"})
        ).status_code == 403

    assert await world.new_jobs(seeded) == []
    assert world.tasks("generation.submit") == []


async def test_enhance_deduplicates_unfailed_tiers_and_allows_retry_after_failure(
    engine: AsyncEngine,
) -> None:
    submitter = await make_principal(engine, "generation:submit", "generation:read")
    sources = [_take("480p") for _ in range(3)]
    existing = [
        make_enhancement(sources[0], "1080p", status=STATUS_PENDING),
        make_enhancement(sources[1], "1080p", status=STATUS_SUBMITTED),
        make_enhancement(sources[2], "1080p", status=STATUS_COMPLETED),
        make_enhancement(sources[0], "720p", status=STATUS_PENDING),
    ]
    retry_src = _take("480p")
    other_src = _take("480p")
    failed = make_enhancement(retry_src, "1080p", status=STATUS_FAILED, error_code="X")
    elsewhere = make_enhancement(other_src, "1080p", status=STATUS_PENDING)
    all_seeded = [*sources, *existing, retry_src, other_src, failed, elsewhere]
    world = await build_world(engine, all_seeded, enhance=ENHANCE)
    seeded = {job.id for job in all_seeded}

    async with world.client(submitter) as http:
        for src, reuse in zip(sources, existing[:3], strict=True):
            r = await http.post(URL, json={"sourceJobId": str(src.id), "resolution": "1080p"})
            assert r.status_code == 202, r.text
            assert r.json()["generation"]["id"] == str(reuse.id)
        assert world.tasks("generation.submit") == []

        retried = await http.post(
            URL, json={"sourceJobId": str(retry_src.id), "resolution": "1080p"}
        )

    assert retried.status_code == 202, retried.text
    job = await world.only_new(seeded)
    assert retried.json()["generation"]["id"] == str(job.id)
    assert (await world.repo.get(failed.id, owner=None)).status == STATUS_FAILED
    assert len(world.tasks("generation.submit")) == 1


async def test_enhance_settles_author_via_act_as_and_rejects_impersonation(
    engine: AsyncEngine,
) -> None:
    submitter = await make_principal(engine, "generation:submit", "generation:read")
    source = _take("480p")
    world = await build_world(engine, [source], enhance=ENHANCE)
    sara = await world.users.ensure_by_name("Sara.Hong", email=placeholder_email("Sara.Hong"))
    key = await make_api_key(engine, "generation:submit", ACT_AS_PERMISSION)
    body: dict[str, object] = {"sourceJobId": str(source.id), "resolution": "1080p"}

    async with world.client(key) as http:
        nameless = await http.post(URL, json=body)
        acting = await http.post(URL, json={**body, "userName": "Sara.Hong"})
    async with world.client(submitter) as http:
        someone_else = await http.post(URL, json={**body, "resolution": "720p", "userName": "bob"})

    assert nameless.status_code == 422
    assert acting.status_code == 202, acting.text
    job = await world.only_new({source.id})
    assert (job.owner_user_id, job.api_key_id) == (sara, key.api_key_id)
    assert isinstance(job.request, VideoEnhanceRequest) and job.request.user_name == "Sara.Hong"
    assert someone_else.status_code == 422


async def test_enhancement_tiers_follow_take_composite_and_whole_film_resolutions(
    engine: AsyncEngine,
) -> None:
    reader = await make_principal(engine, "generation:read")
    t480, t720, t1080, tnone, t2k = (
        _take("480p"),
        _take("720p"),
        _take("1080p"),
        _take(None),
        _take("2k"),
    )
    comp720 = _composite_of(t720)
    comp1080 = _composite_of(t1080)
    film720 = _film(t720, t1080)
    film480 = _film(t480, t1080)
    film1080 = _film(t1080, t480)
    film_comp = _film(comp1080, t480)
    empty_film = _film()
    world = await build_world(
        engine,
        [
            t480,
            t720,
            t1080,
            tnone,
            t2k,
            comp720,
            comp1080,
            film720,
            film480,
            film1080,
            film_comp,
            empty_film,
        ],
        enhance=ENHANCE,
    )

    expected = [
        (t480, ["1080p", "720p"]),
        (t720, ["1080p"]),
        (t1080, []),
        (tnone, ["1080p", "720p"]),
        (t2k, ["1080p", "720p"]),
        (comp720, ["1080p"]),
        (film720, ["1080p"]),
        (film480, ["1080p", "720p"]),
        (film1080, []),
        (film_comp, []),
        (empty_film, ["1080p", "720p"]),
    ]
    for source, tiers in expected:
        assert await _tiers_of(world, source.id, reader) == tiers


async def test_enhancement_tier_listing_reports_most_recent_mine_and_guards(
    engine: AsyncEngine,
) -> None:
    reader = await make_principal(engine, "generation:read")
    submit_only = await make_principal(engine, "generation:submit")
    source = _take("480p")
    others = _take("480p")
    older = make_enhancement(source, "1080p", status=STATUS_COMPLETED, created_at=NOW)
    newer = make_enhancement(
        source,
        "1080p",
        status=STATUS_FAILED,
        owner_user_id=reader.user_id,
        created_at=NOW + timedelta(minutes=1),
        error_code="X",
        error_message="不行",
    )
    unrelated = make_subtitle(source, status=STATUS_COMPLETED)
    theirs = make_enhancement(others, "1080p")
    edit = make_edit(
        source, status=STATUS_COMPLETED, output=GenerationOutput(url="https://x/e.mp4")
    )
    world = await build_world(
        engine, [source, others, older, newer, unrelated, theirs, edit], enhance=ENHANCE
    )

    async with world.client(reader) as http:
        mine = await http.get(f"/generations/{source.id}/enhancements")
        not_mine = await http.get(f"/generations/{others.id}/enhancements")
        non_enhanceable = await http.get(f"/generations/{edit.id}/enhancements")
        missing = await http.get(f"/generations/{uuid.uuid4()}/enhancements")

    assert mine.status_code == 200, mine.text
    body = mine.json()
    assert body["fps"] == 30
    assert [(t["resolution"], t["job"] and t["job"]["id"], t["mine"]) for t in body["tiers"]] == [
        ("1080p", str(newer.id), True),
        ("720p", None, False),
    ]
    assert body["tiers"][0]["job"]["sourceUrl"] == source.output.url
    assert [(t["resolution"], t["mine"]) for t in not_mine.json()["tiers"]] == [
        ("1080p", False),
        ("720p", False),
    ]
    assert non_enhanceable.status_code == 200
    assert non_enhanceable.json() == {"tiers": [], "fps": 30}
    assert missing.status_code == 404

    disabled = await build_world(engine, enhance=None)
    await seed_job(engine, _take("480p"))
    async with disabled.client(reader) as http:
        off = await http.get(f"/generations/{source.id}/enhancements")
        assert off.status_code == 200 and off.json() == {"tiers": [], "fps": None}

    no_fps = await build_world(engine, enhance=replace(ENHANCE, fps=None))
    async with no_fps.client(reader) as http:
        plain = (await http.get(f"/generations/{source.id}/enhancements")).json()
    assert plain["fps"] is None
    assert [t["resolution"] for t in plain["tiers"]] == ["1080p", "720p"]

    async with world.client(submit_only) as http:
        assert (await http.get(f"/generations/{source.id}/enhancements")).status_code == 403
