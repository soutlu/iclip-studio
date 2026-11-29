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


def test_a_passing_candidate_stops_the_search() -> None:
    first_ok = FakeFfmpeg()
    assert detect_codec(run=first_ok) is VIDEOTOOLBOX and not any(
        "h264_nvenc" in c for c in first_ok.ran
    )


def test_the_first_candidate_that_passes_is_chosen() -> None:
    with capture_logs() as logs:
        assert detect_codec(run=FakeFfmpeg(broken=frozenset({VIDEOTOOLBOX.name}))) is NVENC
    rej = [log for log in logs if log["event"] == "硬件编解码不可用"]
    assert [log["codec"] for log in rej] == [VIDEOTOOLBOX.name] and "videotoolbox 起不来" in rej[0][
        "reason"
    ]


def test_when_every_candidate_fails_software_is_used_with_a_warning() -> None:
    with capture_logs() as logs:
        assert (
            detect_codec(run=FakeFfmpeg(broken=frozenset({VIDEOTOOLBOX.name, NVENC.name})))
            is SOFTWARE
        )
    assert [log["log_level"] for log in logs] == ["info", "info", "warning"] and logs[-1][
        "tried"
    ] == [VIDEOTOOLBOX.name, NVENC.name]


def test_a_candidate_that_cannot_decode_its_own_output_is_rejected() -> None:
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


@pytest.mark.parametrize(
    "err",
    [
        pytest.param(FileNotFoundError("ffmpeg"), id="missing"),
        pytest.param(subprocess.TimeoutExpired("ffmpeg", 30), id="timeout"),
    ],
)
def test_a_command_that_cannot_run_rejects_the_candidate_instead_of_crashing(
    err: Exception,
) -> None:
    def boom(_args: Sequence[str]) -> subprocess.CompletedProcess[bytes]:
        raise err

    assert detect_codec(run=boom) is SOFTWARE


async def test_a_missing_binary_fails_with_a_media_error_naming_it() -> None:
    with pytest.raises(MediaError, match="/nonexistent/ffmpeg"):
        await run_media_process(["/nonexistent/ffmpeg", "-version"], timeout=5.0)


@pytest.mark.parametrize(
    "url",
    [pytest.param("file:///etc/passwd", id="file-scheme"), pytest.param("http://", id="no-host")],
)
async def test_probing_a_duration_refuses_a_non_http_address(url: str) -> None:
    with pytest.raises(MediaError):
        await probe_remote_duration_ms(url)
