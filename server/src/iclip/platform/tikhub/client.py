from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Final

import httpx
from pydantic import BaseModel, ConfigDict, ValidationError

TIKHUB_API_URL: Final = "https://api.tikhub.io"
TIKTOK_VIDEO_PATH: Final = "/api/v1/tiktok/app/v3/fetch_one_video_by_share_url"
INSTAGRAM_POST_PATH: Final = "/api/v1/instagram/v1/fetch_post_by_url_v2"

REQUEST_TIMEOUT_SECONDS: Final = 30.0

# 鉴权失败与限流说明是我们这边的问题或暂时的问题，不是链接不对
_NOT_REJECTIONS: Final = frozenset({401, 403, 429})


class TikHubFailure(Exception):
    """调用 TikHub 没有拿到视频。``error`` 是失败类别或异常类型名，``status`` 是答复的状态码（没有答复为 None）；
    消息不带密钥与答复内容。"""

    def __init__(self, message: str, *, error: str, status: int | None = None) -> None:
        super().__init__(message)
        self.error = error
        self.status = status


class TikHubUnavailable(TikHubFailure):
    """没连上、超时、答 5xx、限流、鉴权失败或答复读不懂。"""

    def __init__(self, *, error: str, status: int | None = None) -> None:
        super().__init__("TikHub 暂时无法使用", error=error, status=status)


class TikHubRejected(TikHubFailure):
    """TikHub 答 4xx：链接无效、作品不存在或已删除。``reason`` 是 TikHub 给的英文说明，可能为空。"""

    def __init__(self, reason: str | None, *, status: int) -> None:
        super().__init__("TikHub 拒绝了这个链接", error="Rejected", status=status)
        self.reason = reason


class TikHubBalance(TikHubFailure):
    """TikHub 答 402：账户余额不足。"""

    def __init__(self) -> None:
        super().__init__("TikHub 账户余额不足", error="PaymentRequired", status=402)


class TikHubNoVideo(TikHubFailure):
    """答复正常，作品却没有可下载的视频（图片、图集，或作品不存在）。"""

    def __init__(self) -> None:
        super().__init__("作品没有视频", error="NoVideo", status=200)


class TikHubUnparsed(TikHubFailure):
    """答复的结构对不上。``keys`` 是答复的顶层键名，``data_keys`` 是 ``data`` 下一层的键名，只记键名不记内容。"""

    def __init__(self, *, keys: Sequence[str], data_keys: Sequence[str]) -> None:
        super().__init__("答复的结构对不上", error="Unparsed", status=200)
        self.keys = tuple(keys)
        self.data_keys = tuple(data_keys)


@dataclass(frozen=True, slots=True)
class TikHubVideo:
    """一条作品的视频。``download_urls`` 是同一个视频的若干等价地址，按顺序尝试；``size_bytes`` 是答复里报的
    大小，没报为空。"""

    download_urls: tuple[str, ...]
    duration_ms: int | None
    size_bytes: int | None


class _Model(BaseModel):
    model_config = ConfigDict(extra="ignore")


class _PlayAddr(_Model):
    url_list: list[str] = []
    data_size: int | None = None


class _Video(_Model):
    duration: int | None = None
    play_addr: _PlayAddr | None = None


class _Aweme(_Model):
    video: _Video | None = None


class _TikTokData(_Model):
    aweme_detail: _Aweme | None = None


class _TikTokAnswer(_Model):
    data: _TikTokData | None = None


def _http(url: object) -> bool:
    return isinstance(url, str) and url.startswith(("https://", "http://"))


def _keys(value: object) -> list[str]:
    return sorted(str(key) for key in value) if isinstance(value, Mapping) else []


def _unparsed(body: object) -> TikHubUnparsed:
    data = body.get("data") if isinstance(body, Mapping) else None
    return TikHubUnparsed(keys=_keys(body), data_keys=_keys(data))


def tiktok_video(body: object) -> TikHubVideo:
    """从「按分享链接取 TikTok 作品」的答复里取无水印视频：``data.aweme_detail.video``，时长以毫秒计，
    ``play_addr.data_size`` 是字节数。没有作品或没有播放地址抛 ``TikHubNoVideo``，结构对不上抛
    ``TikHubUnparsed``。"""

    try:
        answer = _TikTokAnswer.model_validate(body)
    except ValidationError:
        # 不串上校验异常：它的消息里带着答复内容
        raise _unparsed(body) from None
    aweme = None if answer.data is None else answer.data.aweme_detail
    video = None if aweme is None else aweme.video
    play = None if video is None else video.play_addr
    urls = tuple(url for url in (play.url_list if play is not None else ()) if _http(url))
    if video is None or play is None or not urls:
        raise TikHubNoVideo()
    return TikHubVideo(download_urls=urls, duration_ms=video.duration, size_bytes=play.data_size)


