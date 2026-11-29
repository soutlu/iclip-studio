from __future__ import annotations

import subprocess
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import cast

import httpx
import pytest
from fastapi import FastAPI
from iclip_video.shot_video.ports import (
    EXTRACTION_VERSION,
    AnchorSheets,
    BoardsNotStored,
    BoardsResult,
    BoardsUnreadable,
    ExtractionLedger,
    FrameBoards,
    FrameBoardsFailed,
    GridCuts,
    ImageGenerations,
    ImageJob,
    ImageRequest,
    InvalidImageRequest,
    LedgerBoard,
    ShotCells,
    ShotsOutOfRange,
)
from iclip_video.shot_video.shots import ShotSpan
from iclip_video.shot_video.wire import FrameBoardsFailure
from iclip_video.video_breakdown.ports import FailedBreakdown, ReferenceBreakdowns
from iclip_video.video_breakdown.wire import ReferenceBreakdownResult
from pydantic import TypeAdapter
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.app.errors import install_error_handlers
from iclip.app.image_generations import GenerationsAdapter
from iclip.app.reference_breakdown import ReferenceBreakdownsAdapter
from iclip.app.runtime_internal import (
    RuntimePluginServices,
    ShotServices,
    TurnNaming,
    create_runtime_internal_router,
)
from iclip.app.shot_media import GridCutsAdapter
from iclip.common.errors import AuthenticationFailed
from iclip.domains.conversations.service import ConversationService
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.identity.public import Principal
from iclip.domains.references.models import Outcome
from iclip.domains.references.service import ReferenceService
from iclip.platform.media.process import ffmpeg_available
from tests.helpers.fetch_url import as_is
from tests.helpers.fork_lineage import make_user
from tests.helpers.generation import film_image_service
from tests.helpers.identity import FakePrincipals
from tests.helpers.shot_video import FakeCutRecords, FakeObjects

TOKEN = "runtime-internal-test-token-0123456789"
AUTHORIZED = {"Authorization": f"Bearer {TOKEN}"}
OWNER = Principal(
    kind="user",
    user_id=uuid.UUID("11111111-1111-1111-1111-111111111111"),
    permissions=frozenset({"agent:run"}),
    audit_label="logan",
)
LEDGER = ExtractionLedger(
    extraction_version=EXTRACTION_VERSION,
    extraction_key="k",
    boards=[LedgerBoard(board=1, url="https://cdn.test/board-1.jpg")],
)
GRID_URL = "https://cdn.test/grid.png"
SHOT_ROUTES = ("generations", "frame-boards", "grid-cuts")
BREAKDOWN_ROUTES = ("reference-breakdowns",)
UNUSED = object()


def internal_app(plugins: RuntimePluginServices) -> FastAPI:
    app = FastAPI()
    install_error_handlers(app)
    conversations = cast("ConversationService", object())
    app.include_router(
        create_runtime_internal_router(
            token=TOKEN,
            user_principal=FakePrincipals(OWNER),
            conversations=conversations,
            naming=TurnNaming(conversations),
            plugins=plugins,
        )
    )
    return app


def services(
    *,
    generations: ImageGenerations | None = None,
    boards: FrameBoards | None = None,
    cuts: GridCuts | None = None,
    breakdowns: ReferenceBreakdowns | None = None,
    image_models: frozenset[str] = frozenset(),
) -> RuntimePluginServices:
    shot = (
        ShotServices(
            generations=(
                generations if generations is not None else cast("ImageGenerations", UNUSED)
            ),
            boards=boards if boards is not None else cast("FrameBoards", UNUSED),
            cuts=cuts if cuts is not None else cast("GridCuts", UNUSED),
            image_models=image_models,
        )
        if any(port is not None for port in (generations, boards, cuts))
        else None
    )
    return RuntimePluginServices(shot_video=shot, breakdowns=breakdowns)


def client_for(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test", headers=AUTHORIZED
    )


def image_request(**overrides: str) -> ImageRequest:
    base = ImageRequest(
        prompt="雨中中景",
        model="nano_banana_pro",
        aspect_ratio="9:16",
        resolution="4k",
        channel="dev",
        user_name="logan",
        conversation_id=str(uuid.uuid4()),
    )
    return replace(base, **overrides)


