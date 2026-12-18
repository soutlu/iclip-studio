from __future__ import annotations

import asyncio
import re
import uuid
from collections.abc import AsyncGenerator, Callable, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Final, Protocol
from urllib.parse import SplitResult, urlsplit

import httpx
import structlog

from iclip.domains.tasks.public import FetchedVideo, ReferenceTransferFailed
from iclip.platform.media.errors import MediaError, MediaTooLarge
from iclip.platform.media.fetch import MediaDownloads, download
from iclip.platform.object_store.layout import MEDIA_PATHS
from iclip.platform.object_store.store import ObjectStoreUnavailable, PublicObjectStore
from iclip.platform.outbound.guard import FetchFailed
from iclip.platform.tikhub.client import (
    TikHubBalance,
    TikHubClient,
    TikHubFailure,
    TikHubNoVideo,
    TikHubRejected,
    TikHubUnparsed,
    TikHubVideo,
)

_logger = structlog.stdlib.get_logger(__name__)

_VIDEO_CONTENT_TYPE: Final = "video/mp4"


@dataclass(frozen=True, slots=True)
class PlatformVideo:
    """平台给出的一条视频：``download_urls`` 是同一个视频的若干等价地址，按顺序尝试；``size_bytes`` 是平台报的
    大小，没报为空。"""

    download_urls: tuple[str, ...]
    duration_ms: int | None
    size_bytes: int | None


class VideoPlatform(Protocol):
    """一个短视频平台：认哪些链接，以及把链接换成可下载的视频地址。加平台就是加一个实现。"""

    def accepts(self, url: str) -> bool:
        """只看地址本身：主机名按后缀匹配平台域名，路径是视频的形式。"""
        ...

    async def resolve(self, url: str) -> PlatformVideo:
        """取视频地址；可能调用按次计费的外部服务。取不到抛 ``ReferenceTransferFailed``。"""
        ...


def _split(url: str) -> SplitResult | None:
    try:
        parts = urlsplit(url)
        _ = parts.port
    except ValueError:
        return None
    return parts


def _within(parts: SplitResult, domain: str) -> bool:
    host = (parts.hostname or "").lower()
    return host == domain or host.endswith(f".{domain}")


def _video(found: TikHubVideo) -> PlatformVideo:
    return PlatformVideo(
        download_urls=found.download_urls,
        duration_ms=found.duration_ms,
        size_bytes=found.size_bytes,
    )


def _tikhub_failed(exc: TikHubFailure, *, platform: str) -> ReferenceTransferFailed:
    """TikHub 的失败换成转存失败的类别；原始情况写日志。没有视频的情况各平台说法不同，由调用方先处理。"""

    if isinstance(exc, TikHubBalance):
        _logger.error("TikHub 账户余额不足，参考视频无法转存", platform=platform)
        return ReferenceTransferFailed("balance")
    if isinstance(exc, TikHubRejected):
        _logger.warning(
            "TikHub 拒绝了参考链接", platform=platform, status=exc.status, reason=exc.reason
        )
        return ReferenceTransferFailed("dead_link")
    if isinstance(exc, TikHubUnparsed):
        # 只记键名，不记答复内容
        _logger.warning(
            "TikHub 答复的结构对不上",
            platform=platform,
            keys=list(exc.keys),
            data_keys=list(exc.data_keys),
        )
        return ReferenceTransferFailed("unparsed")
    _logger.warning("TikHub 调用失败", platform=platform, error=exc.error, status=exc.status)
    return ReferenceTransferFailed("download")


_TIKTOK_DOMAIN: Final = "tiktok.com"
_TIKTOK_SHORT_HOSTS: Final = frozenset({"vm.tiktok.com", "vt.tiktok.com"})
_TIKTOK_SHORT_PATH: Final = re.compile(r"/t/[A-Za-z0-9_-]+/?")
_TIKTOK_VIDEO_PATH: Final = re.compile(r"/@[^/]+/video/\d+/?")
_TIKTOK_VIDEO_HOST: Final = "www.tiktok.com"


def _tiktok_short(parts: SplitResult) -> bool:
    return (parts.hostname or "").lower() in _TIKTOK_SHORT_HOSTS or bool(
        _TIKTOK_SHORT_PATH.fullmatch(parts.path)
    )


def _tiktok_video_page(parts: SplitResult) -> bool:
    return bool(_TIKTOK_VIDEO_PATH.fullmatch(parts.path))


class TikTokVideos:
    """TikTok：作品页 ``/@用户/video/<数字 id>`` 与短链（``vm.tiktok.com``、``vt.tiktok.com``、``/t/…``）。

    短链先经 ``links``（带 SSRF 防护的公网客户端，跟随跳转）换成作品页，跳不到作品页按链接失效处理、不调
    TikHub；再按作品页调 TikHub 取无水印视频。
    """

    def __init__(self, tikhub: TikHubClient, *, links: httpx.AsyncClient) -> None:
        self._tikhub = tikhub
        self._links = links

    def accepts(self, url: str) -> bool:
        parts = _split(url)
        return (
            parts is not None
            and _within(parts, _TIKTOK_DOMAIN)
            and (_tiktok_short(parts) or _tiktok_video_page(parts))
        )

    async def resolve(self, url: str) -> PlatformVideo:
        parts = _split(url)
        if parts is not None and _tiktok_short(parts):
            parts = _split(await self._follow(url))
        if parts is None or not _within(parts, _TIKTOK_DOMAIN) or not _tiktok_video_page(parts):
            raise ReferenceTransferFailed("dead_link")
        page = f"https://{_TIKTOK_VIDEO_HOST}{parts.path}"
        try:
            return _video(await self._tikhub.tiktok_video(page))
        except TikHubNoVideo as exc:
            raise ReferenceTransferFailed("dead_link") from exc
        except TikHubFailure as exc:
            raise _tikhub_failed(exc, platform="tiktok") from exc

    async def _follow(self, url: str) -> str:
        """跟随短链的跳转，只读最终地址，不读页面内容。"""

        try:
            async with self._links.stream("GET", url) as response:
                return str(response.url)
        except httpx.TooManyRedirects as exc:
            raise ReferenceTransferFailed("dead_link") from exc
        except (httpx.HTTPError, httpx.InvalidURL, FetchFailed) as exc:
            _logger.warning("TikTok 短链打不开", error=type(exc).__name__)
            raise ReferenceTransferFailed("download") from exc


