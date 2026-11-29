from __future__ import annotations

import uuid
from typing import cast

import httpx
import pytest
from iclip_video.shot_video.ports import (
    EXTRACTION_VERSION,
    AnchorSheets,
    BoardsUnreadable,
    ExtractionLedger,
    GridCutFailed,
    LedgerBoard,
    ShotCells,
)
from iclip_video.shot_video.shots import parse_shot_rows
from structlog.testing import capture_logs

from iclip.app.shot_media import (
    CutRecordsAdapter,
    FrameBoardsAdapter,
    GridCutsAdapter,
    cut_object_keys,
    reusable,
)
from iclip.common.errors import NotFound
from iclip.domains.generation.service import SettledRecords
from iclip.platform.media.codec import SOFTWARE
from iclip.platform.media.errors import MediaError
from iclip.platform.media.fetch import MediaDownloads
from iclip.platform.object_store.layout import MEDIA_PATHS
from iclip.platform.outbound.guard import public_client
from tests.helpers.fetch_url import rewriting
from tests.helpers.identity import FakePrincipals
from tests.helpers.loopback import Route, loopback_policy, loopback_server
from tests.helpers.shot_video import FakeCutRecords, FakeObjects

KEY = "k"
INTERNAL = "https://iclip.oss-cn-shenzhen-internal.aliyuncs.com"
ROWS = parse_shot_rows("**[00:00.000-00:02.000]** 中景")


def _board_url(key: str = KEY, index: int = 1) -> str:
    return FakeObjects().public_url(MEDIA_PATHS.shot_board(extraction_key=key, index=index))


def _ledger(url: str | None = None, key: str = KEY) -> ExtractionLedger:
    return ExtractionLedger(
        extraction_version=EXTRACTION_VERSION,
        extraction_key=key,
        boards=[LedgerBoard(board=1, url=url or _board_url(key))],
    )


def _refusing(asked: list[str]) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.MockTransport(lambda r: (asked.append(str(r.url)), httpx.Response(404))[1])
    )


def _downloads(internal: httpx.AsyncClient, public: httpx.AsyncClient) -> MediaDownloads:
    return MediaDownloads(
        internal=internal,
        public=public,
        fetch_url=rewriting("https://cdn.test", INTERNAL),
        owns=lambda u: u.startswith("https://cdn.test/"),
    )


def test_reusable_ledger_checks_version_and_forged_board_urls() -> None:
    assert not reusable(
        _ledger().model_copy(update={"extraction_version": EXTRACTION_VERSION + 1}),
        key=KEY,
        public_url=FakeObjects().public_url,
    )
    for url in (
        "https://evil.test/board.jpg",
        f"https://evil.test/{MEDIA_PATHS.shot_board(extraction_key=KEY, index=1)}",
        _board_url(key="other"),
        _board_url(index=2),
        f"{_board_url()}?v=1",
    ):
        with capture_logs() as logs:
            assert not reusable(_ledger(url), key=KEY, public_url=FakeObjects().public_url)
        assert [log["boards"] for log in logs] == [[1]] and url not in repr(logs)


async def test_frame_boards_routing_and_grid_cut_adapters() -> None:
    int_asked, pub_asked = list[str](), list[str]()
    adapter = FrameBoardsAdapter(
        _downloads(_refusing(int_asked), _refusing(pub_asked)),
        objects=FakeObjects(),
        codec=SOFTWARE,
    )
    with pytest.raises(BoardsUnreadable) as err:
        await adapter.boards(video_url="https://cdn.test/ref.mp4", rows=ROWS, previous=None)
    assert (int_asked, pub_asked) == ([f"{INTERNAL}/ref.mp4"], [])
    assert err.value.__cause__ is not None and str(err.value) == str(err.value.__cause__)

    int_asked.clear()
    async with (
        loopback_server({"/ref.mp4": Route(status="404 Not Found")}) as server,
        public_client(timeout=5, policy=loopback_policy(server)) as pub,
    ):
        with pytest.raises(BoardsUnreadable):
            await FrameBoardsAdapter(
                _downloads(_refusing(int_asked), pub), objects=FakeObjects(), codec=SOFTWARE
            ).boards(video_url=server.url("/ref.mp4"), rows=ROWS, previous=None)
    assert server.paths == ["/ref.mp4"] and int_asked == []

    async with public_client(timeout=5) as pub:
        guarded = FrameBoardsAdapter(
            _downloads(_refusing(int_asked), pub), objects=FakeObjects(), codec=SOFTWARE
        )
        for bad_url in (
            "http://10.0.0.5/ref.mp4",
            "http://a.test:abc/ref.mp4",
            "http://xn--a.test/ref.mp4",
        ):
            with pytest.raises(BoardsUnreadable) as bad_err:
                await guarded.boards(video_url=bad_url, rows=ROWS, previous=None)
            assert isinstance(bad_err.value.__cause__, MediaError)
    assert int_asked == []

    jid = uuid.UUID("55555555-5555-5555-5555-555555555555")
    assert cut_object_keys(jid, ShotCells(cell_ids=("S1-1", "S12-3"))) == [
        f"iclip/agent/shot-frames/{jid}/out/S1-1.jpg",
        f"iclip/agent/shot-frames/{jid}/out/S12-3.jpg",
    ]
    assert cut_object_keys(jid, AnchorSheets(indexes=(1, 2))) == [
        f"iclip/agent/anchor-sheets/{jid}/1.jpg",
        f"iclip/agent/anchor-sheets/{jid}/2.jpg",
    ]

    asked, records = list[str](), FakeCutRecords()
    cuts = GridCutsAdapter(
        _refusing(asked),
        fetch_url=rewriting("https://cdn.test", INTERNAL),
        objects=FakeObjects(),
        records=records,
    )
    with pytest.raises(GridCutFailed) as cerr:
        await cuts.cut(
            uuid.uuid4(),
            uuid.uuid4(),
            grid_url="https://cdn.test/iclip/agent/generated-images/grid.png",
            cells=ShotCells(cell_ids=("S1-1",)),
            aspect=None,
        )
    assert asked == [f"{INTERNAL}/iclip/agent/generated-images/grid.png"] and records.cuts == []
    assert cerr.value.__cause__ is not None and str(cerr.value) == str(cerr.value.__cause__)

    with pytest.raises(NotFound, match="用户不存在"):
        await CutRecordsAdapter(cast("SettledRecords", object()), FakePrincipals()).record_cuts(
            uuid.uuid4(), uuid.uuid4(), ["https://cdn.test/cells/S1-1.jpg"]
        )
