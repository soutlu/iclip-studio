from __future__ import annotations

import uuid

import httpx
from procrastinate.testing import InMemoryConnector
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.identity.models import Principal
from iclip.domains.identity.rbac import ROLE_PERMISSIONS
from iclip.domains.references.infra_sql import SqlReferenceStore
from iclip.domains.references.models import BREAKDOWN_TIMEOUT_SECONDS
from iclip.domains.references.queue import QUEUE, ReferenceQueue
from iclip.domains.references.repository import VideoBreakdowns
from iclip.domains.references.service import ReferenceService
from tests.helpers.model_groups import MKT, GroupBook
from tests.helpers.references import (
    DOCUMENT,
    FakeModelCalls,
    FakeSplitter,
    NoMediaSources,
    NoTestVideos,
    model_pipeline,
    model_unavailable,
    plant_reference,
    plant_user,
    reference_row,
    stream_answer,
)
from tests.helpers.tagging import (
    RecordingTaggingQueue,
    entry_of,
    plant_entry,
    tag_id,
    tagging_service,
)

OLD_DOCUMENT = "# 出场元素\n旧的那份"


def make_queue(
    engine: AsyncEngine,
    breakdowns: VideoBreakdowns,
    tagging: RecordingTaggingQueue,
    *,
    connector: InMemoryConnector | None = None,
    groups: GroupBook | None = None,
) -> ReferenceQueue:
    return ReferenceQueue(
        SqlReferenceStore(engine),
        breakdowns=breakdowns,
        tagging=tagging_service(engine, tagging),
        model_group_of=groups or GroupBook(),
        connector=connector or InMemoryConnector(),
    )


def fake_breakdowns(
    models: FakeModelCalls, *, splitter: FakeSplitter | None = None
) -> VideoBreakdowns:
    return model_pipeline(models, splitter=splitter)[0]


async def pending_row(
    engine: AsyncEngine, *, owner: uuid.UUID, video_url: str
) -> tuple[uuid.UUID, uuid.UUID, set[uuid.UUID]]:
    reference_id = await plant_reference(
        engine, owner=owner, video_url=video_url, status="pending", document=OLD_DOCUMENT
    )
    tags = {await tag_id(engine, "平台&渠道", "AMZ"), await tag_id(engine, "品类", "拖鞋")}
    entry_id = await plant_entry(engine, reference_id, status="completed", tags=list(tags))
    return reference_id, entry_id, tags


async def test_breakdown_success_requester_group_rerun_and_missing_entry(
    engine: AsyncEngine,
) -> None:
    owner = await plant_user(engine, "maya")
    rex = await plant_user(engine, "rex")

    # Writes document, queues tagging without touching tags
    models = FakeModelCalls()
    tagging = RecordingTaggingQueue()
    ref_id, entry_id, tags = await pending_row(
        engine, owner=owner, video_url="https://cdn.example.test/ok.mp4"
    )
    await make_queue(engine, fake_breakdowns(models), tagging).run_breakdown(str(ref_id))
    row = await reference_row(engine, ref_id)
    assert (row["breakdown_status"], row["document"], row["error_code"], row["version"]) == (
        "completed",
        DOCUMENT,
        None,
        2,
    )
    assert models.breakdown_calls == 1 and models.tag_requests == []
    entry = await entry_of(engine, ref_id)
    assert (entry["tag_status"], entry["tags"], tagging.enqueued) == ("pending", tags, [entry_id])

    # Requester model_group routing (requester's group vs default when requester is None)
    groups = GroupBook({owner: "owners_group", rex: MKT})
    for idx, (requester, expected) in enumerate(((rex, MKT), (None, None))):
        group_models = FakeModelCalls()
        rid = await plant_reference(
            engine,
            owner=owner,
            video_url=f"https://cdn.example.test/grp-{idx}.mp4",
            requested_by=requester,
            status="pending",
            document=None,
        )
        await make_queue(
            engine, fake_breakdowns(group_models), RecordingTaggingQueue(), groups=groups
        ).run_breakdown(str(rid))
        assert [call["model_group"] for call in group_models.calls] == [expected]

    # Rerun doesn't queue tagging until breakdown finishes
    rerun_ref = await plant_reference(
        engine, owner=owner, video_url="https://cdn.example.test/rerun.mp4"
    )
    rerun_entry = await plant_entry(engine, rerun_ref, status="failed", error="model_failed")
    rerun_tagging = RecordingTaggingQueue()
    queue = make_queue(engine, fake_breakdowns(FakeModelCalls()), rerun_tagging)
    references = ReferenceService(
        SqlReferenceStore(engine),
        sources=NoMediaSources(),
        queue=queue,
        tagging=tagging_service(engine, rerun_tagging),
        uploads_available=False,
        test_videos=NoTestVideos(),
    )
    maya = Principal(
        kind="user", user_id=owner, permissions=ROLE_PERMISSIONS["editor"], audit_label="maya"
    )
    await references.rerun(maya, rerun_ref)
    assert rerun_tagging.enqueued == []
    await queue.run_breakdown(str(rerun_ref))
    assert rerun_tagging.enqueued == [rerun_entry]
    assert (await entry_of(engine, rerun_ref))["tag_status"] == "pending"

    # Row without an entry creates one for the owner
    no_entry_ref = await plant_reference(
        engine,
        owner=owner,
        video_url="https://cdn.example.test/no-entry.mp4",
        status="pending",
        document=None,
    )
    no_entry_tagging = RecordingTaggingQueue()
    await make_queue(engine, fake_breakdowns(FakeModelCalls()), no_entry_tagging).run_breakdown(
        str(no_entry_ref)
    )
    created_entry = await entry_of(engine, no_entry_ref)
    assert (created_entry["tag_status"], created_entry["created_by"]) == ("pending", owner)
    assert no_entry_tagging.enqueued == [created_entry["id"]]