def submission(request: ImageRequest, user_id: uuid.UUID = OWNER.user_id) -> dict[str, object]:
    return {
        "user_id": str(user_id),
        "request": TypeAdapter(ImageRequest).dump_python(request, mode="json"),
    }


async def test_image_generation_adapter_submits_validates_and_checks_owner(
    engine: AsyncEngine,
) -> None:
    async def deactivated(_user_id: uuid.UUID) -> Principal:
        raise AuthenticationFailed("账号已停用")

    repo = SqlGenerationRepository(engine)
    async with client_for(
        internal_app(
            services(generations=GenerationsAdapter(film_image_service(engine), FakePrincipals()))
        )
    ) as client:
        missing = await client.post(
            "/internal/runtime/plugins/generations", json=submission(image_request())
        )
    async with client_for(
        internal_app(
            services(generations=GenerationsAdapter(film_image_service(engine), deactivated))
        )
    ) as client:
        stopped = await client.post(
            "/internal/runtime/plugins/generations", json=submission(image_request())
        )
    assert (missing.status_code, missing.json()) == (404, {"detail": "用户不存在"})
    assert (stopped.status_code, stopped.json()) == (403, {"detail": "账号已停用"})
    assert await repo.list_for_owner(owner=None, limit=10) == ()

    owner_id = await make_user(engine)
    owner = replace(OWNER, user_id=owner_id)
    adapter = GenerationsAdapter(film_image_service(engine), FakePrincipals(owner))
    bad = image_request(aspect_ratio="17:9")
    with pytest.raises(InvalidImageRequest) as raised:
        await adapter.submit(owner_id, bad)

    request = image_request()
    async with client_for(internal_app(services(generations=adapter))) as client:
        refused = await client.post(
            "/internal/runtime/plugins/generations", json=submission(bad, user_id=owner_id)
        )
        assert refused.status_code == 422
        assert refused.json() == {"detail": str(raised.value)}

        submitted = await client.post(
            "/internal/runtime/plugins/generations", json=submission(request, user_id=owner_id)
        )
        assert submitted.status_code == 200, submitted.text
        job = TypeAdapter(ImageJob).validate_python(submitted.json())
        read = await client.get(
            f"/internal/runtime/plugins/generations/{job.job_id}",
            params={"user_id": str(owner_id)},
        )

    row = await repo.get(job.job_id, owner=owner_id)
    assert (job.job_id, job.status, job.channel) == (row.id, "pending", "dev")
    assert row.owner_user_id == owner_id
    assert row.conversation_id == uuid.UUID(request.conversation_id)
    assert TypeAdapter(ImageJob).validate_python(read.json()) == job


@dataclass
class ScriptedBoards:
    error: FrameBoardsFailed | None = None
    calls: list[tuple[str, tuple[tuple[ShotSpan, ...], ...], ExtractionLedger | None]] = field(
        default_factory=list[tuple[str, tuple[tuple[ShotSpan, ...], ...], ExtractionLedger | None]]
    )

    async def boards(
        self,
        *,
        video_url: str,
        rows: Sequence[Sequence[ShotSpan]],
        previous: ExtractionLedger | None,
    ) -> BoardsResult:
        self.calls.append((video_url, tuple(tuple(row) for row in rows), previous))
        if self.error is not None:
            raise self.error
        return BoardsResult(ledger=previous or LEDGER, reused=previous is not None)


ROWS = (
    (ShotSpan(shot_id=1, start_ms=0, end_ms=1500), ShotSpan(shot_id=2, start_ms=1500, end_ms=3000)),
)


def boards_body(previous: ExtractionLedger | None) -> dict[str, object]:
    return {
        "video_url": "https://cdn.test/ref.mp4",
        "rows": [
            [{"shot_id": s.shot_id, "start_ms": s.start_ms, "end_ms": s.end_ms} for s in row]
            for row in ROWS
        ],
        "previous": None if previous is None else previous.model_dump(mode="json", by_alias=True),
    }


