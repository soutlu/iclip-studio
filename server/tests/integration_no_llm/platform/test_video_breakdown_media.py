from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory

import httpx
import pytest

from iclip.platform.media.codec import SOFTWARE
from iclip.platform.media.errors import MediaError
from iclip.platform.media.fetch import MediaDownloads
from iclip.platform.media.process import ffmpeg_available, run
from iclip.platform.video_breakdown.media import (
    FRAME_MAX_PIXELS,
    FfmpegVideoSampler,
    sample_file,
)
from tests.helpers.fetch_url import rewriting
from tests.helpers.media import BROKEN_DECODE, CODECS, local_codec, synthesize_video
from tests.helpers.media_server import serving

pytestmark = pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe")
OWN_BASE = "https://cdn.test"


@pytest.fixture(scope="module")
def sample_videos() -> dict[str, bytes]:
    with TemporaryDirectory(prefix="breakdown-fixture-") as tmp:
        root = Path(tmp)
        return {
            "av.mp4": synthesize_video(root / "av.mp4", size="320x240", seconds=2, audio=True),
            "silent.mp4": synthesize_video(
                root / "silent.mp4", size="320x240", seconds=1, audio=False
            ),
            "tall.mp4": synthesize_video(
                root / "tall.mp4", size="1080x1920", seconds=1, audio=False
            ),
        }


async def frame_size(frame: bytes, tmp_path: Path) -> tuple[int, int]:
    path = tmp_path / "frame.jpg"
    path.write_bytes(frame)
    stdout = await run(
        [
            "ffprobe", "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=width,height", "-of", "csv=p=0", str(path),
        ],
        timeout=30,
    )  # fmt: skip
    width, height = stdout.decode().strip().split(",")
    return int(width), int(height)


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


@pytest.mark.parametrize("codec_name", list(CODECS))
async def test_two_seconds_give_twenty_frames_and_the_audio_track(
    codec_name: str, tmp_path: Path, sample_videos: dict[str, bytes]
) -> None:
    av = tmp_path / "av.mp4"
    av.write_bytes(sample_videos["av.mp4"])
    sample = await sample_file(av, codec=local_codec(codec_name))
    assert len(sample.frames) == 20 and sample.audio is not None
    assert await frame_size(sample.frames[0], tmp_path) == (320, 240)


async def test_sample_file_silent_scaling_and_broken_decode(
    tmp_path: Path, sample_videos: dict[str, bytes]
) -> None:
    silent = tmp_path / "silent.mp4"
    silent.write_bytes(sample_videos["silent.mp4"])
    silent_sample = await sample_file(silent, codec=SOFTWARE)
    assert len(silent_sample.frames) == 10 and silent_sample.audio is None

    tall = tmp_path / "tall.mp4"
    tall.write_bytes(sample_videos["tall.mp4"])
    tall_sample = await sample_file(tall, codec=SOFTWARE)
    width, height = await frame_size(tall_sample.frames[0], tmp_path)
    assert width * height <= FRAME_MAX_PIXELS and (width, height) == (616, 1096)

    with pytest.raises(MediaError, match="no-such-accel"):
        await sample_file(silent, codec=BROKEN_DECODE)


async def test_sampler_routes_own_vs_external_downloads_and_enforces_max_seconds(
    sample_videos: dict[str, bytes],
) -> None:
    video = sample_videos["av.mp4"]
    async with (
        serving({"iclip/agent/ref.mp4": video}) as server,
        httpx.AsyncClient() as internal,
        unused_client() as public,
    ):
        sampler = FfmpegVideoSampler(
            own_bucket_downloads(internal, public, server.base_url), SOFTWARE
        )
        ok = await sampler.sample_up_to(f"{OWN_BASE}/iclip/agent/ref.mp4", max_seconds=60.0)
        too_long = await sampler.sample_up_to(f"{OWN_BASE}/iclip/agent/ref.mp4", max_seconds=1.0)
    assert ok is not None and len(ok.frames) == 20 and too_long is None
    assert {delivery.target for delivery in server.deliveries} == {"iclip/agent/ref.mp4"}

    url = "https://elsewhere.invalid/ref.mp4?sig=1"
    for max_seconds, sampled in ((60.0, True), (1.0, False)):
        asked: list[str] = []

        def outside(request: httpx.Request, log: list[str] = asked) -> httpx.Response:
            log.append(str(request.url))
            return httpx.Response(200, content=video)

        async with (
            unused_client() as internal,
            httpx.AsyncClient(transport=httpx.MockTransport(outside)) as public,
        ):
            sampler = FfmpegVideoSampler(
                own_bucket_downloads(internal, public, "http://127.0.0.1:9"), SOFTWARE
            )
            sample = await sampler.sample_up_to(url, max_seconds=max_seconds)
        assert asked == [url]
        if sampled:
            assert sample is not None and len(sample.frames) == 20 and sample.audio is not None
        else:
            assert sample is None