_INSTAGRAM_DOMAIN: Final = "instagram.com"
# 前面可以多一段：网页地址栏里的账号名（/<账号>/reel/…），或应用里分享出来的 share（/share/reel/…）
_INSTAGRAM_POST_PATH: Final = re.compile(
    r"(?:/[A-Za-z0-9._]+)?/(?:p|reel|reels|tv)/[A-Za-z0-9_-]+/?"
)


class InstagramVideos:
    """Instagram：帖子与 Reels（``/p/…``、``/reel/…``、``/reels/…``、``/tv/…``，前面可以带一段账号名或
    ``share``），按原链接调 TikHub。

    TikHub 这个接口的成功答复未经实测，解析见 ``iclip.platform.tikhub.client.instagram_video``。
    """

    def __init__(self, tikhub: TikHubClient) -> None:
        self._tikhub = tikhub

    def accepts(self, url: str) -> bool:
        parts = _split(url)
        return (
            parts is not None
            and _within(parts, _INSTAGRAM_DOMAIN)
            and bool(_INSTAGRAM_POST_PATH.fullmatch(parts.path))
        )

    async def resolve(self, url: str) -> PlatformVideo:
        try:
            return _video(await self._tikhub.instagram_video(url))
        except TikHubNoVideo as exc:
            raise ReferenceTransferFailed("not_video") from exc
        except TikHubFailure as exc:
            raise _tikhub_failed(exc, platform="instagram") from exc


class PlatformReferenceVideos:
    """需求单的 ``ReferenceVideoSource``：链接交给认它的平台取视频地址，再依次尝试下载到临时文件。

    外部地址经 ``downloads`` 走带 SSRF 防护的公网客户端；超过大小上限时不再换地址。
    """

    def __init__(self, platforms: Sequence[VideoPlatform], *, downloads: MediaDownloads) -> None:
        self._platforms = tuple(platforms)
        self._downloads = downloads

    def accepts(self, url: str) -> bool:
        return self._platform(url) is not None

    @asynccontextmanager
    async def fetched(self, url: str, *, max_bytes: int) -> AsyncGenerator[FetchedVideo]:
        platform = self._platform(url)
        if platform is None:
            raise ReferenceTransferFailed("dead_link")
        video = await platform.resolve(url)
        if video.size_bytes is not None and video.size_bytes > max_bytes:
            raise ReferenceTransferFailed("too_large")
        with TemporaryDirectory(prefix="iclip-reference-") as tmp:
            dest = Path(tmp) / "video.mp4"
            await self._download(video.download_urls, dest, max_bytes=max_bytes)
            yield FetchedVideo(
                path=dest, size_bytes=dest.stat().st_size, duration_ms=video.duration_ms
            )

    def _platform(self, url: str) -> VideoPlatform | None:
        return next((platform for platform in self._platforms if platform.accepts(url)), None)

    async def _download(self, urls: Sequence[str], dest: Path, *, max_bytes: int) -> None:
        for attempt, candidate in enumerate(urls, start=1):
            client, target = self._downloads.target(candidate)
            try:
                await download(client, target, dest, max_bytes=max_bytes)
            except MediaTooLarge as exc:
                raise ReferenceTransferFailed("too_large") from exc
            except MediaError as exc:
                _logger.warning("参考视频下载失败", attempt=attempt, error=str(exc))
                continue
            return
        raise ReferenceTransferFailed("download")


class TaskReferenceObjects:
    """需求单的 ``ReferenceVideoStore`` 接到对象存储上；``owns`` 判定地址是否属于本桶。"""

    def __init__(self, objects: PublicObjectStore, *, owns: Callable[[str], bool]) -> None:
        self._objects = objects
        self._owns = owns

    def owns(self, url: str) -> bool:
        return self._owns(url)

    async def put(self, reference_id: uuid.UUID, path: Path) -> str:
        # 存储接口只收整块字节；转存队列一次只处理一条，内存里最多一个视频
        content = await asyncio.to_thread(path.read_bytes)
        try:
            return await self._objects.put_public_object(
                object_key=MEDIA_PATHS.task_reference_video(reference_id=reference_id),
                content=content,
                content_type=_VIDEO_CONTENT_TYPE,
            )
        except ObjectStoreUnavailable as exc:
            _logger.warning(
                "参考视频存不进对象存储", reference_id=str(reference_id), error=str(exc)
            )
            raise ReferenceTransferFailed("store") from exc


__all__ = [
    "InstagramVideos",
    "PlatformReferenceVideos",
    "PlatformVideo",
    "TaskReferenceObjects",
    "TikTokVideos",
    "VideoPlatform",
]
