from __future__ import annotations

import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import httpx
import pytest

from iclip.platform.media.errors import MediaError
from iclip.platform.media.fetch import MediaDownloads
from iclip.platform.media.process import ffmpeg_available, run
from iclip.platform.video_breakdown.media import FfmpegVideoSplitter, split_file
from tests.helpers.fetch_url import rewriting
from tests.helpers.media import synthesize_video
from tests.helpers.media_server import serving

pytestmark = pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe")
OWN_BASE = "https://cdn.test"


@pytest.fixture(scope="module")
def sample_videos() -> dict[str, bytes]:
    with TemporaryDirectory(prefix="breakdown-fixture-") as tmp:
        root = Path(tmp)
        av = synthesize_video(root / "av.mp4", size="320x240", seconds=2, audio=True)
        # 合成的音轨本来就是单声道，另做一份立体声的才看得出拆出来的音轨被混成了单声道。
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y", "-i", str(root / "av.mp4"),
                "-c:v", "copy", "-ac", "2", "-c:a", "aac", str(root / "stereo.mp4"),
            ],
            check=True,
            capture_output=True,
        )  # fmt: skip
        return {
            "av.mp4": av,
            "stereo.mp4": (root / "stereo.mp4").read_bytes(),
            "silent.mp4": synthesize_video(
                root / "silent.mp4", size="320x240", seconds=1, audio=False
            ),
        }


async def streams_of(content: bytes, tmp_path: Path, name: str) -> list[dict[str, Any]]:
    path = tmp_path / name
    path.write_bytes(content)
    stdout = await run(
        [
            "ffprobe", "-v", "error", "-count_frames",
            "-show_entries",
            "stream=codec_type,codec_name,nb_read_frames,channels,sample_rate",
            "-of", "json", str(path),
        ],
        timeout=30,
    )  # fmt: skip
    return json.loads(stdout)["streams"]


def unused_client() -> httpx.AsyncClient:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError(f"这条路不该下载 {request.url}")

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def own_bucket_downloads(
    internal: httpx.AsyncClient, public: httpx.AsyncClient, fetch_base: str
) -> MediaDownloads:
    return MediaDownloads(
        internal=internal,
        public=public,
        fetch_url=rewriting(OWN_BASE, fetch_base),
        owns=lambda url: url.startswith(f"{OWN_BASE}/"),
    )


async def test_the_silent_video_keeps_the_video_stream_as_is_without_audio(
    tmp_path: Path, sample_videos: dict[str, bytes]
) -> None:
    source = sample_videos["av.mp4"]
    av = tmp_path / "av.mp4"
    av.write_bytes(source)
    split = await split_file(av)
    streams = await streams_of(source, tmp_path, "src.mp4")
    original = [stream for stream in streams if stream["codec_type"] == "video"]
    assert len(streams) == 2 and len(original) == 1
    assert await streams_of(split.video, tmp_path, "out.mp4") == original


async def test_the_audio_track_is_mono_16k_mp3(
    tmp_path: Path, sample_videos: dict[str, bytes]
) -> None:
    source = sample_videos["stereo.mp4"]
    stereo = tmp_path / "stereo.mp4"
    stereo.write_bytes(source)
    streams = await streams_of(source, tmp_path, "src.mp4")
    assert [(s["channels"], s["sample_rate"]) for s in streams if s["codec_type"] == "audio"] == [
        (2, "48000")
    ]
    split = await split_file(stereo)
    assert split.audio is not None
    (audio,) = await streams_of(split.audio, tmp_path, "out.mp3")
    assert (audio["codec_type"], audio["codec_name"], audio["channels"], audio["sample_rate"]) == (
        "audio",
        "mp3",
        1,
        "16000",
    )


async def test_a_video_without_audio_has_no_audio_track(
    tmp_path: Path, sample_videos: dict[str, bytes]
) -> None:
    silent = tmp_path / "silent.mp4"
    silent.write_bytes(sample_videos["silent.mp4"])
    split = await split_file(silent)
    assert split.audio is None and split.video


async def test_a_file_that_is_not_a_video_cannot_be_split(tmp_path: Path) -> None:
    junk = tmp_path / "junk.mp4"
    junk.write_bytes(b"not a video at all")
    with pytest.raises(MediaError):
        await split_file(junk)


async def test_an_own_bucket_address_is_fetched_from_the_bucket(
    sample_videos: dict[str, bytes],
) -> None:
    async with (
        serving({"iclip/agent/ref.mp4": sample_videos["av.mp4"]}) as server,
        httpx.AsyncClient() as internal,
        unused_client() as public,
    ):
        splitter = FfmpegVideoSplitter(own_bucket_downloads(internal, public, server.base_url))
        split = await splitter.split(f"{OWN_BASE}/iclip/agent/ref.mp4")
    assert split.video and split.audio is not None
    assert {delivery.target for delivery in server.deliveries} == {"iclip/agent/ref.mp4"}


async def test_an_outside_address_is_fetched_through_the_public_client(
    sample_videos: dict[str, bytes],
) -> None:
    url = "https://elsewhere.invalid/ref.mp4?sig=1"
    asked: list[str] = []

    def outside(request: httpx.Request) -> httpx.Response:
        asked.append(str(request.url))
        return httpx.Response(200, content=sample_videos["av.mp4"])

    async with (
        unused_client() as internal,
        httpx.AsyncClient(transport=httpx.MockTransport(outside)) as public,
    ):
        splitter = FfmpegVideoSplitter(own_bucket_downloads(internal, public, "http://127.0.0.1:9"))
        split = await splitter.split(url)
    assert asked == [url] and split.video and split.audio is not None
