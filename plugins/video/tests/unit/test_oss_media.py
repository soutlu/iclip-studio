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


def _oss(
    handler: Callable[[httpx.Request], httpx.Response],
    *,
    fetch_url: Callable[[str], str] = lambda u: u,
) -> OssMediaProbe:
    return OssMediaProbe(
        httpx.AsyncClient(transport=httpx.MockTransport(handler)), fetch_url=fetch_url
    )


async def test_oss_media_probe_reads_info_rebases_urls_and_handles_unknown_format() -> None:
    asked: list[str] = []

    def ok(req: httpx.Request) -> httpx.Response:
        asked.append(str(req.url))
        return httpx.Response(200, json=INFO_BODY)

    assert await _oss(ok).image_info(IMAGE_URL) == ImageInfo(
        media_type="image/jpeg", size_bytes=21839, width=400, height=267
    )
    assert asked == [f"{IMAGE_URL}?x-oss-process=image/info"]

    internal = "https://bucket.oss-ap-southeast-1-internal.aliyuncs.com"
    await _oss(
        ok, fetch_url=rebased_fetch_url("https://bucket.oss-ap-southeast-1.aliyuncs.com", internal)
    ).image_info(IMAGE_URL)
    assert asked[-1] == f"{internal}/style.jpg?x-oss-process=image/info"

    assert (
        await _oss(
            lambda _: httpx.Response(200, json={**INFO_BODY, "Format": {"value": "bmp"}})
        ).image_info(IMAGE_URL)
    ).media_type == "image/bmp"

    rebase = rebased_fetch_url("https://cdn.test/", "https://bucket.internal.test")
    assert rebase("https://cdn.test/a/b.jpg?x=1") == "https://bucket.internal.test/a/b.jpg?x=1"
    for unchanged in ("https://cdn.test", "https://cdn.testing/b.jpg", "https://other.test/b.jpg"):
        assert rebase(unchanged) == unchanged


async def test_oss_media_probe_rejects_bad_urls_http_errors_malformed_bodies_and_network_errors() -> (
    None
):
    asked: list[str] = []

    def record(req: httpx.Request) -> httpx.Response:
        asked.append(str(req.url))
        return httpx.Response(200, json=INFO_BODY)

    for bad_url in ("https://cdn.test/style.jpg", f"{IMAGE_URL}?Expires=1&Signature=abc"):
        with pytest.raises(MediaProbeFailed, match="OSS 处理参数") as err:
            await _oss(record).image_info(bad_url)
        assert bad_url not in str(err.value)
    assert asked == []

    cases: tuple[tuple[httpx.Response | Exception, str], ...] = (
        (httpx.Response(404, text="NoSuchKey"), "对方返回 404"),
        (httpx.Response(200, json={"Format": {"value": "jpg"}}), "不是图片信息"),
        (httpx.Response(200, json={**INFO_BODY, "ImageWidth": {"value": "宽"}}), "不是图片信息"),
        (httpx.Response(200, content=b"\xff\xd8\xff\xe0"), "不是图片信息"),
        (httpx.ConnectError("connection refused"), "地址访问不到"),
    )
    for answer, match in cases:

        def respond(
            _req: httpx.Request, out: httpx.Response | Exception = answer
        ) -> httpx.Response:
            if isinstance(out, Exception):
                raise out
            return out

        with pytest.raises(MediaProbeFailed, match=match):
            await _oss(respond).image_info(IMAGE_URL)
