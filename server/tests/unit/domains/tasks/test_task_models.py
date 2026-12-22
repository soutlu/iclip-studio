from __future__ import annotations

import pytest

from iclip.domains.tasks.models import delivery_file_name

TITLE = "20261216_DREAM PAIRS_SDFA24014W-2_TikTok_10087_US"


@pytest.mark.parametrize(
    ("version", "original", "expected"),
    [
        pytest.param(3, "a.final.Mp4", f"{TITLE}_V3.mp4", id="last-dot-wins"),
        pytest.param(12, "no-extension", f"{TITLE}_V12", id="no-dot"),
        pytest.param(1, ".mp4", f"{TITLE}_V1", id="leading-dot-only"),
        pytest.param(1, "trailing.", f"{TITLE}_V1", id="trailing-dot"),
    ],
)
def test_delivery_file_name_carries_the_version(version: int, original: str, expected: str) -> None:
    assert delivery_file_name(TITLE, version, original) == expected
