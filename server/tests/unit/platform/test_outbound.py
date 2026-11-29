from __future__ import annotations

import asyncio

import pytest

from iclip.platform.outbound.fetch import FetchTooLarge, PublicFetcher
from iclip.platform.outbound.guard import (
    PUBLIC_INTERNET,
    FetchFailed,
    OutboundPolicy,
    public_client,
)
from tests.helpers.loopback import Route, loopback_policy, loopback_server

pytestmark = pytest.mark.unit
PNG = b"\x89PNG-bytes"
ROUTES = {
    "/a.png": Route(headers={"Content-Type": "image/png; charset=binary"}, body=PNG),
    "/big.png": Route(body=b"x" * 100),
    "/chunked.png": Route(body=b"x" * 100, declare_length=False),
    "/gone": Route(status="404 Not Found"),
    "/down": Route(status="503 Service Unavailable"),
    "/loop": Route(status="302 Found", headers={"Location": "/loop"}),
    "/to-a": Route(status="302 Found", headers={"Location": "/a.png"}),
    "/to-private": Route(status="302 Found", headers={"Location": "http://10.0.0.5/secret"}),
    "/slow": Route(stall_before_head=True),
    "/huge.mp4": Route(
        headers={"Content-Type": "video/mp4", "Content-Length": "100000000"}, stall_after_head=True
    ),
}


async def test_fetch_probe_redirects_caps_timeouts_proxy_and_ssrf_guards(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert PUBLIC_INTERNET.ports == frozenset({80, 443}) and not PUBLIC_INTERNET.loopback

    async with loopback_server(ROUTES) as server:
        fetcher = PublicFetcher(policy=loopback_policy(server), total_timeout_seconds=0.5)
        try:
            # SSRF guards refuse before TCP connect (checked first while server.connections == 0)
            for policy, urls in (
                (
                    PUBLIC_INTERNET,
                    (
                        server.url("/a.png", host="127.0.0.1"),
                        server.url("/a.png", host="localhost"),
                        "http://10.0.0.5/a.png",
                    ),
                ),
                (
                    OutboundPolicy(ports=frozenset({server.port + 1}), loopback=True),
                    (
                        server.url("/a.png", host="127.0.0.1"),
                        server.url("/a.png", host="localhost"),
                    ),
                ),
            ):
                guard = PublicFetcher(policy=policy)
                try:
                    for url in urls:
                        with pytest.raises(FetchFailed):
                            await guard.probe(url)
                finally:
                    await guard.aclose()
            with pytest.raises(FetchFailed):
                await fetcher.fetch(
                    f"http://user:secret@127.0.0.1:{server.port}/a.png", max_bytes=1024
                )
            assert server.connections == 0

            port_only = PublicFetcher(policy=OutboundPolicy(ports=frozenset({server.port})))
            try:
                for host in ("127.0.0.1", "localhost"):
                    with pytest.raises(FetchFailed):
                        await port_only.probe(server.url("/a.png", host=host))
            finally:
                await port_only.aclose()
            assert server.paths == []

            # Redirect to private IP blocked after initial hop; streaming client shares policy
            with pytest.raises(FetchFailed):
                await fetcher.probe(server.url("/to-private"))
            assert server.paths == ["/to-private"]
            async with public_client(timeout=2, policy=loopback_policy(server)) as allowed:
                assert (await allowed.get(server.url("/to-a"))).content == PNG
            async with public_client(timeout=2) as blocked:
                with pytest.raises(FetchFailed):
                    await blocked.get(server.url("/a.png"))
            assert server.paths == ["/to-private", "/to-a", "/a.png"]

            # Normal fetch/probe, redirects, stalled body, timeout, HTTP errors, size caps, proxy isolation
            assert await fetcher.fetch(server.url("/a.png"), max_bytes=1024) == PNG
            assert await fetcher.probe(server.url("/a.png")) == "image/png"
            assert await fetcher.fetch(server.url("/to-a"), max_bytes=1024) == PNG
            assert server.paths[-2:] == ["/to-a", "/a.png"]
            async with asyncio.timeout(1):
                assert await fetcher.probe(server.url("/huge.mp4")) == "video/mp4"
            with pytest.raises(FetchFailed) as slow_err:
                await fetcher.probe(server.url("/slow"))
            assert type(slow_err.value) is FetchFailed
            for path, says in (("/gone", "404"), ("/down", "503"), ("/loop", "TooManyRedirects")):
                with pytest.raises(FetchFailed, match=says):
                    await fetcher.probe(server.url(path))
            for path in ("/big.png", "/chunked.png"):
                with pytest.raises(FetchTooLarge):
                    await fetcher.fetch(server.url(path), max_bytes=10)

            monkeypatch.setenv("HTTP_PROXY", "http://10.0.0.1:3128")
            monkeypatch.setenv("ALL_PROXY", "http://10.0.0.1:3128")
            no_proxy = PublicFetcher(policy=loopback_policy(server))
            try:
                assert await no_proxy.fetch(server.url("/a.png"), max_bytes=1024) == PNG
            finally:
                await no_proxy.aclose()
        finally:
            await fetcher.aclose()
