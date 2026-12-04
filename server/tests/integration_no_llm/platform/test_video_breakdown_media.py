from __future__ import annotations

import json
import subprocess
from itertools import pairwise
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import httpx
import pytest

from iclip.platform.media.codec import SOFTWARE, MediaCodec
from iclip.platform.media.errors import MediaError
from iclip.platform.media.fetch import MediaDownloads
from iclip.platform.media.probe import probe_duration_ms
from iclip.platform.media.process import ffmpeg_available, run
from iclip.platform.video_breakdown.media import FfmpegVideoSplitter, split_file
from iclip.platform.video_breakdown.ports import SplitVideo
from tests.helpers.fetch_url import rewriting
from tests.helpers.media import BROKEN_DECODE, CODECS, local_codec, synthesize_video
from tests.helpers.media_server import serving

pytestmark = pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe")
OWN_BASE = "https://cdn.test"

BROKEN_ENCODE = MediaCodec(
    name="broken-encode",
    hardware=False,
    decode=SOFTWARE.decode,
    encode=("-c:v", "no-such-encoder"),
    concurrency=1,
)


@pytest.fixture(scope="module")
def sample_videos() -> dict[str, bytes]:
    with TemporaryDirectory(prefix="breakdown-fixture-") as tmp:
        root = Path(tmp)
        av = synthesize_video(root / "av.mp4", size="320x240", seconds=2, audio=True, rate=25)
        # 合成的音轨本来就是单声道，另做一份立体声的才看得出拆出来的音轨被混成了单声道。
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y", "-i", str(root / "av.mp4"),
                "-c:v", "copy", "-ac", "2", "-c:a", "aac", str(root / "stereo.mp4"),
            ],
            check=True,
            capture_output=True,
        )  # fmt: skip
        # 帧间隔交替 0.06 / 0.14 秒的变帧率素材；毫秒时基才保得住这些时间戳。
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10",
                "-t", "2", "-vf", "settb=1/1000,setpts='(N/10-mod(N,2)*0.04)/TB'",
                "-fps_mode", "passthrough", "-enc_time_base:v", "1/1000",
                "-video_track_timescale", "1000", "-pix_fmt", "yuv420p", str(root / "vfr.mp4"),
            ],
            check=True,
            capture_output=True,
        )  # fmt: skip
        # 音轨和视频轨各自晚 1 秒入场的素材：拆成两个独立文件后仍要对齐容器 0 秒原点。
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y",
                "-f", "lavfi", "-i", "color=c=black:s=320x240:r=25:d=2",
                "-itsoffset", "1.0", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                str(root / "late-audio.mp4"),
            ],
            check=True,
            capture_output=True,
        )  # fmt: skip
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y",
                "-itsoffset", "1.0", "-f", "lavfi", "-i", "color=c=red:s=320x240:r=25:d=1",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                str(root / "late-video.mp4"),
            ],
            check=True,
            capture_output=True,
        )  # fmt: skip
        return {
            "av.mp4": av,
            "stereo.mp4": (root / "stereo.mp4").read_bytes(),
            "vfr.mp4": (root / "vfr.mp4").read_bytes(),
            "late-audio.mp4": (root / "late-audio.mp4").read_bytes(),
            "late-video.mp4": (root / "late-video.mp4").read_bytes(),
            "silent.mp4": synthesize_video(
                root / "silent.mp4", size="320x240", seconds=1, audio=False
            ),
            "tall.mp4": synthesize_video(
                root / "tall.mp4", size="720x1280", seconds=1, audio=False
            ),
        }


async def streams_of(content: bytes, tmp_path: Path, name: str) -> list[dict[str, Any]]:
    path = tmp_path / name
    path.write_bytes(content)
    stdout = await run(
        [
            "ffprobe", "-v", "error", "-show_entries",
            "stream=codec_type,codec_name,channels,sample_rate,width,height",
            "-of", "json", str(path),
        ],
        timeout=30,
    )  # fmt: skip
    return json.loads(stdout)["streams"]


async def frame_times(content: bytes, tmp_path: Path, name: str) -> list[float]:
    path = tmp_path / name
    path.write_bytes(content)
    stdout = await run(
        [
            "ffprobe", "-v", "error", "-select_streams", "v:0",
            "-show_entries", "frame=pts_time", "-of", "json", str(path),
        ],
        timeout=30,
    )  # fmt: skip
    return [float(frame["pts_time"]) for frame in json.loads(stdout)["frames"]]


def intervals(times: list[float]) -> set[float]:
    return {round(later - earlier, 2) for earlier, later in pairwise(times)}


async def split_sample(
    sample_videos: dict[str, bytes], tmp_path: Path, name: str, codec: MediaCodec = SOFTWARE
) -> SplitVideo:
    source = tmp_path / name
    source.write_bytes(sample_videos[name])
    return await split_file(source, codec=codec)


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
async def test_the_silent_video_is_a_single_video_stream_at_a_constant_ten_fps(
    codec_name: str, tmp_path: Path, sample_videos: dict[str, bytes]
) -> None:
    split = await split_sample(sample_videos, tmp_path, "av.mp4", local_codec(codec_name))
    streams = await streams_of(split.video, tmp_path, "out.mp4")
    assert [stream["codec_type"] for stream in streams] == ["video"]
    times = await frame_times(split.video, tmp_path, "out.mp4")
    # 源片 25fps、2 秒，10fps 下应正好 20 帧，第 k 帧在 k/10 秒。
    assert times == pytest.approx([k / 10 for k in range(20)], abs=0.002)


