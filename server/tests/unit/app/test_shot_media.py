from __future__ import annotations

import uuid

import httpx
import pytest
from iclip_video.shot_video.ports import (
    EXTRACTION_VERSION,
    BoardsUnreadable,
    ExtractionLedger,
    GridCutFailed,
    LedgerBoard,
    ShotCells,
)
from iclip_video.shot_video.shots import parse_shot_rows
from structlog.testing import capture_logs

from iclip.app.shot_media import FrameBoardsAdapter, GridCutsAdapter, reusable
from iclip.platform.media.codec import SOFTWARE
from iclip.platform.media.errors import MediaError
from iclip.platform.media.fetch import MediaDownloads
from iclip.platform.object_store.layout import MEDIA_PATHS
from iclip.platform.outbound.guard import public_client
from tests.helpers.fetch_url import rewriting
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


def test_a_ledger_of_another_version_is_not_reusable() -> None:
    assert not reusable(
        _ledger().model_copy(update={"extraction_version": EXTRACTION_VERSION + 1}),
        key=KEY,
        public_url=FakeObjects().public_url,
    )


@pytest.mark.parametrize(
    "url",
    [
        pytest.param("https://evil.test/board.jpg", id="external"),
        pytest.param(
            f"https://evil.test/{MEDIA_PATHS.shot_board(extraction_key=KEY, index=1)}",
            id="our-key-on-a-foreign-host",
        ),
        pytest.param(_board_url(key="other"), id="another-extraction"),
        pytest.param(_board_url(index=2), id="another-board"),
        pytest.param(f"{_board_url()}?v=1", id="extra-query"),
    ],
)
def test_a_reused_ledger_only_vouches_for_the_boards_this_extraction_published(url: str) -> None:
    with capture_logs() as logs:
        assert not reusable(_ledger(url), key=KEY, public_url=FakeObjects().public_url)
    assert [log["boards"] for log in logs] == [[1]] and url not in repr(logs)


@pytest.mark.parametrize(
    "bad_url",
    [
        pytest.param("http://10.0.0.5/ref.mp4", id="internal-address"),
        pytest.param("http://a.test:abc/ref.mp4", id="unparseable-port"),
        pytest.param("http://xn--a.test/ref.mp4", id="invalid-idna-host"),
    ],
)
async def test_frame_boards_refuse_an_internal_or_malformed_address(bad_url: str) -> None:
    int_asked = list[str]()
    async with public_client(timeout=5) as pub:
        guarded = FrameBoardsAdapter(
            _downloads(_refusing(int_asked), pub), objects=FakeObjects(), codec=SOFTWARE
        )
        with pytest.raises(BoardsUnreadable) as bad_err:
            await guarded.boards(video_url=bad_url, rows=ROWS, previous=None)
        assert isinstance(bad_err.value.__cause__, MediaError)
    assert int_asked == []


async def test_cutting_a_grid_downloads_it_from_the_rewritten_address() -> None:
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
