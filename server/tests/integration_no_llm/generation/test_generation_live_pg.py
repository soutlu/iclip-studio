from __future__ import annotations

import re
import uuid
from collections.abc import Mapping
from typing import Any

import pytest
from iclip_video.iclip_studio.ports import InvalidNodeImageRequest, NodeImageRequest
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.app.film_images import FILM_NODE_KEY, FilmImagesAdapter
from iclip.app.generation_live import AnnouncingGenerationRepository
from iclip.app.shot_media import CutRecordsAdapter
from iclip.domains.agents.transcript_api import LiveConnections
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_SUBMITTED,
    STATUS_SUBMITTING,
    GenerationOutput,
)
from iclip.domains.generation.schemas import KIND_IMAGE
from iclip.domains.generation.service import SettledRecords
from iclip.domains.identity.models import Principal
from tests.helpers.fork_lineage import make_user
from tests.helpers.generation import film_image_service, image_request, make_cut, make_job
from tests.helpers.identity import FakePrincipals

Announced = tuple[
    uuid.UUID, uuid.UUID | None, uuid.UUID, str, str, str, int | None, Mapping[str, Any] | None
]

TAG = {"frame": 1}
FRAME = {"path": "video_shot.json", "shot": 1, "frame": 3}


class _RecordingConnections(LiveConnections):
    def __init__(self) -> None:
        super().__init__()
        self.announced: list[Announced] = []

    def announce_generation_changed(
        self,
        owner: uuid.UUID,
        conversation_id: uuid.UUID | None,
        *,
        job_id: uuid.UUID,
        kind: str,
        operation: str,
        status: str,
        shot_index: int | None,
        metadata: Mapping[str, Any] | None,
    ) -> None:
        self.announced.append(
            (owner, conversation_id, job_id, kind, operation, status, shot_index, metadata)
        )


def _principal(user_id: uuid.UUID, *permissions: str) -> Principal:
    return Principal(
        kind="user",
        user_id=user_id,
        permissions=frozenset(permissions),
        audit_label="tester",
        username="tester",
    )


async def test_every_status_transition_of_a_video_job_is_announced_to_its_owner(
    engine: AsyncEngine,
) -> None:
    live = _RecordingConnections()
    repo = AnnouncingGenerationRepository(SqlGenerationRepository(engine), live)
    owner, conversation_id = await make_user(engine), uuid.uuid4()
    job = make_job(owner_user_id=owner, conversation_id=conversation_id, shot_index=2, metadata=TAG)

    await repo.create(job)
    await repo.mark_submitting(job.id)
    await repo.mark_submitted(job.id, provider_task_id="t-1", provider_status="queued")
    await repo.record_progress(job.id, provider_status="running")
    await repo.mark_completed(
        job.id,
        output=GenerationOutput(
            url="https://cdn.test/take.mp4", watermark_url="https://cdn.test/take-wm.mp4"
        ),
        provider_status="succeeded",
    )

    assert [one[5:] for one in live.announced] == [
        ("pending", 2, TAG),
        ("submitting", 2, TAG),
        ("submitted", 2, TAG),
        ("completed", 2, TAG),
    ], "record_progress 只更新 provider 原始状态，不算一跳"
    assert {(one[0], one[1], one[2], one[3], one[4]) for one in live.announced} == {
        (owner, conversation_id, job.id, "video", "generate")
    }


async def test_an_image_job_carries_its_metadata_and_a_failure_is_announced_once(
    engine: AsyncEngine,
) -> None:
    live = _RecordingConnections()
    repo = AnnouncingGenerationRepository(SqlGenerationRepository(engine), live)
    owner = await make_user(engine)
    job = make_job(
        image_request(metadata=FRAME),
        owner_user_id=owner,
        status=STATUS_SUBMITTED,
        metadata=FRAME,
    )
    await repo.create(job)

    missed = await repo.mark_failed(
        job.id, error_code="LATE", error_message="晚了", only_if_status=STATUS_SUBMITTING
    )
    failed = await repo.mark_failed(
        job.id,
        error_code="PROVIDER_FAILED",
        error_message="上游拒绝",
        only_if_status=STATUS_SUBMITTED,
    )

    assert missed is None
    assert failed is not None and failed.status == "failed"
    assert [one[5:] for one in live.announced] == [
        ("submitted", None, FRAME),
        ("failed", None, FRAME),
    ], "状态守卫没命中的那次不发帧；图片的坐标原样带出，不算镜号"


