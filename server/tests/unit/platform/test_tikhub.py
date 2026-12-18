from __future__ import annotations

from typing import Any

import httpx
import pytest

from iclip.platform.tikhub.client import (
    INSTAGRAM_POST_PATH,
    TIKHUB_API_URL,
    TIKTOK_VIDEO_PATH,
    TikHubBalance,
    TikHubClient,
    TikHubFailure,
    TikHubNoVideo,
    TikHubRejected,
    TikHubUnavailable,
    TikHubUnparsed,
    TikHubVideo,
)
from tests.helpers.tikhub import (
    TIKHUB_API_KEY,
    FakeTikHub,
    instagram_image_answer,
    instagram_private_answer,
    instagram_web_answer,
    tiktok_answer,
)

PAGE = "https://www.tiktok.com/@maker/video/7000000000000000001"
REEL = "https://www.instagram.com/reel/Cfake001/"
LOW, HIGH = "https://ig.example.test/low.mp4", "https://ig.example.test/high.mp4"


def client_of(handler: Any) -> TikHubClient:
    return TikHubClient(TIKHUB_API_KEY, transport=httpx.MockTransport(handler))


async def test_a_tiktok_video_is_read_with_the_key_and_keeps_every_address() -> None:
    fake = FakeTikHub(tiktok={PAGE: tiktok_answer([LOW, HIGH])})

    found = await client_of(fake).tiktok_video(PAGE)

    (request,) = fake.requests
    assert request.method == "GET"
    assert str(request.url).startswith(f"{TIKHUB_API_URL}{TIKTOK_VIDEO_PATH}?")
    assert request.url.params["share_url"] == PAGE
    assert request.headers["Authorization"] == f"Bearer {TIKHUB_API_KEY}"
    assert found == TikHubVideo(download_urls=(LOW, HIGH), duration_ms=5900, size_bytes=752761)


async def test_instagram_takes_the_largest_private_version_or_the_web_video() -> None:
    fake = FakeTikHub(
        instagram={
            REEL: instagram_private_answer([(LOW, 480, 854), (HIGH, 720, 1280)]),
            "https://www.instagram.com/p/Cweb/": instagram_web_answer(LOW),
        }
    )
    client = client_of(fake)

    private = await client.instagram_video(REEL)
    web = await client.instagram_video("https://www.instagram.com/p/Cweb/")

    assert fake.requests[0].url.path == INSTAGRAM_POST_PATH
    assert fake.requests[0].url.params["post_url"] == REEL
    assert private == TikHubVideo(download_urls=(HIGH,), duration_ms=12500, size_bytes=None)
    assert web == TikHubVideo(download_urls=(LOW,), duration_ms=7250, size_bytes=None)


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


async def test_an_instagram_image_post_is_no_video() -> None:
    with pytest.raises(TikHubNoVideo):
        await client_of(FakeTikHub(instagram={REEL: instagram_image_answer()})).instagram_video(
            REEL
        )


@pytest.mark.parametrize(
    ("answer", "keys", "data_keys"),
    [
        pytest.param(
            {"code": 200, "data": {"node": {"x": 1}}}, ("code", "data"), ("node",), id="instagram"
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
