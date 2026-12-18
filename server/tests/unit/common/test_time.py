from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone

import pytest
from pydantic import TypeAdapter, ValidationError

from iclip.common.time import UtcDatetime

ADAPTER = TypeAdapter(UtcDatetime)

NOT_ISO = "时间须为带时区的 ISO 8601 格式，如 2026-12-18T08:30:00Z"
OUT_OF_RANGE = "时间超出范围，换算成 UTC 须在 0001-01-01 至 9999-12-31 之间"

MOMENT = datetime(2026, 12, 18, 8, 30, tzinfo=UTC)


@pytest.mark.parametrize(
    "value",
    [
        "2026-12-18T08:30:00Z",
        "2026-12-18T16:30:00+08:00",
        "2026-12-18T08:30:00.000Z",
        datetime(2026, 12, 18, 16, 30, tzinfo=timezone(timedelta(hours=8))),
    ],
)
def test_accepts_aware_iso_text_and_aware_datetime_as_utc(value: object) -> None:
    parsed = ADAPTER.validate_python(value)
    assert parsed == MOMENT and parsed.tzinfo is UTC


@pytest.mark.parametrize(
    ("value", "message"),
    [
        (20261218, NOT_ISO),
        ("20261218", NOT_ISO),
        ("20261218120000", NOT_ISO),
        ("2026-12-18T08:30:00", NOT_ISO),
        ("2026-12-18", NOT_ISO),
        ("2026-02-30T00:00:00Z", NOT_ISO),
        (datetime(2026, 12, 18, 8, 30), NOT_ISO),
        ("9999-12-31T23:00:00-08:00", OUT_OF_RANGE),
        ("0001-01-01T00:00:00+08:00", OUT_OF_RANGE),
    ],
)
def test_rejects_other_inputs_with_chinese_message(value: object, message: str) -> None:
    with pytest.raises(ValidationError) as caught:
        ADAPTER.validate_python(value)
    assert caught.value.errors()[0]["msg"] == f"Value error, {message}"
