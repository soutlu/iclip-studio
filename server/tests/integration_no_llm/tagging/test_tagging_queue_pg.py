from __future__ import annotations

import json
import uuid
from collections.abc import Sequence

import httpx
import pytest
from agent_runtime.file_store.pg import PgFileStore
from procrastinate.testing import InMemoryConnector
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.app.library_tagging import HitCaseTreatments, LibrarySourceText
from iclip.domains.library.reports_pg import PgLibraryReports
from iclip.domains.references.infra_sql import SqlReferenceStore
from iclip.domains.tagging.infra_sql import SqlTagStore
from iclip.domains.tagging.models import TAGGING_TIMEOUT_SECONDS, EntryKey, TagNode
from iclip.domains.tagging.queue import TaggingQueue
from iclip.domains.tagging.repository import Tagger
from iclip.domains.tagging.service import TaggingService
from tests.helpers.file_store import WorkspaceOver
from tests.helpers.hit_cases import (
    TREATMENT,
    hit_case_rows,
    plant_conversation,
    plant_hit_case,
    plant_job,
    plant_material,
    plant_treatment,
)
from tests.helpers.model_groups import MKT, GroupBook
from tests.helpers.references import (
    DOCUMENT,
    FakeModelCalls,
    model_pipeline,
    model_unavailable,
    plant_reference,
    plant_user,
    tag_answer,
)
from tests.helpers.tagging import add_tag, delete_tag, entry_of, plant_entry, tag_id


def make_queue(
    engine: AsyncEngine, tagger: Tagger, *, groups: GroupBook | None = None
) -> TaggingQueue:
    return TaggingQueue(
        SqlTagStore(engine),
        source_text=LibrarySourceText(
            SqlReferenceStore(engine),
            library=PgLibraryReports(engine),
            treatments=HitCaseTreatments(WorkspaceOver(PgFileStore(engine))),
        ),
        tagger=tagger,
        model_group_of=groups or GroupBook(),
        connector=InMemoryConnector(),
    )


def ark_tagger(ark: FakeModelCalls) -> Tagger:
    return model_pipeline(ark)[1]


async def pending_entry(
    engine: AsyncEngine,
    *,
    owner: uuid.UUID,
    video_url: str,
    document: str | None = DOCUMENT,
) -> tuple[uuid.UUID, uuid.UUID, dict[str, uuid.UUID]]:
    reference_id = await plant_reference(
        engine, owner=owner, video_url=video_url, document=document
    )
    tags = {
        "amz": await tag_id(engine, "平台&渠道", "AMZ"),
        "slipper": await tag_id(engine, "品类", "拖鞋"),
        "talk": await tag_id(engine, "内容结构", "口播讲解型"),
    }
    entry_id = await plant_entry(engine, reference_id, status="pending", tags=list(tags.values()))
    return reference_id, entry_id, tags


async def test_ai_tagging_rewrites_ai_keeps_manual_schema_three_level_and_creator_group(
    engine: AsyncEngine,
) -> None:
    owner = await plant_user(engine, "maya")
    rex = await plant_user(engine, "rex")

    # Rewrites AI dimensions, keeps manual tags, and sends only AI dimensions in schema
    ark = FakeModelCalls(
        tag=tag_answer(
            {
                "d1": ["跑鞋"],
                "d2": [],
                "d3": [{"category": "开箱测评型", "subcategories": ["对比测评"]}],
            }
        )
    )
    ref_id, entry_id, tags = await pending_entry(
        engine, owner=owner, video_url="https://cdn.example.test/main.mp4"
    )
    await make_queue(engine, ark_tagger(ark)).run_tagging(str(entry_id))

    entry = await entry_of(engine, ref_id)
    assert (entry["tag_status"], entry["tag_error"]) == ("completed", None)
    assert entry["tag_started_at"] is not None
    assert entry["tags"] == {
        tags["amz"],
        await tag_id(engine, "品类", "跑鞋"),
        await tag_id(engine, "内容结构", "开箱测评型", "对比测评"),
    }
    (sent,) = ark.tag_requests
    assert sent["input"][1]["content"] == [{"type": "input_text", "text": DOCUMENT}]
    properties = sent["text"]["format"]["schema"]["properties"]
    assert list(properties) == ["d1", "d2", "d3"]
    assert "跑鞋" in properties["d1"]["items"]["enum"]
    assert properties["d2"]["items"]["enum"] == [
        "居家/日常放松",
        "户外/公园散步",
        "通勤/长时间站立",
    ]
    groups_schema = {
        one["properties"]["category"]["enum"][0]: one["properties"]["subcategories"]
        for one in properties["d3"]["items"]["anyOf"]
    }
    assert "对比测评" in {one["enum"][0] for one in groups_schema["开箱测评型"]["items"]["anyOf"]}
    assert "AMZ" not in json.dumps(properties, ensure_ascii=False)

    # Creator's model_group routing (rex -> MKT, None -> default)
    groups = GroupBook({owner: "owners_group", rex: MKT})
    for idx, (creator, expected) in enumerate(((rex, MKT), (None, None))):
        rid = await plant_reference(
            engine, owner=owner, video_url=f"https://cdn.example.test/grp-{idx}.mp4"
        )
        eid = await plant_entry(engine, rid, status="pending", created_by=creator)
        g_ark = FakeModelCalls()
        await make_queue(engine, ark_tagger(g_ark), groups=groups).run_tagging(str(eid))
        assert [call["model_group"] for call in g_ark.calls] == [expected]

    # Three-level choice writes leaf without ancestors while keeping manual tags
    r3, e3, t3 = await pending_entry(
        engine, owner=owner, video_url="https://cdn.example.test/deep.mp4"
    )
    scene = await tag_id(engine, "场景")
    city = await add_tag(engine, scene, "城市")
    try:
        commute = await add_tag(engine, city, "通勤")
        walk = await add_tag(engine, commute, "步行")
        deep_ark = FakeModelCalls(
            tag=tag_answer(
                {
                    "d1": [],
                    "d2": [
                        {
                            "category": "城市",
                            "subcategories": [{"category": "通勤", "subcategories": ["步行"]}],
                        }
                    ],
                    "d3": [],
                }
            )
        )
        await make_queue(engine, ark_tagger(deep_ark)).run_tagging(str(e3))
        deep_entry = await entry_of(engine, r3)
        assert (deep_entry["tag_status"], deep_entry["tag_error"], deep_entry["tags"]) == (
            "completed",
            None,
            {t3["amz"], walk},
        )
    finally:
        await delete_tag(engine, city)


