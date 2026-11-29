from __future__ import annotations

from collections.abc import AsyncIterator

import pytest

from iclip.platform.outbound.fetch import PublicFetcher
from iclip.platform.outbound.guard import FetchFailed
from iclip.platform.outbound.media_check import UrlProber, bad_images
from tests.helpers.loopback import LoopbackServer, Route, loopback_policy, loopback_server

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


@pytest.fixture(autouse=True)
def retry_at_once(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("iclip.platform.outbound.media_check.RETRY_DELAY_SECONDS", 0.0)


@pytest.fixture
async def server() -> AsyncIterator[LoopbackServer]:
    async with loopback_server(ROUTES) as running:
        yield running


@pytest.fixture
async def fetcher(server: LoopbackServer) -> AsyncIterator[PublicFetcher]:
    instance = PublicFetcher(policy=loopback_policy(server), total_timeout_seconds=0.3)
    try:
        yield instance
    finally:
        await instance.aclose()


def _answering(*answers: str | FetchFailed | None) -> tuple[UrlProber, list[str]]:
    asked, queue = list[str](), list(answers)

    async def probe(url: str) -> str | None:
        asked.append(url)
        ans = queue.pop(0)
        if isinstance(ans, FetchFailed):
            raise ans
        return ans

    return probe, asked


async def test_a_reachable_image_passes(server: LoopbackServer, fetcher: PublicFetcher) -> None:
    assert (
        await bad_images(
            fetcher.probe,
            [server.url("/png"), server.url("/octet.JPG?x-oss-process=image/info")],
        )
        == {}
    )


async def test_a_page_that_is_not_an_image_gets_a_reason(
    server: LoopbackServer, fetcher: PublicFetcher
) -> None:
    wrong = (await bad_images(fetcher.probe, [server.url("/page.png")]))[server.url("/page.png")]
    assert wrong


@pytest.mark.parametrize(
    "path",
    [
        pytest.param("/missing.png", id="404"),
        pytest.param("/down.png", id="5xx"),
        pytest.param("/loop.png", id="too-many-redirects"),
        pytest.param("/slow.png", id="timeout"),
    ],
)
async def test_an_unreachable_address_says_so_apart_from_a_wrong_type(
    server: LoopbackServer, fetcher: PublicFetcher, path: str
) -> None:
    wrong = (await bad_images(fetcher.probe, [server.url("/page.png")]))[server.url("/page.png")]
    reason = (await bad_images(fetcher.probe, [server.url(path)])).get(server.url(path))
    assert reason and reason != wrong


@pytest.mark.parametrize(
    "bad_url",
    [
        pytest.param("http://10.0.0.5/a.png", id="private-address"),
        pytest.param("ftp://127.0.0.1/a.png", id="not-http"),
        pytest.param("http://[::1/a.png", id="broken-ipv6"),
        pytest.param("http://a.test:abc/a.png", id="bad-port"),
    ],
)
async def test_an_address_outside_the_rules_does_not_open(
    fetcher: PublicFetcher, bad_url: str
) -> None:
    assert (await bad_images(fetcher.probe, [bad_url])).get(bad_url)


async def test_a_repeated_address_is_probed_once() -> None:
    probe, asked = _answering("image/png", "image/png")
    assert await bad_images(probe, [PIC, "https://b.test/y", PIC]) == {} and sorted(asked) == [
        PIC,
        "https://b.test/y",
    ]


@pytest.mark.parametrize(
    ("answers", "bad", "expected_asked"),
    [
        pytest.param((FetchFailed("404"), "image/png"), set[str](), [PIC, PIC], id="retry-passes"),
        pytest.param(
            (FetchFailed("404"), FetchFailed("连不上")), {PIC}, [PIC, PIC], id="retry-fails"
        ),
        pytest.param(("text/html",), {PIC}, [PIC], id="wrong-type-not-retried"),
    ],
)
async def test_a_failed_probe_is_tried_once_more(
    answers: tuple[str | FetchFailed, ...], bad: set[str], expected_asked: list[str]
) -> None:
    probe, asked = _answering(*answers)
    assert set(await bad_images(probe, [PIC])) == bad and asked == expected_asked
