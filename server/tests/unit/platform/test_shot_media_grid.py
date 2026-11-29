from __future__ import annotations

from collections.abc import Collection

import pytest

from iclip.platform.shot_media.grid import (
    GrayImage,
    GridError,
    fit_box_to_aspect,
    grid_cell_boxes,
)

Box = tuple[int, int, int, int]


def _img(
    w: int, h: int, *, cols: Collection[int] = (), rows: Collection[int] = (), val: int = 255
) -> GrayImage:
    cs, rs = set(cols), set(rows)
    px = bytes(val if (x in cs or y in rs) else 128 for y in range(h) for x in range(w))
    return GrayImage(width=w, height=h, pixels=px)


def test_detects_offset_gutter_and_trims_outer_border() -> None:
    layout = grid_cell_boxes(
        _img(100, 100, cols={*range(6), *range(44, 48), *range(95, 100)}, rows={*range(48, 52)}),
        rows=2,
        cols=2,
    )
    assert layout.detected and {(x, w) for x, _, w, _ in layout.boxes} == {(6, 38), (48, 47)}


def test_falls_back_to_equal_split_and_says_so() -> None:
    plain = grid_cell_boxes(_img(100, 100), rows=2, cols=2)
    assert not plain.detected and plain.boxes == (
        (0, 0, 50, 50),
        (50, 0, 50, 50),
        (0, 50, 50, 50),
        (50, 50, 50, 50),
    )


def test_one_axis_detected_is_not_detected() -> None:
    one_axis = grid_cell_boxes(_img(100, 100, cols=range(44, 48)), rows=2, cols=2)
    assert (one_axis.detected_x, one_axis.detected_y, one_axis.detected) == (True, False, False)


def test_gutter_outside_search_band_is_ignored() -> None:
    oob = grid_cell_boxes(_img(100, 100, cols=range(28, 32)), rows=1, cols=2)
    assert not oob.detected_x and oob.boxes == ((0, 0, 50, 100), (50, 0, 50, 100))


def test_black_gutter_counts_too() -> None:
    assert grid_cell_boxes(_img(100, 10, cols=range(46, 50), val=0), rows=1, cols=2).detected_x


@pytest.mark.parametrize(
    ("rows", "cols"),
    [
        pytest.param(0, 2, id="zero-rows"),
        pytest.param(2, 0, id="zero-cols"),
        pytest.param(7, 2, id="too-many-rows"),
        pytest.param(2, 7, id="too-many-cols"),
        pytest.param(-1, 2, id="negative-rows"),
    ],
)
def test_grid_side_bounds(rows: int, cols: int) -> None:
    with pytest.raises(GridError):
        grid_cell_boxes(_img(40, 40), rows=rows, cols=cols)


@pytest.mark.parametrize(
    ("box", "aspect", "fitted"),
    [
        pytest.param((0, 0, 101, 100), 1.0, (0, 0, 101, 100), id="within-tolerance-left-alone"),
        pytest.param((10, 20, 200, 100), 1.0, (60, 20, 100, 100), id="shrinks-width-centered"),
        pytest.param((10, 20, 100, 200), 1.0, (10, 70, 100, 100), id="shrinks-height-centered"),
        pytest.param((0, 0, 400, 100), 9 / 16, (172, 0, 56, 100), id="large-drift"),
    ],
)
def test_fit_box_to_aspect_shrinks_centered(box: Box, aspect: float, fitted: Box) -> None:
    assert fit_box_to_aspect(box, aspect) == fitted


@pytest.mark.parametrize(
    "box",
    [
        pytest.param((0, 0, 0, 10), id="zero-width"),
        pytest.param((0, 0, 10, 0), id="zero-height"),
        pytest.param((0, 0, -1, 10), id="negative-width"),
    ],
)
def test_aspect_rejects_empty_box(box: Box) -> None:
    with pytest.raises(GridError, match="尺寸非法"):
        fit_box_to_aspect(box, 1.0)
