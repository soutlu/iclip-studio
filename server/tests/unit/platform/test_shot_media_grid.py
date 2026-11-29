from __future__ import annotations

from collections.abc import Collection

import pytest

from iclip.platform.shot_media.grid import (
    GrayImage,
    GridError,
    fit_box_to_aspect,
    grid_cell_boxes,
)


def _img(
    w: int, h: int, *, cols: Collection[int] = (), rows: Collection[int] = (), val: int = 255
) -> GrayImage:
    cs, rs = set(cols), set(rows)
    px = bytes(val if (x in cs or y in rs) else 128 for y in range(h) for x in range(w))
    return GrayImage(width=w, height=h, pixels=px)


def test_grid_cell_boxes_and_aspect_fitting() -> None:
    layout = grid_cell_boxes(
        _img(100, 100, cols={*range(6), *range(44, 48), *range(95, 100)}, rows={*range(48, 52)}),
        rows=2,
        cols=2,
    )
    assert layout.detected and {(x, w) for x, _, w, _ in layout.boxes} == {(6, 38), (48, 47)}

    plain = grid_cell_boxes(_img(100, 100), rows=2, cols=2)
    assert not plain.detected and plain.boxes == (
        (0, 0, 50, 50),
        (50, 0, 50, 50),
        (0, 50, 50, 50),
        (50, 50, 50, 50),
    )

    one_axis = grid_cell_boxes(_img(100, 100, cols=range(44, 48)), rows=2, cols=2)
    assert (one_axis.detected_x, one_axis.detected_y, one_axis.detected) == (True, False, False)

    oob = grid_cell_boxes(_img(100, 100, cols=range(28, 32)), rows=1, cols=2)
    assert not oob.detected_x and oob.boxes == ((0, 0, 50, 100), (50, 0, 50, 100))
    assert grid_cell_boxes(_img(100, 10, cols=range(46, 50), val=0), rows=1, cols=2).detected_x

    for r, c in ((0, 2), (2, 0), (7, 2), (2, 7), (-1, 2)):
        with pytest.raises(GridError):
            grid_cell_boxes(_img(40, 40), rows=r, cols=c)

    assert fit_box_to_aspect((0, 0, 101, 100), 1.0) == (0, 0, 101, 100)
    assert fit_box_to_aspect((10, 20, 200, 100), 1.0) == (60, 20, 100, 100)
    assert fit_box_to_aspect((10, 20, 100, 200), 1.0) == (10, 70, 100, 100)
    assert fit_box_to_aspect((0, 0, 400, 100), 9 / 16) == (172, 0, 56, 100)
    for bad in ((0, 0, 0, 10), (0, 0, 10, 0), (0, 0, -1, 10)):
        with pytest.raises(GridError, match="尺寸非法"):
            fit_box_to_aspect(bad, 1.0)
