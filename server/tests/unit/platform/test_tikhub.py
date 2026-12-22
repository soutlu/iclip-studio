from __future__ import annotations

from typing import Any

import httpx
import pytest

from iclip.platform.tikhub.client import (
    TikHubBalance,
    TikHubClient,
    TikHubFailure,
    TikHubNoVideo,
    TikHubRejected,
    TikHubUnavailable,
    TikHubUnparsed,
)
from tests.helpers.tikhub import TIKHUB_API_KEY, FakeTikHub, tiktok_answer

PAGE = "https://www.tiktok.com/@maker/video/7000000000000000001"
REEL = "https://www.instagram.com/reel/Cfake001/"


def client_of(handler: Any) -> TikHubClient:
    return TikHubClient(TIKHUB_API_KEY, transport=httpx.MockTransport(handler))


@pytest.mark.parametrize(
    ("status", "failure"),
    [
        pytest.param(400, TikHubRejected, id="bad-link"),
        pytest.param(404, TikHubRejected, id="not-found"),
        pytest.param(402, TikHubBalance, id="balance"),
        pytest.param(401, TikHubUnavailable, id="bad-key"),
        pytest.param(429, TikHubUnavailable, id="rate-limited"),
        pytest.param(500, TikHubUnavailable, id="server-error"),
    ],
)
async def test_failures_are_graded_by_status(status: int, failure: type[TikHubFailure]) -> None:
    fake = FakeTikHub(failures={PAGE: status})

    with pytest.raises(failure) as raised:
        await client_of(fake).tiktok_video(PAGE)

    assert raised.value.status == status
    assert TIKHUB_API_KEY not in str(raised.value)
    if isinstance(raised.value, TikHubRejected):
        assert raised.value.reason == "Request failed. Please check the parameters."


async def test_no_answer_or_an_unreadable_body_is_unavailable() -> None:
    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    def html(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html>gateway</html>")

    with pytest.raises(TikHubUnavailable) as connect:
        await client_of(down).tiktok_video(PAGE)
    with pytest.raises(TikHubUnavailable) as body:
        await client_of(html).tiktok_video(PAGE)

    assert (connect.value.error, body.value.error) == ("ConnectError", "InvalidBody")


@pytest.mark.parametrize(
    "answer",
    [
        pytest.param({"code": 200, "data": {"aweme_detail": None}}, id="no-detail"),
        pytest.param(tiktok_answer([]), id="no-address"),
    ],
)
async def test_a_tiktok_answer_without_a_video_is_no_video(answer: dict[str, Any]) -> None:
    with pytest.raises(TikHubNoVideo):
        await client_of(FakeTikHub(tiktok={PAGE: answer})).tiktok_video(PAGE)


@pytest.mark.parametrize(
    ("answer", "keys", "data_keys"),
    [
        pytest.param(
            {"code": 200, "data": {"data": {"medias": {"type": "video"}}}},
            ("code", "data"),
            ("data",),
            id="medias-not-a-list",
        ),
        pytest.param(
            {"code": 200, "data": {"node": {"x": 1}}}, ("code", "data"), ("node",), id="no-post"
        ),
        pytest.param({"message": "ok"}, ("message",), (), id="no-data"),
    ],
)
async def test_an_unknown_instagram_shape_is_unparsed_with_key_names_only(
    answer: dict[str, Any], keys: tuple[str, ...], data_keys: tuple[str, ...]
) -> None:
    with pytest.raises(TikHubUnparsed) as raised:
        await client_of(FakeTikHub(instagram={REEL: answer})).instagram_video(REEL)

    assert (raised.value.keys, raised.value.data_keys) == (keys, data_keys)


async def test_a_malformed_tiktok_answer_is_unparsed() -> None:
    answer = {"code": 200, "data": {"aweme_detail": {"video": {"play_addr": {"url_list": 7}}}}}

    with pytest.raises(TikHubUnparsed) as raised:
        await client_of(FakeTikHub(tiktok={PAGE: answer})).tiktok_video(PAGE)

    assert (raised.value.keys, raised.value.data_keys) == (("code", "data"), ("aweme_detail",))
