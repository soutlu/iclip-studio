from __future__ import annotations

import subprocess
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path

import pytest
from structlog.testing import capture_logs

from iclip.platform.media.codec import (
    HARDWARE_CANDIDATES,
    NVENC,
    SOFTWARE,
    VIDEOTOOLBOX,
    MediaCodec,
    detect_codec,
)
from iclip.platform.media.errors import MediaError
from iclip.platform.media.probe import probe_remote_duration_ms
from iclip.platform.media.process import run as run_media_process


@dataclass
class FakeFfmpeg:
    broken: frozenset[str] = frozenset()
    ran: list[list[str]] = field(default_factory=list)

    def __call__(self, args: Sequence[str]) -> subprocess.CompletedProcess[bytes]:
        cmd = list(args)
        self.ran.append(cmd)
        codec = _codec_of(cmd)
        if codec in self.broken:
            return subprocess.CompletedProcess(cmd, 1, b"", f"{codec} 起不来".encode())
        return subprocess.CompletedProcess(cmd, 0, b"", b"")


def _codec_of(cmd: Sequence[str]) -> str:
    if "-c:v" in cmd:
        enc = cmd[cmd.index("-c:v") + 1]
        return next(c.name for c in (*HARDWARE_CANDIDATES, SOFTWARE) if enc in c.encode)
    return Path(cmd[cmd.index("-i") + 1]).stem


async def test_detect_codec_selection_fallback_and_process_probe_guards() -> None:
    first_ok = FakeFfmpeg()
    assert detect_codec(run=first_ok) is VIDEOTOOLBOX and not any(
        "h264_nvenc" in c for c in first_ok.ran
    )

    with capture_logs() as logs:
        assert detect_codec(run=FakeFfmpeg(broken=frozenset({VIDEOTOOLBOX.name}))) is NVENC
    rej = [log for log in logs if log["event"] == "硬件编解码不可用"]
    assert [log["codec"] for log in rej] == [VIDEOTOOLBOX.name] and "videotoolbox 起不来" in rej[0][
        "reason"
    ]

    with capture_logs() as logs:
        assert (
            detect_codec(run=FakeFfmpeg(broken=frozenset({VIDEOTOOLBOX.name, NVENC.name})))
            is SOFTWARE
        )
    assert [log["log_level"] for log in logs] == ["info", "info", "warning"] and logs[-1][
        "tried"
    ] == [VIDEOTOOLBOX.name, NVENC.name]

    fake = FakeFfmpeg()
    bad_dec = MediaCodec(
        name="no-decode",
        hardware=True,
        decode=("-hwaccel", "none-here"),
        encode=VIDEOTOOLBOX.encode,
        concurrency=4,
    )

    def fail_decode(args: Sequence[str]) -> subprocess.CompletedProcess[bytes]:
        return (
            subprocess.CompletedProcess(list(args), 1, b"", b"Device creation failed")
            if "-hwaccel" in args
            else fake(args)
        )

    with capture_logs() as logs:
        assert detect_codec([bad_dec], run=fail_decode) is SOFTWARE
    rej = [log for log in logs if log["event"] == "硬件编解码不可用"]
    assert (
        [log["codec"] for log in rej] == ["no-decode"]
        and "解码" in rej[0]["reason"]
        and "Device creation failed" in rej[0]["reason"]
    )

    for err in (FileNotFoundError("ffmpeg"), subprocess.TimeoutExpired("ffmpeg", 30)):

        def boom(_args: Sequence[str], e: Exception = err) -> subprocess.CompletedProcess[bytes]:
            raise e

        assert detect_codec(run=boom) is SOFTWARE

    with pytest.raises(MediaError, match="/nonexistent/ffmpeg"):
        await run_media_process(["/nonexistent/ffmpeg", "-version"], timeout=5.0)
    for url in ("file:///etc/passwd", "http://"):
        with pytest.raises(MediaError):
            await probe_remote_duration_ms(url)