class BrokenTaggingQueue:
    async def enqueue_tagging(self, entry_id: uuid.UUID) -> None:
        raise ConnectionError("队列连不上")


async def test_tagging_failures_missing_text_and_broken_queue_preserve_manual_tags(
    engine: AsyncEngine,
) -> None:
    owner = await plant_user(engine, "maya")
    cases: tuple[tuple[httpx.Response, str], ...] = (
        (httpx.Response(500, text="boom"), "model_call_failed"),
        (httpx.Response(400, text="rejected"), "model_failed"),
        (tag_answer({"d1": ["人字拖"], "d2": [], "d3": []}), "model_failed"),
        (model_unavailable(), "model_unavailable"),
    )
    for idx, (answer, code) in enumerate(cases):
        ref_id, entry_id, tags = await pending_entry(
            engine, owner=owner, video_url=f"https://cdn.example.test/fail-{idx}.mp4"
        )
        await make_queue(engine, ark_tagger(FakeModelCalls(tag=answer))).run_tagging(str(entry_id))
        entry = await entry_of(engine, ref_id)
        assert (entry["tag_status"], entry["tag_error"], entry["tags"]) == (
            "failed",
            code,
            {tags["amz"]},
        )

    # No source text fails without calling the model
    no_text_ark = FakeModelCalls()
    r_none, e_none, t_none = await pending_entry(
        engine, owner=owner, video_url="https://cdn.example.test/none.mp4", document=None
    )
    await make_queue(engine, ark_tagger(no_text_ark)).run_tagging(str(e_none))
    none_entry = await entry_of(engine, r_none)
    assert (none_entry["tag_status"], none_entry["tag_error"], none_entry["tags"]) == (
        "failed",
        "no_source_text",
        {t_none["amz"]},
    )
    assert no_text_ark.requests == []

    # Broken queue marks entry failed rather than leaving it pending
    r_q, _, t_q = await pending_entry(
        engine, owner=owner, video_url="https://cdn.example.test/broken-q.mp4"
    )
    tagging = TaggingService(SqlTagStore(engine), queue=BrokenTaggingQueue())
    with pytest.raises(ConnectionError):
        await tagging.enqueue(EntryKey(kind="reference", subject_id=r_q), created_by=None)
    q_entry = await entry_of(engine, r_q)
    assert (q_entry["tag_status"], q_entry["tag_error"], q_entry["tags"]) == (
        "failed",
        "model_call_failed",
        {t_q["amz"]},
    )