async def test_a_variable_frame_rate_source_comes_out_at_one_frame_every_tenth_of_a_second(
    tmp_path: Path, sample_videos: dict[str, bytes]
) -> None:
    source_times = await frame_times(sample_videos["vfr.mp4"], tmp_path, "src.mp4")
    assert len(intervals(source_times)) > 1
    split = await split_sample(sample_videos, tmp_path, "vfr.mp4")
    times = await frame_times(split.video, tmp_path, "out.mp4")
    assert intervals(times) == {0.1}
    # 时间轴没被拉伸或压缩：首尾仍落在原片的首尾。
    assert (times[0], times[-1]) == pytest.approx((source_times[0], source_times[-1]), abs=0.1)


async def test_a_source_over_the_pixel_limit_is_scaled_down_onto_the_32_pixel_grid(
    tmp_path: Path, sample_videos: dict[str, bytes]
) -> None:
    split = await split_sample(sample_videos, tmp_path, "tall.mp4")
    (video,) = await streams_of(split.video, tmp_path, "out.mp4")
    # 720×1280 按 655360 的面积上限缩到约 607×1079，各边再向下取 32 的倍数。
    assert (video["width"], video["height"]) == (576, 1056)


async def test_a_source_within_the_pixel_limit_keeps_its_size(
    tmp_path: Path, sample_videos: dict[str, bytes]
) -> None:
    split = await split_sample(sample_videos, tmp_path, "av.mp4")
    (video,) = await streams_of(split.video, tmp_path, "out.mp4")
    assert (video["width"], video["height"]) == (320, 240)


@pytest.mark.parametrize(
    ("codec", "bad_value"),
    [(BROKEN_DECODE, "no-such-accel"), (BROKEN_ENCODE, "no-such-encoder")],
    ids=["decode", "encode"],
)
async def test_the_injected_codec_is_used(
    codec: MediaCodec, bad_value: str, tmp_path: Path, sample_videos: dict[str, bytes]
) -> None:
    with pytest.raises(MediaError, match=bad_value):
        await split_sample(sample_videos, tmp_path, "silent.mp4", codec)


async def test_the_audio_track_is_mono_16k_mp3(
    tmp_path: Path, sample_videos: dict[str, bytes]
) -> None:
    streams = await streams_of(sample_videos["stereo.mp4"], tmp_path, "src.mp4")
    assert [(s["channels"], s["sample_rate"]) for s in streams if s["codec_type"] == "audio"] == [
        (2, "48000")
    ]
    split = await split_sample(sample_videos, tmp_path, "stereo.mp4")
    assert split.audio is not None
    (audio,) = await streams_of(split.audio, tmp_path, "out.mp3")
    assert (audio["codec_type"], audio["codec_name"], audio["channels"], audio["sample_rate"]) == (
        "audio",
        "mp3",
        1,
        "16000",
    )


async def test_late_starting_video_or_audio_streams_stay_aligned_to_time_zero(
    tmp_path: Path, sample_videos: dict[str, bytes]
) -> None:
    for index, name in enumerate(("late-audio.mp4", "late-video.mp4")):
        split = await split_sample(sample_videos, tmp_path, name)
        assert split.audio is not None
        times = await frame_times(split.video, tmp_path, f"v-{index}.mp4")
        assert times == pytest.approx([k / 10 for k in range(20)], abs=0.002)
        audio_path = tmp_path / f"a-{index}.mp3"
        audio_path.write_bytes(split.audio)
        assert await probe_duration_ms(audio_path) == pytest.approx(2000, abs=80)


async def test_a_video_without_audio_has_no_audio_track(
    tmp_path: Path, sample_videos: dict[str, bytes]
) -> None:
    split = await split_sample(sample_videos, tmp_path, "silent.mp4")
    assert split.audio is None and split.video


async def test_a_file_that_is_not_a_video_cannot_be_split(tmp_path: Path) -> None:
    junk = tmp_path / "junk.mp4"
    junk.write_bytes(b"not a video at all")
    with pytest.raises(MediaError):
        await split_file(junk, codec=SOFTWARE)


async def test_an_own_bucket_address_is_fetched_from_the_bucket(
    sample_videos: dict[str, bytes],
) -> None:
    async with (
        serving({"iclip/agent/ref.mp4": sample_videos["av.mp4"]}) as server,
        httpx.AsyncClient() as internal,
        unused_client() as public,
    ):
        splitter = FfmpegVideoSplitter(
            own_bucket_downloads(internal, public, server.base_url), SOFTWARE
        )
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
        splitter = FfmpegVideoSplitter(
            own_bucket_downloads(internal, public, "http://127.0.0.1:9"), SOFTWARE
        )
        split = await splitter.split(url)
    assert asked == [url] and split.video and split.audio is not None
