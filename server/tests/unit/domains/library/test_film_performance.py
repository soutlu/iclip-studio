from __future__ import annotations

import pytest

from iclip.domains.library.models import is_hit, views_multiple


@pytest.mark.parametrize(
    ("views", "earlier_views", "multiple"),
    [
        (10_000, [2_000] * 10, 5.0),
        (10_000, [2_000] * 9, None),
        (10_000, [0] * 6 + [9_000] * 4, None),
        # 取中位数而不是平均数
        (6_000, [1_000] * 5 + [3_000] * 5, 3.0),
        (6_000, [1_000] * 6 + [900_000] * 5, 6.0),
    ],
)
def test_views_multiple(views: int, earlier_views: list[int], multiple: float | None) -> None:
    assert views_multiple(views, earlier_views) == multiple


@pytest.mark.parametrize(
    ("views", "multiple", "hit"),
    [
        (10_000, 5.0, True),
        (10_000, 4.99, False),
        (9_999, 50.0, False),
        (99_999, 4.99, False),
        (500_000, 4.99, False),
        (100_000, None, True),
        (99_999, None, False),
    ],
)
def test_is_hit(views: int, multiple: float | None, hit: bool) -> None:
    assert is_hit(views, multiple) is hit
