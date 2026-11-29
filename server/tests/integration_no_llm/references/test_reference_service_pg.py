from __future__ import annotations

import asyncio
import uuid
from collections.abc import Mapping
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.common.errors import Conflict, NotFound, ValidationFailed
from iclip.domains.identity.models import Principal
from iclip.domains.identity.rbac import ROLE_PERMISSIONS
from iclip.domains.references.infra_sql import SqlReferenceStore
from iclip.domains.references.models import ReferenceKind, ReferenceVideo
from iclip.domains.references.schemas import (
    ReferenceTagsIn,
    ReferenceVideoCreateIn,
    ReferenceVideoUpdateIn,
)
from iclip.domains.references.service import ReferenceService
from tests.helpers.references import (
    DOCUMENT,
    VIDEO,
    NoTestVideos,
    plant_reference,
    plant_user,
    reference_row,
)
from tests.helpers.tagging import (
    RecordingTaggingQueue,
    entry_of,
    plant_entry,
    tag_id,
    tagging_service,
)


def principal(user_id: uuid.UUID, role: str = "editor") -> Principal:
    return Principal(
        kind="user",
        user_id=user_id,
        permissions=ROLE_PERMISSIONS[role],
        audit_label=str(user_id),
    )


class RecordingQueue:
    def __init__(self, store: SqlReferenceStore, *, finish_with: str | None = None) -> None:
        self._store = store
        self._finish_with = finish_with
        self.enqueued: list[uuid.UUID] = []

    async def enqueue_breakdown(self, reference_id: uuid.UUID) -> None:
        self.enqueued.append(reference_id)
        if self._finish_with is not None:
            claim = await self._store.claim(reference_id)
            assert claim is not None
            await self._store.finish(claim, document=self._finish_with)


class BrokenQueue:
    async def enqueue_breakdown(self, reference_id: uuid.UUID) -> None:
        raise ConnectionError("队列连不上")


class OwnedUploads:
    def __init__(self, owned: Mapping[tuple[uuid.UUID, uuid.UUID], str]) -> None:
        self._owned = dict(owned)

    async def upload_url(
        self, principal: Principal, upload_id: uuid.UUID, *, kind: ReferenceKind
    ) -> str | None:
        return self._owned.get((principal.user_id, upload_id)) if kind == "video" else None

    async def generation_url(
        self, principal: Principal, job_id: uuid.UUID, *, kind: ReferenceKind
    ) -> str | None:
        return None


def upload(upload_id: uuid.UUID) -> ReferenceVideoCreateIn:
    return ReferenceVideoCreateIn(upload_id=upload_id)


def service(
    engine: AsyncEngine,
    queue: RecordingQueue | BrokenQueue,
    *,
    owned: Mapping[tuple[uuid.UUID, uuid.UUID], str] | None = None,
    tagging: RecordingTaggingQueue | None = None,
) -> ReferenceService:
    return ReferenceService(
        SqlReferenceStore(engine),
        sources=OwnedUploads(owned or {}),
        queue=queue,
        tagging=tagging_service(engine, tagging or RecordingTaggingQueue()),
        uploads_available=True,
        test_videos=NoTestVideos(),
        poll_seconds=0.01,
        wait_seconds=5,
    )