async def test_hit_case_tagging_uses_treatment_and_handles_missing_treatment(
    engine: AsyncEngine,
) -> None:
    owner = await plant_user(engine, "nora")
    _, job_id = await plant_material(engine, owner)
    amz = await tag_id(engine, "平台&渠道", "AMZ")
    entry_id = await plant_hit_case(engine, job_id, tags=[amz], status="pending")
    ark = FakeModelCalls()
    await make_queue(engine, ark_tagger(ark)).run_tagging(str(entry_id))
    (sent,) = ark.tag_requests
    assert sent["input"][1]["content"] == [{"type": "input_text", "text": TREATMENT}]
    assert await hit_case_rows(engine, job_id) == (1, 3)

    # Blank, missing, detached, or unknown hit-cases have no source text
    blank_conv = await plant_conversation(engine, owner)
    await plant_treatment(engine, owner, blank_conv, " \n")
    blank = await plant_job(engine, owner, blank_conv)
    missing = await plant_job(engine, owner, await plant_conversation(engine, owner))
    detached = await plant_job(engine, owner, None)
    source = LibrarySourceText(
        SqlReferenceStore(engine),
        library=PgLibraryReports(engine),
        treatments=HitCaseTreatments(WorkspaceOver(PgFileStore(engine))),
    )
    for jid in (blank, missing, detached, uuid.uuid4()):
        assert await source.text(EntryKey(kind="hit_case", subject_id=jid)) is None

    no_call_ark = FakeModelCalls()
    missing_entry = await plant_hit_case(engine, missing, status="pending")
    await make_queue(engine, ark_tagger(no_call_ark)).run_tagging(str(missing_entry))
    async with engine.connect() as conn:
        row = (
            await conn.execute(
                text("SELECT tag_status, tag_error FROM iclip.library_entries WHERE id = :id"),
                {"id": missing_entry},
            )
        ).one()
    assert tuple(row) == ("failed", "no_source_text") and no_call_ark.requests == []


class DeletingTagger:
    def __init__(self, engine: AsyncEngine, doomed: uuid.UUID, kept: uuid.UUID) -> None:
        self._engine = engine
        self._doomed = doomed
        self._kept = kept

    async def tag(
        self, text: str, dimensions: Sequence[TagNode], *, model_group: str | None
    ) -> tuple[uuid.UUID, ...]:
        await delete_tag(self._engine, self._doomed)
        return (self._doomed, self._kept)


async def test_non_pending_skip_deleted_tag_timeout_and_late_result_guard(
    engine: AsyncEngine,
) -> None:
    owner = await plant_user(engine, "maya")
    amz = await tag_id(engine, "平台&渠道", "AMZ")
    slipper = await tag_id(engine, "品类", "拖鞋")
    runner = await tag_id(engine, "品类", "跑鞋")

    # Non-pending entry is skipped
    done_ref = await plant_reference(
        engine, owner=owner, video_url="https://cdn.example.test/done.mp4"
    )
    done_entry = await plant_entry(engine, done_ref, status="completed")
    skip_ark = FakeModelCalls()
    await make_queue(engine, ark_tagger(skip_ark)).run_tagging(str(done_entry))
    assert (
        skip_ark.requests == [] and (await entry_of(engine, done_ref))["tag_status"] == "completed"
    )

    # Tag deleted mid-tagging is skipped
    del_ref, del_entry, del_tags = await pending_entry(
        engine, owner=owner, video_url="https://cdn.example.test/del.mp4"
    )
    doomed = await add_tag(engine, await tag_id(engine, "场景"), "海边")
    await make_queue(engine, DeletingTagger(engine, doomed, runner)).run_tagging(str(del_entry))
    after_del = await entry_of(engine, del_ref)
    assert (after_del["tag_status"], after_del["tags"]) == ("completed", {del_tags["amz"], runner})

    # Stalled entries time out and clear only AI tags
    limit_minutes = TAGGING_TIMEOUT_SECONDS / 60
    stalled = await plant_reference(
        engine, owner=owner, video_url="https://cdn.example.test/stalled.mp4"
    )
    fresh = await plant_reference(
        engine, owner=owner, video_url="https://cdn.example.test/fresh.mp4"
    )
    await plant_entry(
        engine,
        stalled,
        status="running",
        tags=[amz, slipper],
        started_minutes_ago=limit_minutes + 1,
    )
    await plant_entry(
        engine, fresh, status="running", tags=[slipper], started_minutes_ago=limit_minutes - 1
    )
    assert await make_queue(engine, ark_tagger(FakeModelCalls())).time_out_stalled() == 1
    timed_out = await entry_of(engine, stalled)
    assert (timed_out["tag_status"], timed_out["tag_error"], timed_out["tags"]) == (
        "failed",
        "timeout",
        {amz},
    )
    still = await entry_of(engine, fresh)
    assert (still["tag_status"], still["tags"]) == ("running", {slipper})

    # Late claim result cannot overwrite a requeued entry
    race_ref, race_entry, race_tags = await pending_entry(
        engine, owner=owner, video_url="https://cdn.example.test/race.mp4"
    )
    store = SqlTagStore(engine)
    first = await store.claim(race_entry)
    assert first is not None
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE iclip.library_entries SET tag_status = 'failed', tag_error = 'timeout'"
                " WHERE id = :id"
            ),
            {"id": race_entry},
        )
    assert await store.request(EntryKey(kind="reference", subject_id=race_ref)) == race_entry
    assert await store.claim(race_entry) is not None
    assert not await store.finish(first, [runner])
    assert not await store.fail(first, error_code="model_failed")
    race_after = await entry_of(engine, race_ref)
    assert (race_after["tag_status"], race_after["tags"]) == ("running", set(race_tags.values()))