async def test_failed_breakdowns_record_error_codes_and_preserve_old_document_and_tags(
    engine: AsyncEngine,
) -> None:
    owner = await plant_user(engine, "maya")
    half = {"type": "response.output_text.delta", "delta": "半截"}
    blank = {"type": "response.output_text.delta", "delta": "  "}
    done = {"type": "response.completed", "response": {"status": "completed"}}
    cut = {"type": "response.incomplete", "response": {"incomplete_details": {"reason": "x"}}}
    answers: tuple[tuple[httpx.Response | Exception, str], ...] = (
        (httpx.Response(503, text="busy"), "model_call_failed"),
        (httpx.Response(429, text="slow down"), "model_call_failed"),
        (httpx.ConnectError("refused"), "model_call_failed"),
        (httpx.Response(200, text="<html>"), "model_call_failed"),
        (stream_answer(half, cut), "model_call_failed"),
        (stream_answer(blank, done), "model_call_failed"),
        (httpx.Response(400, text="bad video"), "model_failed"),
        (httpx.ReadTimeout("too slow"), "model_failed"),
        (model_unavailable(), "model_unavailable"),
    )
    cases: tuple[tuple[FakeModelCalls, FakeSplitter | None, str], ...] = (
        (FakeModelCalls(), FakeSplitter(broken=True), "video_unreadable"),
        *((FakeModelCalls(breakdown=answer), None, code) for answer, code in answers),
    )
    for idx, (models, splitter, expected_code) in enumerate(cases):
        ref_id, _, tags = await pending_row(
            engine, owner=owner, video_url=f"https://cdn.example.test/fail-{idx}.mp4"
        )
        tagging = RecordingTaggingQueue()
        await make_queue(engine, fake_breakdowns(models, splitter=splitter), tagging).run_breakdown(
            str(ref_id)
        )
        row = await reference_row(engine, ref_id)
        assert (row["breakdown_status"], row["error_code"], row["document"], row["version"]) == (
            "failed",
            expected_code,
            OLD_DOCUMENT,
            1,
        )
        assert tagging.enqueued == []
        entry = await entry_of(engine, ref_id)
        assert (entry["tag_status"], entry["tags"]) == ("completed", tags)


async def test_non_pending_skip_stalled_timeout_and_late_result_guard(engine: AsyncEngine) -> None:
    owner = await plant_user(engine, "maya")
    done_ref = await plant_reference(
        engine, owner=owner, video_url="https://cdn.example.test/done.mp4", status="completed"
    )
    models = FakeModelCalls()
    await make_queue(engine, fake_breakdowns(models), RecordingTaggingQueue()).run_breakdown(
        str(done_ref)
    )
    assert models.requests == [] and (await reference_row(engine, done_ref))["version"] == 1

    limit_minutes = BREAKDOWN_TIMEOUT_SECONDS / 60
    stalled = await plant_reference(
        engine,
        owner=owner,
        video_url="https://cdn.example.test/stalled.mp4",
        status="running",
        document=OLD_DOCUMENT,
        started_minutes_ago=limit_minutes + 1,
    )
    fresh = await plant_reference(
        engine,
        owner=owner,
        video_url="https://cdn.example.test/fresh.mp4",
        status="running",
        started_minutes_ago=limit_minutes - 1,
    )
    queue = make_queue(engine, fake_breakdowns(FakeModelCalls()), RecordingTaggingQueue())
    assert await queue.time_out_stalled() == 1
    timed_out = await reference_row(engine, stalled)
    assert (timed_out["breakdown_status"], timed_out["error_code"], timed_out["document"]) == (
        "failed",
        "timeout",
        OLD_DOCUMENT,
    )
    assert (await reference_row(engine, fresh))["breakdown_status"] == "running"

    # Late result from a timed-out claim cannot overwrite a rerun
    race_ref, _, _ = await pending_row(
        engine, owner=owner, video_url="https://cdn.example.test/race.mp4"
    )
    store = SqlReferenceStore(engine)
    first = await store.claim(race_ref)
    assert first is not None
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE iclip.reference_videos SET breakdown_status = 'failed',"
                " error_code = 'timeout' WHERE reference_id = :id"
            ),
            {"id": race_ref},
        )
    assert await store.requeue(race_ref, from_failed_only=False, requested_by=owner)
    assert await store.claim(race_ref) is not None
    assert not await store.finish(first, document="迟到的")
    row = await reference_row(engine, race_ref)
    assert (row["breakdown_status"], row["document"]) == ("running", OLD_DOCUMENT)


async def test_a_task_that_raises_is_not_run_again(engine: AsyncEngine) -> None:
    owner = await plant_user(engine, "maya")
    reference_id, _, _ = await pending_row(
        engine, owner=owner, video_url="https://cdn.example.test/crash.mp4"
    )
    connector = InMemoryConnector()
    calls: list[str] = []

    class Crashing:
        async def breakdown(self, video_url: str, *, model_group: str | None) -> str:
            calls.append(video_url)
            raise RuntimeError("进程里出了没料到的错")

    queue = make_queue(engine, Crashing(), RecordingTaggingQueue(), connector=connector)
    await queue.app.open_async()
    try:
        await queue.enqueue_breakdown(reference_id)
        await queue.app.run_worker_async(queues=[QUEUE], wait=False, install_signal_handlers=False)
    finally:
        await queue.app.close_async()

    assert len(calls) == 1
    breakdown_jobs = [
        job for job in connector.jobs.values() if job["task_name"] == "references.run_breakdown"
    ]
    assert [job["status"] for job in breakdown_jobs] == ["failed"]
    assert (await reference_row(engine, reference_id))["breakdown_status"] == "running"
