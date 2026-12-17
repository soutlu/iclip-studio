from __future__ import annotations

import httpx
import pytest
from structlog.testing import capture_logs

from iclip.app.publication_videos import PublicationVideoFiles
from iclip.domains.publishing.videos import VideoUnreadable
from tests.helpers.fetch_url import all_own, rewriting

PUBLIC = "https://cdn.example.test"
INTERNAL = "https://iclip.oss-internal.example.test"
VIDEO = f"{PUBLIC}/iclip/agent/uploads/cut.mp4"


def files_serving(content: bytes, asked: list[str]) -> PublicationVideoFiles:
    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(str(request.url))
        if request.url.path.endswith("/cut.mp4"):
            return httpx.Response(200, content=content)
        return httpx.Response(404)

    client = httpx.AsyncClient(transport=httpx.MockTransport(answer))
    return PublicationVideoFiles(all_own(client, rewriting(PUBLIC, INTERNAL)))


async def test_a_stored_video_is_read_over_the_internal_address_into_a_temporary_file() -> None:
    asked: list[str] = []
    files = files_serving(b"video-bytes", asked)

    async with files.fetched(VIDEO, max_bytes=100) as path:
        assert path.read_bytes() == b"video-bytes"
        assert path.suffix == ".mp4"
    assert not path.exists()
    assert asked == [f"{INTERNAL}/iclip/agent/uploads/cut.mp4"]


@pytest.mark.parametrize(
    ("url", "max_bytes"),
    [
        pytest.param(f"{PUBLIC}/iclip/agent/uploads/gone.mp4", 100, id="missing"),
        pytest.param(VIDEO, 5, id="too-large"),
    ],
)
async def test_an_unreadable_video_fails_without_its_address(url: str, max_bytes: int) -> None:
    files = files_serving(b"video-bytes", [])
    with capture_logs(), pytest.raises(VideoUnreadable) as raised:
        async with files.fetched(url, max_bytes=max_bytes):
            pass
    assert "http" not in str(raised.value)