async def test_queue_failure_optimistic_lock_soft_delete_restore_and_missing_entry(
    engine: AsyncEngine,
) -> None:
    maya, sara = await plant_user(engine, "maya"), await plant_user(engine, "sara")

    # Broken queue leaves row failed rather than stuck pending
    broken_upload = uuid.uuid4()
    broken_svc = service(
        engine, BrokenQueue(), owned={(maya, broken_upload): "https://cdn.example.test/broken.mp4"}
    )
    with pytest.raises(ConnectionError):
        await broken_svc.create(principal(maya), upload(broken_upload))
    (failed_item,) = (await broken_svc.list(principal(maya))).items
    assert (failed_item.breakdown_status, failed_item.error_code) == ("failed", "model_call_failed")
    await broken_svc.remove(principal(maya), failed_item.id)

    # Optimistic lock & replacing tags creates missing entry
    ref_id = await plant_reference(engine, owner=maya)
    queue = RecordingQueue(SqlReferenceStore(engine))
    maya_up, sara_up = uuid.uuid4(), uuid.uuid4()
    references = service(engine, queue, owned={(maya, maya_up): VIDEO, (sara, sara_up): VIDEO})
    before = await reference_row(engine, ref_id)
    edited = await references.update(
        principal(maya), ref_id, ReferenceVideoUpdateIn(version=1, document="改过的拆解")
    )
    assert (edited.version, edited.document) == (2, "改过的拆解")
    assert edited.updated_at > before["updated_at"]
    with pytest.raises(Conflict):
        await references.update(
            principal(maya), ref_id, ReferenceVideoUpdateIn(version=1, document="又改")
        )
    assert (await reference_row(engine, ref_id))["document"] == "改过的拆解"

    amz = await tag_id(engine, "平台&渠道", "AMZ")
    await references.replace_tags(principal(maya), ref_id, ReferenceTagsIn(tag_ids=[amz]))
    entry = await entry_of(engine, ref_id)
    assert (entry["tags"], entry["created_by"]) == ({amz}, maya)

    # Soft delete hides from list/get, ensure still reuses doc without restoring
    await references.remove(principal(maya), ref_id)
    assert (await references.list(principal(maya))).items == []
    with pytest.raises(NotFound):
        await references.get(principal(maya), ref_id)
    assert (await references.ensure(principal(maya), VIDEO)).document == "改过的拆解"
    assert queue.enqueued == [] and (await references.list(principal(maya))).items == []

    # Same owner re-uploading restores; another owner re-uploading takes ownership
    back, created = await references.create(principal(maya), upload(maya_up))
    assert (back.id, created, back.document) == (ref_id, False, "改过的拆解")
    assert [item.id for item in (await references.list(principal(maya))).items] == [ref_id]

    await references.remove(principal(maya), ref_id)
    taken, taken_created = await references.create(principal(sara), upload(sara_up))
    assert (taken.id, taken_created, taken.user_name, taken.can_edit) == (
        ref_id,
        False,
        "sara",
        True,
    )
    assert (await reference_row(engine, ref_id))["upload_id"] == sara_up
    assert (await references.get(principal(maya), ref_id)).can_edit is False
    assert queue.enqueued == []


async def test_ensure_reuses_running_dedupes_new_and_requeues_failed(engine: AsyncEngine) -> None:
    maya, sara = await plant_user(engine, "maya"), await plant_user(engine, "sara")

    # Existing breakdown is reused even while rerun is running
    await plant_reference(
        engine, owner=maya, video_url="https://cdn.example.test/running.mp4", status="running"
    )
    q_reuse = RecordingQueue(SqlReferenceStore(engine))
    assert (
        await service(engine, q_reuse).ensure(
            principal(sara), "https://cdn.example.test/running.mp4"
        )
    ).document == DOCUMENT
    assert q_reuse.enqueued == []

    # Two concurrent ensures of a new video enqueue once and create an entry
    new_url = "https://cdn.example.test/new.mp4"
    q_new = RecordingQueue(SqlReferenceStore(engine), finish_with="新拆的")
    svc_new = service(engine, q_new)
    r1, r2 = await asyncio.gather(
        svc_new.ensure(principal(maya), new_url),
        svc_new.ensure(principal(sara), new_url),
    )
    assert (r1.document, r2.document) == ("新拆的", "新拆的")
    assert len(q_new.enqueued) == 1
    new_item = next(
        i for i in (await svc_new.list(principal(maya))).items if i.video_url == new_url
    )
    assert new_item.user_name in {"maya", "sara"}
    new_entry = await entry_of(engine, new_item.id)
    assert new_entry["tag_status"] is None and new_entry["created_by"] in {maya, sara}

    # Failed video with no doc is requeued and awaited
    failed_url = "https://cdn.example.test/failed.mp4"
    failed_id = await plant_reference(
        engine,
        owner=maya,
        video_url=failed_url,
        status="failed",
        document=None,
        error_code="model_call_failed",
    )
    q_fail = RecordingQueue(SqlReferenceStore(engine), finish_with="重拆的")
    assert (await service(engine, q_fail).ensure(principal(maya), failed_url)).document == "重拆的"
    assert q_fail.enqueued == [failed_id]


class LockstepStore(SqlReferenceStore):
    def __init__(self, engine: AsyncEngine) -> None:
        super().__init__(engine)
        self._both_read = asyncio.Barrier(2)

    async def ensure_row(
        self,
        video_url: str,
        *,
        owner: uuid.UUID,
        requested_by: uuid.UUID,
        api_key_id: uuid.UUID | None,
        upload_id: uuid.UUID | None = None,
        source_job_id: uuid.UUID | None = None,
        restore: bool,
    ) -> tuple[ReferenceVideo, bool]:
        found = await super().ensure_row(
            video_url,
            owner=owner,
            requested_by=requested_by,
            api_key_id=api_key_id,
            upload_id=upload_id,
            source_job_id=source_job_id,
            restore=restore,
        )
        await self._both_read.wait()
        return found


