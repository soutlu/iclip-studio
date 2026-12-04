from __future__ import annotations

import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Final

from iclip.platform.media.codec import MediaCodec
from iclip.platform.media.fetch import MAX_VIDEO_BYTES, MediaDownloads, fetched
from iclip.platform.media.probe import has_audio_stream
from iclip.platform.media.process import ENCODE_TIMEOUT_SECONDS, check_output, run
from iclip.platform.video_breakdown.ports import SplitVideo

VIDEO_FPS: Final = 10

# 百炼服务端单帧封顶就是这个数：再大会被它缩回来，再小是白丢细节。它的 /responses 不认请求里的
# max_pixels，所以缩放在本地做。
VIDEO_MAX_PIXELS: Final = 655_360

_OVER: Final = f"gt(iw*ih,{VIDEO_MAX_PIXELS})"
_SHRINK: Final = f"sqrt({VIDEO_MAX_PIXELS}/(iw*ih))"
# 超上限的缩小后宽高各自向下取 32 的倍数（保底 32）：百炼每 32×32 像素算一个 token，对上它的网格
# 免得它再缩一次。不超上限的只取偶数（保底 2，编码器不收奇数尺寸）、不放大。
# start_time=0 让画面从容器 0 秒起算（视频流晚入场时补齐前段），与音轨对齐同一时间原点。
_FILTER: Final = (
    f"fps={VIDEO_FPS}:start_time=0,"
    f"scale=w='if({_OVER},max(32,trunc(iw*{_SHRINK}/32)*32),max(2,trunc(iw/2)*2))'"
    f":h='if({_OVER},max(32,trunc(ih*{_SHRINK}/32)*32),max(2,trunc(ih/2)*2))'"
)


class FfmpegVideoSplitter:
    def __init__(self, downloads: MediaDownloads, codec: MediaCodec) -> None:
        self._downloads = downloads
        self._codec = codec

    async def split(self, video_url: str) -> SplitVideo:
        client, url = self._downloads.target(video_url)
        async with fetched(client, url, max_bytes=MAX_VIDEO_BYTES, suffix=".mp4") as source:
            return await split_file(source, codec=self._codec)


async def split_file(source: Path, *, codec: MediaCodec) -> SplitVideo:
    """把本地视频拆成静音视频和单声道 mp3 音轨；读不了时抛 ``MediaError``。

    静音视频用 ``codec`` 重编码为 ``VIDEO_FPS`` 恒定帧率（第 k 帧正好在 k/``VIDEO_FPS`` 秒），
    单帧超过 ``VIDEO_MAX_PIXELS`` 像素的缩小到上限以内，宽高取 32 的倍数。
    """

    with TemporaryDirectory(prefix="iclip-breakdown-") as tmp:
        silent = Path(tmp) / "silent.mp4"
        await run(
            [
                "ffmpeg", "-v", "error", "-y", *codec.decode, "-i", str(source),
                "-map", "0:v:0", "-an", "-vf", _FILTER,
                # codec.encode 的 GOP 无限长，每秒强制一个关键帧。
                *codec.encode, "-force_key_frames", "expr:gte(t,n_forced)",
                "-movflags", "+faststart", str(silent),
            ],
            timeout=ENCODE_TIMEOUT_SECONDS,
        )  # fmt: skip
        check_output(silent, max_bytes=MAX_VIDEO_BYTES)
        audio: Path | None = None
        if await has_audio_stream(source):
            audio = Path(tmp) / "audio.mp3"
            await run(
                [
                    "ffmpeg", "-v", "error", "-y", "-i", str(source),
                    # first_pts=0 补齐音轨晚入场的静音段，与画面共用容器 0 秒原点。
                    "-map", "0:a:0", "-vn", "-af", "aresample=async=1:first_pts=0",
                    "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "64k",
                    str(audio),
                ],
                timeout=ENCODE_TIMEOUT_SECONDS,
            )  # fmt: skip
            check_output(audio, max_bytes=MAX_VIDEO_BYTES)
        return await asyncio.to_thread(_read, silent, audio)


def _read(silent: Path, audio: Path | None) -> SplitVideo:
    return SplitVideo(
        video=silent.read_bytes(), audio=audio.read_bytes() if audio is not None else None
    )


__all__ = ["VIDEO_FPS", "VIDEO_MAX_PIXELS", "FfmpegVideoSplitter", "split_file"]
