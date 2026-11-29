from __future__ import annotations

import pytest

from iclip_video.shot_video.shots import ShotSpan, sample_rows


def _ids(rows: tuple[tuple[ShotSpan, ...], ...]) -> list[list[str]]:
    return [[cell.cell_id for cell in row] for row in sample_rows(rows)]


def test_sample_rows_maps_grid_points_per_level_and_rejects_nonpositive_shots() -> None:
    assert _ids(((ShotSpan(shot_id=1, start_ms=0, end_ms=2000),),)) == [["S1-1", "S1-2"]]
    assert _ids(
        (
            (
                ShotSpan(shot_id=1, start_ms=0, end_ms=2000),
                ShotSpan(shot_id=2, start_ms=2000, end_ms=3000),
            ),
        )
    ) == [["S1-1", "S1-2", "S2-1"]]
    assert _ids(
        (
            (
                ShotSpan(shot_id=1, start_ms=0, end_ms=1200),
                ShotSpan(shot_id=2, start_ms=1200, end_ms=1800),
                ShotSpan(shot_id=3, start_ms=1800, end_ms=3000),
            ),
        )
    ) == [["S1-1", "S1-2", "S3-1"]]
    assert _ids(
        (
            (ShotSpan(shot_id=1, start_ms=0, end_ms=1000),),
            (ShotSpan(shot_id=2, start_ms=1000, end_ms=2000),),
        )
    ) == [["S1-1"], ["S2-1"]]

    with pytest.raises(ValueError, match="时长必须为正"):
        sample_rows(((ShotSpan(shot_id=1, start_ms=1000, end_ms=1000),),))
