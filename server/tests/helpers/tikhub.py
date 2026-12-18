from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import httpx

from iclip.platform.tikhub.client import INSTAGRAM_POST_PATH, TIKTOK_VIDEO_PATH

TIKHUB_API_KEY = "tikhub-test-key"


def failure_answer(status: int) -> dict[str, Any]:
    """TikHub 失败时的答复形状（内容手写）。"""

    return {
        "detail": {
            "code": status,
            "message": "Request failed. Please check the parameters.",
            "message_zh": "请求失败，请检查参数。",
        }
    }


def tiktok_answer(
    play_urls: list[str], *, duration_ms: int = 5900, data_size: str | None = "752761"
) -> dict[str, Any]:
    """按分享链接取 TikTok 作品的成功答复，只留用到的字段。"""

    play_addr: dict[str, Any] = {"url_list": play_urls, "width": "576", "height": "1024"}
    if data_size is not None:
        play_addr["data_size"] = data_size
    return {
        "code": 200,
        "data": {
            "aweme_detail": {
                "aweme_id": "7000000000000000001",
                "video": {
                    "duration": duration_ms,
                    "width": 576,
                    "height": 1024,
                    "play_addr": play_addr,
                },
            }
        },
    }


def instagram_answer(*medias: tuple[str, str]) -> dict[str, Any]:
    """按链接取 Instagram 帖子的成功答复，``medias`` 按顺序是帖子里每个媒体的（类型，地址），类型为
    ``video`` 或 ``image``。"""

    return {
        "code": 200,
        "router": INSTAGRAM_POST_PATH,
        "data": {
            "status": True,
            "attempts": "0",
            "data": {
                "full_name": "Fake Maker",
                "username": "fake_maker",
                "caption": "fake caption",
                "like_count": 12,
                "comment_count": 0,
                "taken_at_timestamp": 1700000000,
                "medias": [
                    {"type": kind, "link": link}
                    | ({"img": "https://ig.example.test/cover.jpg"} if kind == "video" else {})
                    for kind, link in medias
                ],
            },
        },
    }


@dataclass
class FakeTikHub:
    """TikHub 的两个取视频接口。

    ``tiktok`` 与 ``instagram`` 按传入的链接（``share_url`` / ``post_url``）给成功答复，没有的答 400；``failures``
    给了某个链接就答那个状态码（失败答复的形状见 ``failure_answer``）。收到的请求按到达顺序记在 ``requests`` 里。
    """

    tiktok: dict[str, dict[str, Any]] = field(default_factory=dict[str, dict[str, Any]])
    instagram: dict[str, dict[str, Any]] = field(default_factory=dict[str, dict[str, Any]])
    failures: dict[str, int] = field(default_factory=dict[str, int])
    requests: list[httpx.Request] = field(default_factory=list[httpx.Request])

    @property
    def asked(self) -> list[str]:
        """收到的链接，按顺序。"""

        return [_link_of(request) for request in self.requests]

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        link = _link_of(request)
        status = self.failures.get(link)
        if status is not None:
            return httpx.Response(status, json=failure_answer(status))
        answers = {TIKTOK_VIDEO_PATH: self.tiktok, INSTAGRAM_POST_PATH: self.instagram}.get(
            request.url.path
        )
        if answers is None:
            return httpx.Response(404, json={"detail": "Not Found"})
        answer = answers.get(link)
        if answer is None:
            return httpx.Response(400, json=failure_answer(400))
        return httpx.Response(200, json=answer)


def _link_of(request: httpx.Request) -> str:
    params = request.url.params
    return params.get("share_url") or params.get("post_url") or ""


@dataclass
class FakeVideoHost:
    """TikTok 短链与视频 CDN：``redirects`` 里的地址答 302 跳到对应地址，``files`` 里的地址答文件内容，
    其余答 404。收到的地址按顺序记在 ``asked`` 里。"""

    redirects: dict[str, str] = field(default_factory=dict[str, str])
    files: dict[str, bytes] = field(default_factory=dict[str, bytes])
    asked: list[str] = field(default_factory=list[str])

    def __call__(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        self.asked.append(url)
        if url in self.redirects:
            return httpx.Response(302, headers={"Location": self.redirects[url]})
        if url in self.files:
            return httpx.Response(
                200, content=self.files[url], headers={"Content-Type": "video/mp4"}
            )
        return httpx.Response(404)


__all__ = [
    "TIKHUB_API_KEY",
    "FakeTikHub",
    "FakeVideoHost",
    "failure_answer",
    "instagram_answer",
    "tiktok_answer",
]
