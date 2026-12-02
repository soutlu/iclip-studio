from __future__ import annotations

from collections.abc import Callable

import httpx
import pytest
from agent_runtime.plugins.workspace.ports import ImageInfo, MediaProbeFailed

from iclip_video.oss_media import OssMediaProbe, rebased_fetch_url

IMAGE_URL = "https://bucket.oss-ap-southeast-1.aliyuncs.com/style.jpg"
INFO_BODY = {
    "FileSize": {"value": "21839"},
    "Format": {"value": "jpg"},
    "ImageHeight": {"value": "267"},
    "ImageWidth": {"value": "400"},
}


def _serving(
    monkeypatch: pytest.MonkeyPatch, handler: Callable[[httpx.Request], httpx.Response]
) -> None:
    def guarded(**_: object) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(handler))

    monkeypatch.setattr("iclip_video.oss_media.public_client", guarded)


def _oss(
    monkeypatch: pytest.MonkeyPatch,
    handler: Callable[[httpx.Request], httpx.Response],
    *,
    fetch_url: Callable[[str], str] = lambda u: u,
) -> OssMediaProbe:
    _serving(monkeypatch, handler)
    return OssMediaProbe(
        httpx.AsyncClient(transport=httpx.MockTransport(handler)), fetch_url=fetch_url
    )


def _recording() -> tuple[list[str], Callable[[httpx.Request], httpx.Response]]:
    asked: list[str] = []

    def ok(req: httpx.Request) -> httpx.Response:
        asked.append(str(req.url))
        return httpx.Response(200, json=INFO_BODY)

    return asked, ok


async def test_the_probe_reads_the_oss_image_info(monkeypatch: pytest.MonkeyPatch) -> None:
    asked, ok = _recording()

    assert await _oss(monkeypatch, ok).image_info(IMAGE_URL) == ImageInfo(
        media_type="image/jpeg", size_bytes=21839, width=400, height=267
    )
    assert asked == [f"{IMAGE_URL}?x-oss-process=image/info"]


async def test_the_probe_asks_the_rewritten_address_for_image_info(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked, ok = _recording()
    internal = "https://bucket.oss-ap-southeast-1-internal.aliyuncs.com"

    await _oss(
        monkeypatch,
        ok,
        fetch_url=rebased_fetch_url("https://bucket.oss-ap-southeast-1.aliyuncs.com", internal),
    ).image_info(IMAGE_URL)

    assert asked[-1] == f"{internal}/style.jpg?x-oss-process=image/info"


async def test_an_address_not_rewritten_to_the_own_bucket_goes_through_the_guarded_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    guarded, ok = _recording()
    _serving(monkeypatch, ok)
    plain: list[str] = []

    def refuse(request: httpx.Request) -> httpx.Response:
        plain.append(str(request.url))
        return httpx.Response(500)

    probe = OssMediaProbe(
        httpx.AsyncClient(transport=httpx.MockTransport(refuse)),
        fetch_url=rebased_fetch_url(
            "https://own.oss-ap-southeast-1.aliyuncs.com",
            "https://own.oss-ap-southeast-1-internal.aliyuncs.com",
        ),
    )

    await probe.image_info(IMAGE_URL)

    assert (guarded, plain) == ([f"{IMAGE_URL}?x-oss-process=image/info"], [])


async def test_an_unknown_format_keeps_its_own_name(monkeypatch: pytest.MonkeyPatch) -> None:
    assert (
        await _oss(
            monkeypatch,
            lambda _: httpx.Response(200, json={**INFO_BODY, "Format": {"value": "bmp"}}),
        ).image_info(IMAGE_URL)
    ).media_type == "image/bmp"


@pytest.mark.parametrize(
    ("url", "fetched"),
    (
        pytest.param(
            "https://cdn.test/a/b.jpg?x=1",
            "https://bucket.internal.test/a/b.jpg?x=1",
            id="under-the-base",
        ),
        pytest.param("https://cdn.test", "https://cdn.test", id="the-bare-host"),
        pytest.param("https://cdn.testing/b.jpg", "https://cdn.testing/b.jpg", id="longer-host"),
        pytest.param("https://other.test/b.jpg", "https://other.test/b.jpg", id="other-host"),
    ),
)
def test_only_addresses_under_the_public_base_are_rebased(url: str, fetched: str) -> None:
    rebase = rebased_fetch_url("https://cdn.test/", "https://bucket.internal.test")

    assert rebase(url) == fetched


@pytest.mark.parametrize(
    "bad_url",
    (
        pytest.param("https://cdn.test/style.jpg", id="not-oss"),
        pytest.param(f"{IMAGE_URL}?Expires=1&Signature=abc", id="signed"),
    ),
)
async def test_an_address_that_cannot_carry_the_info_parameter_is_refused_unasked(
    monkeypatch: pytest.MonkeyPatch, bad_url: str
) -> None:
    asked, record = _recording()

    with pytest.raises(MediaProbeFailed, match="OSS 处理参数") as err:
        await _oss(monkeypatch, record).image_info(bad_url)
    assert bad_url not in str(err.value)
    assert asked == []


@pytest.mark.parametrize(
    ("answer", "match"),
    (
        pytest.param(httpx.Response(404, text="NoSuchKey"), "对方返回 404", id="non-success"),
        pytest.param(
            httpx.Response(200, json={"Format": {"value": "jpg"}}),
            "不是图片信息",
            id="missing-fields",
        ),
        pytest.param(
            httpx.Response(200, json={**INFO_BODY, "ImageWidth": {"value": "宽"}}),
            "不是图片信息",
            id="unreadable-field",
        ),
        pytest.param(
            httpx.Response(200, content=b"\xff\xd8\xff\xe0"), "不是图片信息", id="non-json"
        ),
        pytest.param(httpx.ConnectError("connection refused"), "地址访问不到", id="network"),
    ),
)
async def test_an_answer_that_is_not_image_info_is_a_probe_failure(
    monkeypatch: pytest.MonkeyPatch, answer: httpx.Response | Exception, match: str
) -> None:
    def respond(_req: httpx.Request) -> httpx.Response:
        if isinstance(answer, Exception):
            raise answer
        return answer

    with pytest.raises(MediaProbeFailed, match=match):
        await _oss(monkeypatch, respond).image_info(IMAGE_URL)
