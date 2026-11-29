from __future__ import annotations

import pytest

from tests.unit.config.fixtures import MANIFEST


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in MANIFEST:
        monkeypatch.delenv(name, raising=False)