async def test_frame_boards_passthrough_and_failure_codes() -> None:
    boards = ScriptedBoards()
    async with client_for(internal_app(services(boards=boards))) as client:
        answered = await client.post(
            "/internal/runtime/plugins/frame-boards", json=boards_body(LEDGER)
        )
    assert answered.status_code == 200, answered.text
    assert TypeAdapter(BoardsResult).validate_python(answered.json()) == BoardsResult(
        ledger=LEDGER, reused=True
    )
    assert boards.calls == [("https://cdn.test/ref.mp4", ROWS, LEDGER)]

    failures: tuple[tuple[FrameBoardsFailed, str], ...] = (
        (ShotsOutOfRange("镜头时间戳越界（视频时长 3000ms）：镜头 2。"), "shots_out_of_range"),
        (
            BoardsUnreadable("取不到素材（HTTPStatusError）: https://cdn.test/ref.mp4"),
            "boards_unreadable",
        ),
        (BoardsNotStored("图片没存进对象存储：超时。重新调用一次。"), "boards_not_stored"),
    )
    for error, code in failures:
        async with client_for(internal_app(services(boards=ScriptedBoards(error=error)))) as client:
            refused = await client.post(
                "/internal/runtime/plugins/frame-boards", json=boards_body(None)
            )
        assert refused.status_code == 422
        assert refused.json() == {"detail": str(error), "code": code}
        restored = FrameBoardsFailure.model_validate(refused.json()).error()
        assert (type(restored), str(restored)) == (type(error), str(error))


def make_grid_png(path: Path) -> bytes:
    boxes = [
        (0, 0, 180, 150, "red"),
        (186, 0, 218, 150, "green"),
        (0, 156, 180, 248, "blue"),
        (186, 156, 218, 248, "orange"),
    ]
    filters = ",".join(
        f"drawbox=x={x}:y={y}:w={w}:h={h}:color={color}@1:t=fill" for x, y, w, h, color in boxes
    )
    command = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=white:s=404x404"]
    result = subprocess.run(
        [*command, "-vf", filters, "-frames:v", "1", str(path)], capture_output=True
    )
    assert result.returncode == 0, result.stderr.decode(errors="replace")
    return path.read_bytes()


def grid_client(grid: bytes) -> httpx.AsyncClient:
    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == GRID_URL:
            return httpx.Response(200, content=grid)
        return httpx.Response(404)

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def cut_body(
    job_id: uuid.UUID, cells: ShotCells | AnchorSheets, aspect: str | None
) -> dict[str, object]:
    return {
        "user_id": str(OWNER.user_id),
        "job_id": str(job_id),
        "grid_url": GRID_URL,
        "cells": cells.model_dump(mode="json"),
        "aspect": aspect,
    }


@pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe")
async def test_grid_cuts_store_cells_and_report_failures(tmp_path: Path) -> None:
    grid_bytes = make_grid_png(tmp_path / "grid.png")
    cases: tuple[tuple[ShotCells | AnchorSheets, list[str]], ...] = (
        (
            ShotCells(cell_ids=("S1-1", "S2-1")),
            [
                "iclip/agent/shot-frames/{job}/out/S1-1.jpg",
                "iclip/agent/shot-frames/{job}/out/S2-1.jpg",
            ],
        ),
        (
            AnchorSheets(indexes=(1, 2, 3)),
            [
                "iclip/agent/anchor-sheets/{job}/1.jpg",
                "iclip/agent/anchor-sheets/{job}/2.jpg",
                "iclip/agent/anchor-sheets/{job}/3.jpg",
            ],
        ),
    )
    async with grid_client(grid_bytes) as fetcher:
        for cells, keys in cases:
            objects = FakeObjects()
            records = FakeCutRecords()
            job_id = uuid.uuid4()
            cuts = GridCutsAdapter(fetcher, fetch_url=as_is, objects=objects, records=records)
            async with client_for(internal_app(services(cuts=cuts))) as client:
                answered = await client.post(
                    "/internal/runtime/plugins/grid-cuts", json=cut_body(job_id, cells, None)
                )
            expected = [key.format(job=job_id) for key in keys]
            assert answered.status_code == 200, answered.text
            assert answered.json() == {"urls": [objects.public_url(key) for key in expected]}
            assert list(objects.written) == expected
            assert records.cuts == [(job_id, tuple(objects.public_url(key) for key in expected))]

        bad_records = FakeCutRecords()
        bad_cuts = GridCutsAdapter(
            fetcher, fetch_url=as_is, objects=FakeObjects(), records=bad_records
        )
        async with client_for(internal_app(services(cuts=bad_cuts))) as client:
            refused = await client.post(
                "/internal/runtime/plugins/grid-cuts",
                json=cut_body(uuid.uuid4(), ShotCells(cell_ids=("S1-1",)), "9-16"),
            )
        assert refused.status_code == 422
        assert refused.json() == {
            "detail": "画幅要写成 宽:高，比如 9:16；收到的是 '9-16'",
            "code": "grid_cut_failed",
        }
        assert bad_records.cuts == []

        err_cuts = GridCutsAdapter(
            fetcher,
            fetch_url=as_is,
            objects=FakeObjects(),
            records=FakeCutRecords(error=ConnectionError("数据库断了")),
        )
        err_app = internal_app(services(cuts=err_cuts))
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=err_app, raise_app_exceptions=False),
            base_url="http://test",
            headers=AUTHORIZED,
        ) as client:
            failed = await client.post(
                "/internal/runtime/plugins/grid-cuts",
                json=cut_body(uuid.uuid4(), ShotCells(cell_ids=("S1-1",)), None),
            )
        assert failed.status_code == 500


