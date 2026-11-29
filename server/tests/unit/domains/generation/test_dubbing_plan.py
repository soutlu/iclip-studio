from __future__ import annotations

import pytest

from iclip.domains.generation.dubbing import (
    MAX_REFERENCE_MS,
    MAX_SPEED,
    ReferenceWindow,
    fit_line,
    line_slots,
    reference_window,
)
from iclip.domains.generation.schemas import DubbedLine, DubbingLine


def _lines(*spans: tuple[int, int]) -> list[DubbingLine]:
    return [DubbingLine(start_ms=s, end_ms=e, text="hello") for s, e in spans]


@pytest.mark.parametrize(
    ("lines", "video_ms", "expected"),
    [
        pytest.param(
            _lines((0, 1_000), (20_000, 24_000), (25_000, 29_000), (40_000, 41_000)),
            60_000,
            ReferenceWindow(start_ms=20_000, end_ms=29_000, speech_ms=8_000),
            id="most-speech-trimmed-to-speech",
        ),
        pytest.param(
            _lines((1_000, 4_000), (30_000, 33_000)),
            40_000,
            ReferenceWindow(1_000, 4_000, 3_000),
            id="equal-coverage-takes-earliest",
        ),
        pytest.param(
            _lines((500, 1_500), (2_000, 3_200)),
            4_000,
            ReferenceWindow(500, 3_200, 2_200),
            id="short-video-searched-whole",
        ),
    ],
)
def test_the_reference_is_the_ten_seconds_with_the_most_speech_trimmed_to_the_speech(
    lines: list[DubbingLine], video_ms: int, expected: ReferenceWindow
) -> None:
    assert reference_window(lines, video_ms) == expected


def test_a_long_stretch_of_speech_is_cut_to_ten_seconds() -> None:
    long_w = reference_window(_lines((2_000, 30_000)), 40_000)

    assert (long_w.end_ms - long_w.start_ms, long_w.speech_ms) == (
        MAX_REFERENCE_MS,
        MAX_REFERENCE_MS,
    )
    assert long_w.start_ms >= 2_000 and long_w.end_ms <= 30_000


@pytest.mark.parametrize(
    ("lines", "slots"),
    [
        pytest.param(
            _lines((500, 1_000), (2_000, 2_500), (4_000, 4_800)),
            (1_500, 2_000, 2_000),
            id="up-to-next-line-and-last-to-end",
        ),
        pytest.param(
            [
                DubbingLine(start_ms=500, end_ms=1_000, text="a", slot_end_ms=1_800),
                DubbingLine(start_ms=2_000, end_ms=2_500, text="b", slot_end_ms=9_000),
                DubbingLine(start_ms=4_000, end_ms=4_800, text="c", slot_end_ms=5_000),
            ],
            (1_300, 2_000, 1_000),
            id="slot-end-or-next-line-whichever-earlier",
        ),
    ],
)
def test_each_line_may_run_up_to_the_next_line_and_the_last_to_the_end(
    lines: list[DubbingLine], slots: tuple[int, ...]
) -> None:
    assert line_slots(lines, 6_000) == slots


@pytest.mark.parametrize(
    ("clip_ms", "speed", "trimmed"),
    [
        pytest.param(900, 1.0, False, id="shorter"),
        pytest.param(1_000, 1.0, False, id="exact"),
        pytest.param(1_001, 1.001, False, id="slightly-longer"),
        pytest.param(1_200, 1.2, False, id="sped-up"),
        pytest.param(1_250, MAX_SPEED, False, id="at-cap"),
        pytest.param(1_251, MAX_SPEED, True, id="just-past-cap"),
        pytest.param(3_000, MAX_SPEED, True, id="far-past-cap"),
    ],
)
def test_a_line_is_sped_up_by_the_least_that_fits_and_trimmed_past_the_cap(
    clip_ms: int, speed: float, trimmed: bool
) -> None:
    assert fit_line(3, clip_ms, 1_000) == DubbedLine(index=3, speed=speed, trimmed=trimmed)