async def test_settled_rows_are_announced_once_when_they_land(engine: AsyncEngine) -> None:
    live = _RecordingConnections()
    sql = SqlGenerationRepository(engine)
    repo = AnnouncingGenerationRepository(sql, live)
    owner = await make_user(engine)
    grid = await sql.create(
        make_job(image_request(), owner_user_id=owner, conversation_id=uuid.uuid4())
    )
    cell, other_cell = make_cut(grid), make_cut(grid)

    await repo.create_settled([cell, other_cell])
    await repo.create_settled([other_cell])

    assert [(one[1], one[2], one[4], one[5]) for one in live.announced] == [
        (grid.conversation_id, cell.id, "cut", "completed"),
        (grid.conversation_id, other_cell.id, "cut", "completed"),
    ]


async def test_cut_cells_are_recorded_against_their_grid_and_non_grid_sources_are_rejected(
    engine: AsyncEngine,
) -> None:
    owner = await make_user(engine)
    sql = SqlGenerationRepository(engine)
    grid = await sql.create(
        make_job(
            image_request(),
            status=STATUS_COMPLETED,
            owner_user_id=owner,
            conversation_id=uuid.uuid4(),
            task_id=uuid.uuid4(),
            output=GenerationOutput(url="https://cdn.test/grid.png"),
        )
    )
    principals = FakePrincipals(_principal(owner, "agent:run"))
    adapter = CutRecordsAdapter(SettledRecords(sql), principals)
    urls = ["https://cdn.test/cells/S1-1.jpg", "https://cdn.test/cells/S2-1.jpg"]

    await adapter.record_cuts(owner, grid.id, urls)

    assert principals.asked == [owner], "端口只收属主 id，每次调用都按它重建一次主体"
    listed = await sql.list_for_owner(owner=owner, limit=20)
    cells = [job for job in listed if job.operation == "cut"]
    assert {job.output.url for job in cells} == set(urls)
    assert {
        (
            job.kind,
            job.source_job_id,
            job.conversation_id,
            job.task_id,
            job.owner_user_id,
            job.status,
            job.request,
        )
        for job in cells
    } == {("image", grid.id, grid.conversation_id, grid.task_id, owner, STATUS_COMPLETED, None)}

    pending_grid = await sql.create(make_job(image_request(), owner_user_id=owner))
    finished_video = await sql.create(
        make_job(
            status=STATUS_COMPLETED,
            owner_user_id=owner,
            output=GenerationOutput(url="https://cdn.test/take.mp4"),
        )
    )
    for bad in (pending_grid, finished_video):
        with pytest.raises(RuntimeError, match="宫格"):
            await adapter.record_cuts(owner, bad.id, ["https://cdn.test/cells/S1-1.jpg"])


async def test_film_images_adapter_files_under_node_and_refuses_unsupported_options(
    engine: AsyncEngine,
) -> None:
    owner = await make_user(engine)
    principal = _principal(owner, "generation:submit")
    conversation = uuid.uuid4()
    sql = SqlGenerationRepository(engine)
    adapter = FilmImagesAdapter(film_image_service(engine))

    def req(**overrides: Any) -> NodeImageRequest:
        fields: dict[str, Any] = {
            "node": "镜01机位图",
            "prompt": "低机位，脚部特写。",
            "model": "gpt-image-2.5",
            "aspect_ratio": "9:16",
            "resolution": "2k",
            "reference_image_urls": ("https://cdn.test/person.png",),
            "user_name": "designer-zhang",
            "conversation_id": str(conversation),
        }
        fields.update(overrides)
        return NodeImageRequest(**fields)

    with pytest.raises(InvalidNodeImageRequest, match=re.escape("gpt-image-2.5 不支持分辨率 1k")):
        await adapter.submit(principal, req(resolution="1k"))
    with pytest.raises(InvalidNodeImageRequest, match="aspect_ratio"):
        await adapter.submit(principal, req(aspect_ratio="17:9"))
    assert await sql.list_for_owner(owner=owner, limit=10) == ()

    job = await adapter.submit(principal, req())
    row = await sql.get(job.job_id, owner=owner)
    assert (job.job_id, job.status) == (row.id, "pending")
    assert (row.kind, row.provider) == (KIND_IMAGE, "gpt-image-2.5")
    assert row.metadata == {FILM_NODE_KEY: "镜01机位图"}
    assert row.conversation_id == conversation
    assert (await adapter.get(principal, job.job_id)).status == "pending"
