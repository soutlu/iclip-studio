from __future__ import annotations

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path

import structlog

from iclip.domains.publishing.videos import VideoUnreadable
from iclip.platform.media.errors import MediaError
from iclip.platform.media.fetch import MediaDownloads, fetched

_logger = structlog.stdlib.get_logger(__name__)


class PublicationVideoFiles:
    """发布的 ``DeliveryVideoFiles`` 接到媒体下载上：本系统对象存储里的地址走内网读。"""

    def __init__(self, downloads: MediaDownloads) -> None:
        self._downloads = downloads

    @asynccontextmanager
    async def fetched(self, url: str, *, max_bytes: int) -> AsyncGenerator[Path]:
        client, target = self._downloads.target(url)
        try:
            async with fetched(client, target, max_bytes=max_bytes, suffix=".mp4") as path:
                yield path
        except MediaError as exc:
            # MediaError 的消息带着地址，只记日志不往外传
            _logger.warning("交付视频下载失败", error=str(exc))
            raise VideoUnreadable() from exc


__all__ = ["PublicationVideoFiles"]
