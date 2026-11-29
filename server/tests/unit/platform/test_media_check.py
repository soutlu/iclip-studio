from __future__ import annotations

import pytest

from iclip.platform.outbound.fetch import PublicFetcher
from iclip.platform.outbound.guard import FetchFailed
from iclip.platform.outbound.media_check import UrlProber, bad_images
from tests.helpers.loopback import Route, loopback_policy, loopback_server

pytestmark = pytest.mark.unit
PIC = "https://a.test/x"
ROUTES = {
    "/png": Route(headers={"Content-Type": "image/png"}),
    "/octet.JPG": Route(headers={"Content-Type": "application/octet-stream"}),
    "/page.png": Route(headers={"Content-Type": "text/html"}),
    "/down.png": Route(status="503 Service Unavailable"),
    "/loop.png": Route(status="302 Found", headers={"Location": "/loop.png"}),
    "/slow.png": Route(stall_before_head=True),
}


def _answering(*answers: str | FetchFailed | None) -> tuple[UrlProber, list[str]]:
    asked, queue = list[str](), list(answers)

    async def probe(url: str) -> str | None:
        asked.append(url)
        ans = queue.pop(0)
        if isinstance(ans, FetchFailed):
            raise ans
        return ans

    return probe, asked


async def test_bad_images_classification_dedup_and_single_retry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("iclip.platform.outbound.media_check.RETRY_DELAY_SECONDS", 0.0)
    async with loopback_server(ROUTES) as server:
        fetcher = PublicFetcher(policy=loopback_policy(server), total_timeout_seconds=0.3)
        try:
            assert (
                await bad_images(
                    fetcher.probe,
                    [server.url("/png"), server.url("/octet.JPG?x-oss-process=image/info")],
                )
                == {}
            )
            wrong = (await bad_images(fetcher.probe, [server.url("/page.png")]))[
                server.url("/page.png")
            ]
            assert wrong
            for path in ("/missing.png", "/down.png", "/loop.png", "/slow.png"):
                reason = (await bad_images(fetcher.probe, [server.url(path)])).get(server.url(path))
                assert reason and reason != wrong
            for bad_url in (
                "http://10.0.0.5/a.png",
                "ftp://127.0.0.1/a.png",
                "http://[::1/a.png",
                "http://a.test:abc/a.png",
            ):
                assert (await bad_images(fetcher.probe, [bad_url])).get(bad_url)
        finally:
            await fetcher.aclose()

    probe, asked = _answering("image/png", "image/png")
    assert await bad_images(probe, [PIC, "https://b.test/y", PIC]) == {} and sorted(asked) == [
        PIC,
        "https://b.test/y",
    ]

    probe, asked = _answering(FetchFailed("404"), "image/png")
    assert await bad_images(probe, [PIC]) == {} and asked == [PIC, PIC]

    probe, asked = _answering(FetchFailed("404"), FetchFailed("连不上"))
    assert set(await bad_images(probe, [PIC])) == {PIC} and asked == [PIC, PIC]

    probe, asked = _answering("text/html")
    assert set(await bad_images(probe, [PIC])) == {PIC} and asked == [PIC]
