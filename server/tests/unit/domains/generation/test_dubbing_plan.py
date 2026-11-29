from __future__ import annotations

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


def test_reference_window_line_slots_and_speed_fitting() -> None:
    assert reference_window(
        _lines((0, 1_000), (20_000, 24_000), (25_000, 29_000), (40_000, 41_000)), 60_000
    ) == ReferenceWindow(start_ms=20_000, end_ms=29_000, speech_ms=8_000)
    long_w = reference_window(_lines((2_000, 30_000)), 40_000)
    assert (long_w.end_ms - long_w.start_ms, long_w.speech_ms) == (
        MAX_REFERENCE_MS,
        MAX_REFERENCE_MS,
    )
    assert long_w.start_ms >= 2_000 and long_w.end_ms <= 30_000
    assert reference_window(_lines((1_000, 4_000), (30_000, 33_000)), 40_000) == ReferenceWindow(
        1_000, 4_000, 3_000
    )
    assert reference_window(_lines((500, 1_500), (2_000, 3_200)), 4_000) == ReferenceWindow(
        500, 3_200, 2_200
    )

    assert line_slots(_lines((500, 1_000), (2_000, 2_500), (4_000, 4_800)), 6_000) == (
        1_500,
        2_000,
        2_000,
    )
    capped = [
        DubbingLine(start_ms=500, end_ms=1_000, text="a", slot_end_ms=1_800),
        DubbingLine(start_ms=2_000, end_ms=2_500, text="b", slot_end_ms=9_000),
        DubbingLine(start_ms=4_000, end_ms=4_800, text="c", slot_end_ms=5_000),
    ]
    assert line_slots(capped, 6_000) == (1_300, 2_000, 1_000)

    for clip_ms, speed, trimmed in (
        (900, 1.0, False),
        (1_000, 1.0, False),
        (1_001, 1.001, False),
        (1_200, 1.2, False),
        (1_250, MAX_SPEED, False),
        (1_251, MAX_SPEED, True),
        (3_000, MAX_SPEED, True),
    ):
        assert fit_line(3, clip_ms, 1_000) == DubbedLine(index=3, speed=speed, trimmed=trimmed)
