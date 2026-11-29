from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Literal

import pytest

from iclip.platform.outbound.fetch import FetchTooLarge, PublicFetcher
from iclip.platform.outbound.guard import (
    PUBLIC_INTERNET,
    FetchFailed,
    OutboundPolicy,
    public_client,
)
from tests.helpers.loopback import LoopbackServer, Route, loopback_policy, loopback_server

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


@pytest.fixture
async def server() -> AsyncIterator[LoopbackServer]:
    async with loopback_server(ROUTES) as running:
        yield running


@pytest.fixture
async def fetcher(server: LoopbackServer) -> AsyncIterator[PublicFetcher]:
    instance = PublicFetcher(policy=loopback_policy(server), total_timeout_seconds=0.5)
    try:
        yield instance
    finally:
        await instance.aclose()


def test_production_allows_only_80_and_443() -> None:
    assert PUBLIC_INTERNET.ports == frozenset({80, 443}) and not PUBLIC_INTERNET.loopback


@pytest.mark.parametrize(
    ("rule", "url", "method"),
    [
        pytest.param("public", "http://127.0.0.1:{port}/a.png", "probe", id="public-rule-ip"),
        pytest.param(
            "public", "http://localhost:{port}/a.png", "probe", id="public-rule-localhost"
        ),
        pytest.param("public", "http://10.0.0.5/a.png", "probe", id="private-address"),
        pytest.param(
            "other-port", "http://127.0.0.1:{port}/a.png", "probe", id="port-outside-rule-ip"
        ),
        pytest.param(
            "other-port",
            "http://localhost:{port}/a.png",
            "probe",
            id="port-outside-rule-localhost",
        ),
        pytest.param(
            "loopback",
            "http://user:secret@127.0.0.1:{port}/a.png",
            "fetch",
            id="credentials-in-address",
        ),
    ],
)
async def test_an_address_outside_the_rule_is_refused_without_connecting(
    server: LoopbackServer,
    rule: Literal["public", "other-port", "loopback"],
    url: str,
    method: Literal["probe", "fetch"],
) -> None:
    policy = {
        "public": PUBLIC_INTERNET,
        "other-port": OutboundPolicy(ports=frozenset({server.port + 1}), loopback=True),
        "loopback": loopback_policy(server),
    }[rule]
    address = url.format(port=server.port)
    guard = PublicFetcher(policy=policy)
    try:
        with pytest.raises(FetchFailed):
            if method == "probe":
                await guard.probe(address)
            else:
                await guard.fetch(address, max_bytes=1024)
    finally:
        await guard.aclose()
    assert server.connections == 0


@pytest.mark.parametrize(
    "host", [pytest.param("127.0.0.1", id="ip"), pytest.param("localhost", id="name")]
)
async def test_loopback_is_refused_by_the_public_rule(server: LoopbackServer, host: str) -> None:
    port_only = PublicFetcher(policy=OutboundPolicy(ports=frozenset({server.port})))
    try:
        with pytest.raises(FetchFailed):
            await port_only.probe(server.url("/a.png", host=host))
    finally:
        await port_only.aclose()
    assert server.paths == []


async def test_a_redirect_to_a_private_address_is_refused(
    server: LoopbackServer, fetcher: PublicFetcher
) -> None:
    with pytest.raises(FetchFailed):
        await fetcher.probe(server.url("/to-private"))
    assert server.paths == ["/to-private"]


async def test_the_streaming_client_follows_the_same_rules(server: LoopbackServer) -> None:
    async with public_client(timeout=2, policy=loopback_policy(server)) as allowed:
        assert (await allowed.get(server.url("/to-a"))).content == PNG
    async with public_client(timeout=2) as blocked:
        with pytest.raises(FetchFailed):
            await blocked.get(server.url("/a.png"))
    assert server.paths == ["/to-a", "/a.png"]


async def test_an_allowed_address_is_fetched_and_probed(
    server: LoopbackServer, fetcher: PublicFetcher
) -> None:
    assert await fetcher.fetch(server.url("/a.png"), max_bytes=1024) == PNG
    assert await fetcher.probe(server.url("/a.png")) == "image/png"


async def test_redirects_are_followed(server: LoopbackServer, fetcher: PublicFetcher) -> None:
    assert await fetcher.fetch(server.url("/to-a"), max_bytes=1024) == PNG
    assert server.paths[-2:] == ["/to-a", "/a.png"]


async def test_probe_does_not_wait_for_the_body(
    server: LoopbackServer, fetcher: PublicFetcher
) -> None:
    async with asyncio.timeout(1):
        assert await fetcher.probe(server.url("/huge.mp4")) == "video/mp4"


async def test_a_server_that_does_not_answer_fails_at_the_timeout(
    server: LoopbackServer, fetcher: PublicFetcher
) -> None:
    with pytest.raises(FetchFailed) as slow_err:
        await fetcher.probe(server.url("/slow"))
    assert type(slow_err.value) is FetchFailed


@pytest.mark.parametrize(
    ("path", "says"),
    [
        pytest.param("/gone", "404", id="not-found"),
        pytest.param("/down", "503", id="unavailable"),
        pytest.param("/loop", "TooManyRedirects", id="redirect-loop"),
    ],
)
async def test_anything_but_a_final_200_fails_with_its_reason(
    server: LoopbackServer, fetcher: PublicFetcher, path: str, says: str
) -> None:
    with pytest.raises(FetchFailed, match=says):
        await fetcher.probe(server.url(path))


@pytest.mark.parametrize(
    "path",
    [pytest.param("/big.png", id="declared-length"), pytest.param("/chunked.png", id="chunked")],
)
async def test_a_body_over_the_cap_is_refused(
    server: LoopbackServer, fetcher: PublicFetcher, path: str
) -> None:
    with pytest.raises(FetchTooLarge):
        await fetcher.fetch(server.url(path), max_bytes=10)


async def test_proxy_settings_in_the_environment_are_ignored(
    server: LoopbackServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HTTP_PROXY", "http://10.0.0.1:3128")
    monkeypatch.setenv("ALL_PROXY", "http://10.0.0.1:3128")
    no_proxy = PublicFetcher(policy=loopback_policy(server))
    try:
        assert await no_proxy.fetch(server.url("/a.png"), max_bytes=1024) == PNG
    finally:
        await no_proxy.aclose()
