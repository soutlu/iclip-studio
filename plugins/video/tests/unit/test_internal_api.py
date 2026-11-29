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


async def _submit(api: InternalApi) -> object:
    return await HttpImageGenerations(api).submit(USER, REQ)


async def _get(api: InternalApi) -> object:
    return await HttpImageGenerations(api).get(USER, JOB)


async def _boards(api: InternalApi) -> object:
    return await HttpFrameBoards(api).boards(
        video_url="https://cdn.test/ref.mp4", rows=ROWS, previous=None
    )


async def _cut(api: InternalApi) -> object:
    return await HttpGridCuts(api).cut(
        USER, JOB, grid_url=GRID, cells=ShotCells(cell_ids=("S1-1",)), aspect=None
    )


async def _ensure(api: InternalApi) -> object:
    return await HttpReferenceBreakdowns(api).ensure(USER, "https://cdn.test/ok.mp4")


_UNAVAILABLE = (
    pytest.param(lambda: Backend(raises=httpx.ConnectError("refused")), id="connect"),
    pytest.param(lambda: Backend(raises=httpx.ReadTimeout("timed out")), id="timeout"),
    pytest.param(lambda: Backend(502, {"detail": "Bad Gateway"}), id="502"),
    pytest.param(lambda: Backend(503, {"detail": "Unavailable"}), id="503"),
    pytest.param(lambda: Backend(504, {"detail": "Timeout"}), id="504"),
)


async def test_an_image_is_submitted_with_the_owner_and_the_request() -> None:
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


async def test_an_image_job_is_read_back_for_its_owner() -> None:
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


async def test_frame_boards_send_the_rows_and_the_ledger_by_its_alias_and_read_the_result() -> None:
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


async def test_grid_cuts_send_the_cells_and_read_the_urls() -> None:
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


async def test_a_reference_breakdown_comes_back_as_the_document_or_the_failure() -> None:
    done_b = Backend(body={"document": "## 拆解", "failed": None})

    assert (
        await HttpReferenceBreakdowns(done_b.api()).ensure(USER, "https://cdn.test/ok.mp4")
        == "## 拆解"
    )
    assert done_b.sent == {"user_id": str(USER), "video_url": "https://cdn.test/ok.mp4"}
    assert await HttpReferenceBreakdowns(
        Backend(body={"document": None, "failed": {"reason": "video_unreadable"}}).api()
    ).ensure(USER, "https://cdn.test/bad.mp4") == FailedBreakdown(reason="video_unreadable")


async def test_plugin_services_are_read_back() -> None:
    svc_b = Backend(
        body={"shot_video": {"image_models": ["gpt-image-2.5"]}, "video_breakdown": False}
    )

    assert await plugin_services(svc_b.api()) == PluginServices(
        shot_video=ShotVideoServices(image_models=("gpt-image-2.5",)), video_breakdown=False
    )


async def test_a_refused_image_request_is_an_invalid_image_request_in_the_same_words() -> None:
    with pytest.raises(InvalidImageRequest, match="不支持分辨率 8k"):
        await HttpImageGenerations(
            Backend(422, {"detail": "nano_banana_pro 不支持分辨率 8k"}).api()
        ).submit(USER, REQ)


@pytest.mark.parametrize(
    ("code", "kind"),
    (
        pytest.param("shots_out_of_range", ShotsOutOfRange, id="shots-out-of-range"),
        pytest.param("boards_unreadable", BoardsUnreadable, id="boards-unreadable"),
        pytest.param("boards_not_stored", BoardsNotStored, id="boards-not-stored"),
    ),
)
async def test_each_boards_failure_comes_back_as_its_own_subtype_in_the_same_words(
    code: str, kind: type[FrameBoardsFailed]
) -> None:
    with pytest.raises(FrameBoardsFailed) as err:
        await _boards(Backend(422, {"detail": "原因", "code": code}).api())
    assert (type(err.value), str(err.value)) == (kind, "原因")


async def test_a_failed_cut_is_a_grid_cut_failed_with_the_same_reason() -> None:
    with pytest.raises(GridCutFailed, match="切不开"):
        await _cut(
            Backend(422, {"detail": "切不开", "code": "grid_cut_failed", "added_later": 1}).api()
        )


@pytest.mark.parametrize(
    "call",
    (pytest.param(_boards, id="frame-boards"), pytest.param(_cut, id="grid-cuts")),
)
async def test_a_422_without_a_code_is_not_taken_for_a_port_failure(
    call: Callable[[InternalApi], Awaitable[object]],
) -> None:
    with pytest.raises(InternalApiError, match="422"):
        await call(Backend(422, {"detail": "Field required"}).api())


@pytest.mark.parametrize(
    ("status", "detail"),
    (
        pytest.param(401, "令牌不对", id="401"),
        pytest.param(403, "已停用", id="403"),
        pytest.param(404, "Not Found", id="404"),
        pytest.param(500, "Internal", id="500"),
    ),
)
async def test_any_other_status_is_an_internal_api_error_naming_it(
    status: int, detail: str
) -> None:
    with pytest.raises(InternalApiError) as err:
        await _submit(Backend(status, {"detail": detail}).api())
    assert (
        not isinstance(err.value, InternalApiUnavailable)
        and f"答 {status}" in str(err.value)
        and detail in str(err.value)
    )


@pytest.mark.parametrize("make_b", _UNAVAILABLE)
async def test_an_unreachable_backend_is_unavailable_and_the_submission_fails(
    make_b: Callable[[], Backend],
) -> None:
    with pytest.raises(InternalApiUnavailable):
        await _submit(make_b().api())


@pytest.mark.parametrize("make_b", _UNAVAILABLE)
async def test_an_unreachable_backend_while_polling_is_an_image_job_unavailable(
    make_b: Callable[[], Backend],
) -> None:
    with pytest.raises(ImageJobUnavailable):
        await _get(make_b().api())


async def test_a_transport_failure_names_its_cause() -> None:
    cause = httpx.ConnectError("refused")

    with pytest.raises(InternalApiError, match="连不上（ConnectError）") as conn_err:
        await _submit(Backend(raises=cause).api())
    assert conn_err.value.__cause__ is cause


@pytest.mark.parametrize(
    "call",
    (
        pytest.param(_submit, id="submit"),
        pytest.param(_get, id="get"),
        pytest.param(_boards, id="frame-boards"),
        pytest.param(_cut, id="grid-cuts"),
        pytest.param(_ensure, id="breakdowns"),
        pytest.param(plugin_services, id="services"),
    ),
)
async def test_a_success_in_the_wrong_shape_is_an_internal_api_error(
    call: Callable[[InternalApi], Awaitable[object]],
) -> None:
    with pytest.raises(InternalApiError, match="形状不对"):
        await call(Backend(body={"unexpected": True}).api())