async def test_two_ensures_of_a_failed_video_put_it_back_in_line_once(engine: AsyncEngine) -> None:
    maya, sara = await plant_user(engine, "maya"), await plant_user(engine, "sara")
    reference_id = await plant_reference(
        engine, owner=maya, status="failed", document=None, error_code="model_call_failed"
    )
    queue = RecordingQueue(SqlReferenceStore(engine), finish_with="重拆的")
    references = ReferenceService(
        LockstepStore(engine),
        sources=OwnedUploads({}),
        queue=queue,
        tagging=tagging_service(engine, RecordingTaggingQueue()),
        uploads_available=True,
        test_videos=NoTestVideos(),
        poll_seconds=0.01,
        wait_seconds=5,
    )

    first, second = await asyncio.gather(
        references.ensure(principal(maya), VIDEO),
        references.ensure(principal(sara), VIDEO),
    )

    assert (first.document, second.document) == ("重拆的", "重拆的")
    assert queue.enqueued == [reference_id]


async def test_tag_filters_search_owners_and_cursor_pagination(engine: AsyncEngine) -> None:
    maya, sara = await plant_user(engine, "maya"), await plant_user(engine, "sara")
    sandal_tag = await tag_id(engine, "品类", "凉拖鞋")
    runner_tag = await tag_id(engine, "品类", "跑鞋")
    sock_tag = await tag_id(engine, "品类", "袜子")
    review = await tag_id(engine, "内容结构", "开箱测评型")
    compare = await tag_id(engine, "内容结构", "开箱测评型", "对比测评")
    drama = await tag_id(engine, "内容结构", "剧情叙事型")

    sandal = await plant_reference(
        engine,
        owner=maya,
        video_url="https://cdn.example.test/1.mp4",
        document="# 出场元素\n凉拖鞋 100%纯棉",
        created_minutes_ago=4,
    )
    await plant_entry(engine, sandal, tags=[sandal_tag, review])
    runner = await plant_reference(
        engine,
        owner=maya,
        video_url="https://cdn.example.test/2.mp4",
        document="# 出场元素\n跑鞋",
        created_minutes_ago=3,
    )
    await plant_entry(engine, runner, tags=[runner_tag, sock_tag, compare])
    gone = await plant_reference(
        engine, owner=sara, video_url="https://cdn.example.test/4.mp4", created_minutes_ago=2
    )
    await plant_entry(engine, gone, tags=[runner_tag, drama])
    untagged = await plant_reference(
        engine,
        owner=sara,
        video_url="https://cdn.example.test/3.mp4",
        document="# 出场元素\n100纯棉",
        created_minutes_ago=1,
    )

    references = service(engine, RecordingQueue(SqlReferenceStore(engine)))
    await references.remove(principal(sara), gone)
    reader = principal(maya, "viewer")

    async def ids(**filters: Any) -> list[uuid.UUID]:
        page = await references.list(reader, **filters)
        assert page.total == len(page.items)
        return [item.id for item in page.items]

    assert await ids() == [untagged, runner, sandal]
    assert await ids(tags=[sock_tag]) == [runner]
    assert await ids(tags=[sandal_tag, runner_tag]) == [runner, sandal]
    assert await ids(tags=[runner_tag, review]) == [runner]
    assert await ids(tags=[compare]) == [runner]
    assert await ids(tags=[sandal_tag, drama]) == []
    assert await ids(tags=[drama]) == []
    assert await ids(q="跑鞋") == [runner]
    assert await ids(q="100%") == [sandal]
    assert await ids(user_name="nobody") == []
    with pytest.raises(ValidationFailed):
        await ids(tags=[uuid.uuid4()])

    (listed,) = [item for item in (await references.list(reader)).items if item.id == runner]
    assert set(listed.tag_ids) == {runner_tag, sock_tag, compare}
    assert [(one.user_name, one.count) for one in (await references.filters()).owners] == [
        ("maya", 2),
        ("sara", 1),
    ]

    p1 = await references.list(reader, limit=2)
    p2 = await references.list(reader, limit=2, cursor=p1.next_cursor)
    assert ([item.id for item in p1.items], p1.total) == ([untagged, runner], 3)
    assert ([item.id for item in p2.items], p2.total, p2.next_cursor) == ([sandal], None, None)
