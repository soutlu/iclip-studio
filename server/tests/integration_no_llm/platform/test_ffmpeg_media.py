from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest

from iclip.platform.media.audio import (
    MUSIC_LOUDNESS_LUFS,
    extract_speech_audio,
    normalize_music,
)
from iclip.platform.media.codec import HARDWARE_CANDIDATES, SOFTWARE, detect_codec
from iclip.platform.media.errors import MediaError, NoAudioStream
from iclip.platform.media.probe import probe_keyframes
from iclip.platform.media.process import ffmpeg_available
from tests.helpers.media import encodes_here, synthesize_padded_music, synthesize_video

pytestmark = [
    pytest.mark.anyio,
    pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe"),
]


def _streams(path: Path) -> list[dict[str, object]]:
    probe = subprocess.run(
        [
            "ffprobe", "-v", "error", "-show_entries",
            "stream=codec_type,codec_name,channels,sample_rate:format=format_name",
            "-of", "json", str(path),
        ],
        check=True,
        capture_output=True,
    )  # fmt: skip
    return json.loads(probe.stdout)["streams"]


def _loudness(path: Path) -> float:
    run = subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-nostats", "-i", str(path),
            "-af", "ebur128", "-f", "null", "-",
        ],
        check=True,
        capture_output=True,
    )  # fmt: skip
    return float(re.findall(r"I:\s+(-?[\d.]+) LUFS", run.stderr.decode())[-1])


def _edge_volume(path: Path, *, at_end: bool) -> float:
    position = ["-sseof", "-0.05"] if at_end else []
    run = subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-nostats", *position, "-i", str(path),
            "-t", "0.05", "-af", "volumedetect", "-f", "null", "-",
        ],
        check=True,
        capture_output=True,
    )  # fmt: skip
    return float(re.findall(r"mean_volume: (-?[\d.]+) dB", run.stderr.decode())[-1])


@pytest.fixture(scope="module")
def shared_media() -> dict[str, bytes]:
    with TemporaryDirectory(prefix="ffmpeg-media-fixture-") as tmp:
        root = Path(tmp)
        silent_mp4 = root / "silent.mp4"
        synthesize_video(silent_mp4, size="160x120", seconds=1, audio=False)
        keyed_mp4 = root / "keyed.mp4"
        synthesize_video(keyed_mp4, size="160x120", seconds=3, audio=True, keyframes=[0, 0.7, 2.1])
        stereo_mp4 = root / "stereo.mp4"
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y",
                "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10",
                "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
                "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000",
                "-filter_complex", "[1:a][2:a]join=inputs=2:channel_layout=stereo[a]",
                "-map", "0:v", "-map", "[a]", "-c:a", "aac",
                "-t", "2", "-pix_fmt", "yuv420p", str(stereo_mp4),
            ],
            check=True,
            capture_output=True,
        )  # fmt: skip
        sound_m4a = root / "sound.m4a"
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine", "-t", "1", str(sound_m4a)],
            check=True,
            capture_output=True,
        )
        return {
            "silent.mp4": silent_mp4.read_bytes(),
            "keyed.mp4": keyed_mp4.read_bytes(),
            "stereo.mp4": stereo_mp4.read_bytes(),
            "sound.m4a": sound_m4a.read_bytes(),
        }


async def test_codec_detection_and_keyframe_probing(
    tmp_path: Path, shared_media: dict[str, bytes]
) -> None:
    usable = [codec for codec in HARDWARE_CANDIDATES if encodes_here(codec)]
    assert detect_codec() == (usable[0] if usable else SOFTWARE)

    keyed = tmp_path / "keyed.mp4"
    keyed.write_bytes(shared_media["keyed.mp4"])
    assert await probe_keyframes(keyed) == pytest.approx([0, 0.7, 2.1], abs=1e-6)

    audio_only = tmp_path / "sound.m4a"
    audio_only.write_bytes(shared_media["sound.m4a"])
    with pytest.raises(MediaError):
        await probe_keyframes(audio_only)

    broken = tmp_path / "broken.mp4"
    broken.write_bytes(b"not a video")
    with pytest.raises(MediaError, match="ffprobe"):
        await probe_keyframes(broken)


