from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol


class BreakdownError(RuntimeError):
    def __init__(self, message: str, *, retryable: bool) -> None:
        super().__init__(message)
        self.retryable = retryable


class BreakdownModelUnavailable(BreakdownError):
    def __init__(self, message: str) -> None:
        super().__init__(message, retryable=False)


@dataclass(frozen=True, slots=True)
class SplitVideo:
    video: bytes
    """去掉音轨、重编码为 ``VIDEO_FPS`` 恒定帧率且单帧不超过 ``VIDEO_MAX_PIXELS`` 像素的视频。"""

    audio: bytes | None
    """单声道 mp3 音轨；原片没有音轨时为 ``None``。"""


class VideoSplitter(Protocol):
    async def split(self, video_url: str) -> SplitVideo: ...


class TemporaryObjects(Protocol):
    """拆解期间暂存静音视频与音轨的公开对象存储。"""

    async def put_public_object(
        self, *, object_key: str, content: bytes, content_type: str
    ) -> str: ...

    async def delete_object(self, object_key: str) -> None: ...


__all__ = [
    "BreakdownError",
    "BreakdownModelUnavailable",
    "SplitVideo",
    "TemporaryObjects",
    "VideoSplitter",
]
