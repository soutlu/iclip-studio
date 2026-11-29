from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from iclip.platform.media.codec import HARDWARE_CANDIDATES, SOFTWARE, detect_codec
from iclip.platform.media.errors import MediaError
from iclip.platform.media.probe import probe_keyframes
from iclip.platform.media.process import ffmpeg_available
from tests.helpers.media import encodes_here, synthesize_video

pytestmark = pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe")


def test_the_probe_picks_the_first_hardware_this_machine_can_encode_with() -> None:
    usable = [codec for codec in HARDWARE_CANDIDATES if encodes_here(codec)]

    assert detect_codec() == (usable[0] if usable else SOFTWARE)


@pytest.mark.anyio
async def test_reads_the_keyframes_a_video_was_encoded_with(tmp_path: Path) -> None:
    path = tmp_path / "keyed.mp4"
    synthesize_video(path, size="160x120", seconds=3, audio=True, keyframes=[0, 0.7, 2.1])

    assert await probe_keyframes(path) == pytest.approx([0, 0.7, 2.1], abs=1e-6)


@pytest.mark.anyio
async def test_a_file_without_a_video_stream_is_a_media_error(tmp_path: Path) -> None:
    path = tmp_path / "sound.m4a"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine", "-t", "1", str(path)],
        check=True,
        capture_output=True,
    )

    with pytest.raises(MediaError):
        await probe_keyframes(path)


@pytest.mark.anyio
async def test_a_file_that_is_not_media_is_a_media_error(tmp_path: Path) -> None:
    path = tmp_path / "broken.mp4"
    path.write_bytes(b"not a video")

    with pytest.raises(MediaError, match="ffprobe"):
        await probe_keyframes(path)
