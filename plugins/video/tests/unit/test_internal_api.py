from __future__ import annotations

import json
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

import httpx
import pytest
from pydantic import TypeAdapter

from iclip_video.internal_api import (
    HttpFrameBoards,
    HttpGridCuts,
    HttpImageGenerations,
    HttpReferenceBreakdowns,
    InternalApi,
    InternalApiError,
    InternalApiUnavailable,
    plugin_services,
)
from iclip_video.plugin_services import PluginServices, ShotVideoServices
from iclip_video.shot_video.ports import (
    EXTRACTION_VERSION,
    AnchorSheets,
    BoardsNotStored,
    BoardsResult,
    BoardsUnreadable,
    ExtractionLedger,
    FrameBoardsFailed,
    GridCutFailed,
    ImageJob,
    ImageJobUnavailable,
    ImageRequest,
    InvalidImageRequest,
    LedgerBoard,
    ShotCells,
    ShotsOutOfRange,
)
from iclip_video.shot_video.shots import ShotSpan
from iclip_video.video_breakdown.ports import FailedBreakdown

USER, JOB = (
    uuid.UUID("11111111-1111-1111-1111-111111111111"),
    uuid.UUID("22222222-2222-2222-2222-222222222222"),
)
LEDGER = ExtractionLedger(
    extraction_version=EXTRACTION_VERSION,
    extraction_key="k",
    boards=[LedgerBoard(board=1, url="https://cdn.test/b1.jpg")],
)
ROWS = ((ShotSpan(shot_id=1, start_ms=0, end_ms=1500),),)
GRID = "https://cdn.test/grid.png"
REQ = ImageRequest(
    prompt="雨中",
    model="nano_banana_pro",
    aspect_ratio="9:16",
    resolution="4k",
    channel="dev",
    user_name="logan",
    reference_image_urls=("https://cdn.test/a.jpg",),
    conversation_id="33333333-3333-3333-3333-333333333333",
)
JOB_BODY: dict[str, Any] = {
    "job_id": str(JOB),
    "status": "completed",
    "channel": "dev",
    "output_url": GRID,
    "error_code": None,
    "error_message": None,
}


@dataclass
class Backend:
    status: int = 200
    body: Any = None
    raises: httpx.HTTPError | None = None
    seen: list[httpx.Request] = field(default_factory=list)

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.seen.append(req)
        if self.raises is not None:
            raise self.raises
        return httpx.Response(self.status, json=self.body)

    @property
    def sent(self) -> Any:
        return json.loads(self.seen[0].content)

    def api(self) -> InternalApi:
        return InternalApi(
            httpx.AsyncClient(transport=httpx.MockTransport(self), base_url="http://server.test")
        )


async def test_all_clients_serialize_requests_and_ignore_unknown_fields() -> None:
    sub_b = Backend(body=JOB_BODY)
    assert await HttpImageGenerations(sub_b.api()).submit(USER, REQ) == ImageJob(
        job_id=JOB, status="completed", channel="dev", output_url=GRID
    )
    assert (sub_b.seen[0].method, sub_b.seen[0].url.path) == (
        "POST",
        "/internal/runtime/plugins/generations",
    )
    assert sub_b.sent == {
        "user_id": str(USER),
        "request": TypeAdapter(ImageRequest).dump_python(REQ, mode="json"),
    }

    get_b = Backend(body=JOB_BODY | {"status": "pending", "output_url": None})
    assert await HttpImageGenerations(get_b.api()).get(USER, JOB) == ImageJob(
        job_id=JOB, status="pending", channel="dev"
    )
    assert (
        get_b.seen[0].url.path,
        get_b.seen[0].url.params["user_id"],
        get_b.seen[0].extensions["timeout"]["read"],
    ) == (
        f"/internal/runtime/plugins/generations/{JOB}",
        str(USER),
        30.0,
    )

    lj = LEDGER.model_dump(mode="json", by_alias=True)
    boards_b = Backend(body={"ledger": lj | {"addedLater": 1}, "reused": True, "added_later": 1})
    assert await HttpFrameBoards(boards_b.api()).boards(
        video_url="https://cdn.test/ref.mp4", rows=ROWS, previous=LEDGER
    ) == BoardsResult(ledger=LEDGER, reused=True)
    assert boards_b.sent == {
        "video_url": "https://cdn.test/ref.mp4",
        "rows": [[{"shot_id": 1, "start_ms": 0, "end_ms": 1500}]],
        "previous": lj,
    }

    cuts_b = Backend(
        body={"urls": ["https://cdn.test/1.jpg", "https://cdn.test/2.jpg"], "added_later": 1}
    )
    assert await HttpGridCuts(cuts_b.api()).cut(
        USER, JOB, grid_url=GRID, cells=AnchorSheets(indexes=(1, 2)), aspect="9:16"
    ) == ("https://cdn.test/1.jpg", "https://cdn.test/2.jpg")
    assert cuts_b.sent == {
        "user_id": str(USER),
        "job_id": str(JOB),
        "grid_url": GRID,
        "cells": {"kind": "anchor_sheets", "indexes": [1, 2]},
        "aspect": "9:16",
    }

    done_b = Backend(body={"document": "## 拆解", "failed": None})
    assert (
        await HttpReferenceBreakdowns(done_b.api()).ensure(USER, "https://cdn.test/ok.mp4")
        == "## 拆解"
    )
    assert done_b.sent == {"user_id": str(USER), "video_url": "https://cdn.test/ok.mp4"}
    assert await HttpReferenceBreakdowns(
        Backend(body={"document": None, "failed": {"reason": "video_unreadable"}}).api()
    ).ensure(USER, "https://cdn.test/bad.mp4") == FailedBreakdown(reason="video_unreadable")

    svc_b = Backend(
        body={"shot_video": {"image_models": ["gpt-image-2.5"]}, "video_breakdown": False}
    )
    assert await plugin_services(svc_b.api()) == PluginServices(
        shot_video=ShotVideoServices(image_models=("gpt-image-2.5",)), video_breakdown=False
    )


