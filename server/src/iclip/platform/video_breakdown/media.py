from __future__ import annotations

import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory

from iclip.platform.media.fetch import MAX_VIDEO_BYTES, MediaDownloads, fetched
from iclip.platform.media.probe import has_audio_stream
from iclip.platform.media.process import ENCODE_TIMEOUT_SECONDS, check_output, run
from iclip.platform.video_breakdown.ports import SplitVideo


class FfmpegVideoSplitter:
    def __init__(self, downloads: MediaDownloads) -> None:
        self._downloads = downloads

    async def split(self, video_url: str) -> SplitVideo:
        client, url = self._downloads.target(video_url)
        async with fetched(client, url, max_bytes=MAX_VIDEO_BYTES, suffix=".mp4") as source:
            return await split_file(source)


async def split_file(source: Path) -> SplitVideo:
    """把本地视频拆成静音视频（视频流不重编码）和单声道 mp3 音轨；读不了时抛 ``MediaError``。"""

    with TemporaryDirectory(prefix="iclip-breakdown-") as tmp:
        silent = Path(tmp) / "silent.mp4"
        await run(
            [
                "ffmpeg", "-v", "error", "-y", "-i", str(source),
                "-map", "0:v:0", "-an", "-c:v", "copy", "-movflags", "+faststart", str(silent),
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
                    "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "64k",
                    str(audio),
                ],
                timeout=ENCODE_TIMEOUT_SECONDS,
            )  # fmt: skip
        return await asyncio.to_thread(_read, silent, audio)


def _read(silent: Path, audio: Path | None) -> SplitVideo:
    return SplitVideo(
        video=silent.read_bytes(), audio=audio.read_bytes() if audio is not None else None
    )


__all__ = ["FfmpegVideoSplitter", "split_file"]