@dataclass
class ScriptedReferences:
    outcomes: dict[str, Outcome]
    asked: list[tuple[uuid.UUID, str]] = field(default_factory=list[tuple[uuid.UUID, str]])

    async def ensure(self, principal: Principal, video_url: str) -> Outcome:
        self.asked.append((principal.user_id, video_url))
        return self.outcomes[video_url]


async def test_a_reference_breakdown_answers_the_document_or_the_failure() -> None:
    references = ScriptedReferences(
        {
            "https://cdn.test/ok.mp4": Outcome(document="## 拆解文档"),
            "https://cdn.test/bad.mp4": Outcome(document=None, error_code="video_unreadable"),
            "https://cdn.test/off.mp4": Outcome(document=None, error_code="model_unavailable"),
        }
    )
    adapter = ReferenceBreakdownsAdapter(
        cast("ReferenceService", references), FakePrincipals(OWNER)
    )
    urls = ("https://cdn.test/ok.mp4", "https://cdn.test/bad.mp4", "https://cdn.test/off.mp4")

    async with client_for(internal_app(services(breakdowns=adapter))) as client:
        done, failed, unavailable = [
            await client.post(
                "/internal/runtime/plugins/reference-breakdowns",
                json={"user_id": str(OWNER.user_id), "video_url": url},
            )
            for url in urls
        ]

    assert (done.status_code, failed.status_code, unavailable.status_code) == (200, 200, 200)
    assert ReferenceBreakdownResult.model_validate(done.json()).outcome() == "## 拆解文档"
    assert ReferenceBreakdownResult.model_validate(failed.json()).outcome() == FailedBreakdown(
        reason="video_unreadable"
    )
    assert ReferenceBreakdownResult.model_validate(unavailable.json()).outcome() == FailedBreakdown(
        reason="model_unavailable"
    )
    assert references.asked == [(OWNER.user_id, url) for url in urls]


async def test_the_services_answer_matches_the_mounted_routes() -> None:
    cases: tuple[tuple[RuntimePluginServices, dict[str, object], tuple[str, ...]], ...] = (
        (services(), {"shot_video": None, "video_breakdown": False}, ()),
        (
            services(
                generations=cast("ImageGenerations", UNUSED),
                boards=cast("FrameBoards", UNUSED),
                cuts=cast("GridCuts", UNUSED),
                image_models=frozenset({"nano_banana_pro", "gpt-image-2.5"}),
            ),
            {
                "shot_video": {"image_models": ["gpt-image-2.5", "nano_banana_pro"]},
                "video_breakdown": False,
            },
            SHOT_ROUTES,
        ),
        (
            services(breakdowns=cast("ReferenceBreakdowns", UNUSED)),
            {"shot_video": None, "video_breakdown": True},
            BREAKDOWN_ROUTES,
        ),
    )
    for plugins, answer, mounted in cases:
        async with client_for(internal_app(plugins)) as client:
            answered = await client.get("/internal/runtime/plugins/services")
            statuses = {
                name: (await client.post(f"/internal/runtime/plugins/{name}", json={})).status_code
                for name in (*SHOT_ROUTES, *BREAKDOWN_ROUTES)
            }
        assert answered.status_code == 200
        assert answered.json() == answer
        assert statuses == {
            name: 422 if name in mounted else 404 for name in (*SHOT_ROUTES, *BREAKDOWN_ROUTES)
        }