async def test_port_422_subtypes_http_errors_unavailability_and_malformed_shapes() -> None:
    with pytest.raises(InvalidImageRequest, match="不支持分辨率 8k"):
        await HttpImageGenerations(
            Backend(422, {"detail": "nano_banana_pro 不支持分辨率 8k"}).api()
        ).submit(USER, REQ)
    for code, kind in (
        ("shots_out_of_range", ShotsOutOfRange),
        ("boards_unreadable", BoardsUnreadable),
        ("boards_not_stored", BoardsNotStored),
    ):
        with pytest.raises(FrameBoardsFailed) as err:
            await HttpFrameBoards(Backend(422, {"detail": "原因", "code": code}).api()).boards(
                video_url="https://cdn.test/ref.mp4", rows=ROWS, previous=None
            )
        assert (type(err.value), str(err.value)) == (kind, "原因")
    with pytest.raises(GridCutFailed, match="切不开"):
        await HttpGridCuts(
            Backend(422, {"detail": "切不开", "code": "grid_cut_failed", "added_later": 1}).api()
        ).cut(USER, JOB, grid_url=GRID, cells=ShotCells(cell_ids=("S1-1",)), aspect=None)

    no_code = Backend(422, {"detail": "Field required"})
    with pytest.raises(InternalApiError, match="422"):
        await HttpFrameBoards(no_code.api()).boards(
            video_url="https://cdn.test/ref.mp4", rows=ROWS, previous=None
        )
    with pytest.raises(InternalApiError, match="422"):
        await HttpGridCuts(no_code.api()).cut(
            USER, JOB, grid_url=GRID, cells=ShotCells(cell_ids=("S1-1",)), aspect=None
        )

    for status, detail in (
        (401, "令牌不对"),
        (403, "已停用"),
        (404, "Not Found"),
        (500, "Internal"),
    ):
        with pytest.raises(InternalApiError) as err:
            await HttpImageGenerations(Backend(status, {"detail": detail}).api()).submit(USER, REQ)
        assert (
            not isinstance(err.value, InternalApiUnavailable)
            and f"答 {status}" in str(err.value)
            and detail in str(err.value)
        )

    for make_b in (
        lambda: Backend(raises=httpx.ConnectError("refused")),
        lambda: Backend(raises=httpx.ReadTimeout("timed out")),
        lambda: Backend(502, {"detail": "Bad Gateway"}),
        lambda: Backend(503, {"detail": "Unavailable"}),
        lambda: Backend(504, {"detail": "Timeout"}),
    ):
        with pytest.raises(InternalApiUnavailable):
            await HttpImageGenerations(make_b().api()).submit(USER, REQ)
        with pytest.raises(ImageJobUnavailable):
            await HttpImageGenerations(make_b().api()).get(USER, JOB)

    cause = httpx.ConnectError("refused")
    with pytest.raises(InternalApiError, match="连不上（ConnectError）") as conn_err:
        await HttpImageGenerations(Backend(raises=cause).api()).submit(USER, REQ)
    assert conn_err.value.__cause__ is cause

    calls: tuple[Callable[[InternalApi], Awaitable[object]], ...] = (
        lambda api: HttpImageGenerations(api).submit(USER, REQ),
        lambda api: HttpImageGenerations(api).get(USER, JOB),
        lambda api: HttpFrameBoards(api).boards(
            video_url="https://cdn.test/ref.mp4", rows=ROWS, previous=None
        ),
        lambda api: HttpGridCuts(api).cut(
            USER, JOB, grid_url=GRID, cells=ShotCells(cell_ids=("S1-1",)), aspect=None
        ),
        lambda api: HttpReferenceBreakdowns(api).ensure(USER, "https://cdn.test/ok.mp4"),
        plugin_services,
    )
    for call in calls:
        with pytest.raises(InternalApiError, match="形状不对"):
            await call(Backend(body={"unexpected": True}).api())