async def test_music_normalization_trims_silence_unifies_loudness_and_rejects_bad_inputs(
    tmp_path: Path, shared_media: dict[str, bytes]
) -> None:
    padded = tmp_path / "padded.wav"
    synthesize_padded_music(padded, lead=1.5, body=3.0, tail=2.0)
    dest = tmp_path / "music.m4a"
    duration_ms = await normalize_music(padded, dest=dest)
    assert abs(duration_ms - 3000) <= 50
    (stream,) = _streams(dest)
    assert (stream["codec_type"], stream["codec_name"]) == ("audio", "aac")
    assert (stream["channels"], stream["sample_rate"]) == (2, "48000")
    assert _edge_volume(dest, at_end=False) > -40 and _edge_volume(dest, at_end=True) > -40
    assert abs(_loudness(dest) - MUSIC_LOUDNESS_LUFS) <= 1.0

    # Loudness equalization across quiet vs loud sources, and unpadded keeps length
    quiet, loud, plain = tmp_path / "quiet.wav", tmp_path / "loud.wav", tmp_path / "plain.wav"
    synthesize_padded_music(quiet, lead=0.5, body=3.0, tail=0.5, volume=0.05)
    synthesize_padded_music(loud, lead=0.5, body=3.0, tail=0.5, volume=0.9)
    synthesize_padded_music(plain, lead=0, body=2.0, tail=0)
    await normalize_music(quiet, dest=tmp_path / "quiet.m4a")
    await normalize_music(loud, dest=tmp_path / "loud.m4a")
    assert abs(_loudness(tmp_path / "quiet.m4a") - _loudness(tmp_path / "loud.m4a")) <= 1.0
    assert abs(await normalize_music(plain, dest=tmp_path / "plain.m4a") - 2000) <= 50

    # All-silence, no-audio video, corrupt file, and missing file all raise MediaError
    silent_wav = tmp_path / "silent.wav"
    synthesize_padded_music(silent_wav, lead=1.0, body=1.0, tail=1.0, volume=0)
    silent_mp4 = tmp_path / "silent.mp4"
    silent_mp4.write_bytes(shared_media["silent.mp4"])
    broken = tmp_path / "broken.wav"
    broken.write_bytes(b"not audio")
    for bad, match in (
        (silent_wav, None),
        (silent_mp4, None),
        (broken, "ffprobe"),
        (tmp_path / "gone.wav", r"gone\.wav"),
    ):
        with pytest.raises(MediaError, match=match):
            await normalize_music(bad, dest=tmp_path / "err.m4a")


async def test_speech_extraction_outputs_mono_16k_mp3_and_classifies_errors(
    tmp_path: Path, shared_media: dict[str, bytes]
) -> None:
    stereo = tmp_path / "stereo.mp4"
    stereo.write_bytes(shared_media["stereo.mp4"])
    assert _streams(stereo)[-1]["channels"] == 2
    dest = tmp_path / "speech.mp3"
    await extract_speech_audio(stereo, dest=dest)
    (stream,) = _streams(dest)
    assert (stream["codec_type"], stream["codec_name"]) == ("audio", "mp3")
    assert (stream["channels"], stream["sample_rate"]) == (1, "16000")

    silent_mp4 = tmp_path / "silent.mp4"
    silent_mp4.write_bytes(shared_media["silent.mp4"])
    no_audio_dest = tmp_path / "none.mp3"
    with pytest.raises(NoAudioStream):
        await extract_speech_audio(silent_mp4, dest=no_audio_dest)
    assert not no_audio_dest.exists()

    broken = tmp_path / "broken.mp4"
    broken.write_bytes(b"not a video")
    with pytest.raises(MediaError, match="ffprobe") as raised:
        await extract_speech_audio(broken, dest=tmp_path / "broken.mp3")
    assert not isinstance(raised.value, NoAudioStream)

    with pytest.raises(MediaError, match=r"gone\.mp4"):
        await extract_speech_audio(tmp_path / "gone.mp4", dest=tmp_path / "gone.mp3")