class _InstagramMedia(_Model):
    type: str | None = None
    link: str | None = None


class _InstagramPost(_Model):
    medias: list[_InstagramMedia]


class _InstagramData(_Model):
    data: _InstagramPost


class _InstagramAnswer(_Model):
    data: _InstagramData


def instagram_video(body: object) -> TikHubVideo:
    """从「按链接取 Instagram 帖子」的答复里取视频：``data.data.medias`` 列出帖子里的每个媒体，视频是
    ``{"type": "video", "link": 视频地址, "img": 封面}``，图片是 ``{"type": "image", "link": 图片地址}``；
    取第一条视频的 ``link``，免登录可直接下载。答复里没有时长和文件大小，两者都为空。

    ``medias`` 里没有视频（图片帖、全是图片的合集）抛 ``TikHubNoVideo``；没有 ``data.data.medias`` 列表抛
    ``TikHubUnparsed``。
    """

    try:
        answer = _InstagramAnswer.model_validate(body)
    except ValidationError:
        # 不串上校验异常：它的消息里带着答复内容
        raise _unparsed(body) from None
    link = next(
        (
            media.link
            for media in answer.data.data.medias
            if media.type == "video" and _http(media.link)
        ),
        None,
    )
    if link is None:
        raise TikHubNoVideo()
    return TikHubVideo(download_urls=(link,), duration_ms=None, size_bytes=None)


def _reason(response: httpx.Response) -> str | None:
    try:
        body = response.json()
    except ValueError:
        return None
    detail = body.get("detail") if isinstance(body, Mapping) else None
    message = detail.get("message") if isinstance(detail, Mapping) else None
    return message if isinstance(message, str) else None


class TikHubClient:
    """TikHub 接口客户端：按链接取 TikTok 作品与 Instagram 帖子的视频地址。每次调用都按次计费，客户端从不重试。

    失败按类别抛 ``TikHubFailure`` 的子类：``TikHubBalance``（402）、``TikHubRejected``（其余 4xx）、
    ``TikHubUnavailable``（没连上、超时、5xx、限流、鉴权失败、答复不是 JSON）、``TikHubNoVideo`` 与
    ``TikHubUnparsed``（见各解析函数）。
    """

    def __init__(self, api_key: str, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._client = httpx.AsyncClient(
            base_url=TIKHUB_API_URL,
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=REQUEST_TIMEOUT_SECONDS,
            transport=transport,
        )

    async def tiktok_video(self, share_url: str) -> TikHubVideo:
        """``share_url`` 是 TikTok 作品页地址（``https://www.tiktok.com/@用户/video/<id>``）。"""

        return tiktok_video(await self._get(TIKTOK_VIDEO_PATH, {"share_url": share_url}))

    async def instagram_video(self, post_url: str) -> TikHubVideo:
        """``post_url`` 是 Instagram 帖子或 Reels 的地址。"""

        return instagram_video(await self._get(INSTAGRAM_POST_PATH, {"post_url": post_url}))

    async def _get(self, path: str, params: Mapping[str, str]) -> object:
        try:
            response = await self._client.get(path, params=params)
        except httpx.HTTPError as exc:
            raise TikHubUnavailable(error=type(exc).__name__) from exc
        status = response.status_code
        if status == 402:
            raise TikHubBalance()
        if response.is_success:
            try:
                return response.json()
            except ValueError:
                raise TikHubUnavailable(error="InvalidBody", status=status) from None
        if 400 <= status < 500 and status not in _NOT_REJECTIONS:
            raise TikHubRejected(_reason(response), status=status)
        raise TikHubUnavailable(error="HTTPStatus", status=status)

    async def aclose(self) -> None:
        await self._client.aclose()


__all__ = [
    "INSTAGRAM_POST_PATH",
    "TIKHUB_API_URL",
    "TIKTOK_VIDEO_PATH",
    "TikHubBalance",
    "TikHubClient",
    "TikHubFailure",
    "TikHubNoVideo",
    "TikHubRejected",
    "TikHubUnavailable",
    "TikHubUnparsed",
    "TikHubVideo",
    "instagram_video",
    "tiktok_video",
]
