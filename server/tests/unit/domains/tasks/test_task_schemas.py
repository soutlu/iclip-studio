from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from pydantic import ValidationError

from iclip.domains.tasks.models import TaskBrand, TaskProduct, task_title
from iclip.domains.tasks.schemas import MAX_URLS, TaskDeliverIn, TaskDraftIn
from tests.helpers.tasks import STYLE_NO, draft_body


def _draft(**overrides: Any) -> TaskDraftIn:
    return TaskDraftIn.model_validate(draft_body(**overrides))


def test_style_numbers_are_trimmed_upper_cased_and_unique_per_color() -> None:
    draft = _draft(products=[{"styleNo": "  demo24001w "}, {"styleNo": "Demo24002W"}])
    assert [product.style_no for product in draft.products] == ["DEMO24001W", "DEMO24002W"]

    two_colors = [{"styleNo": "demo1", "color": "RED"}, {"styleNo": "demo1", "color": "BLACK"}]
    assert len(_draft(products=two_colors).products) == 2
    with pytest.raises(ValidationError, match="不能重复"):
        _draft(products=[{"styleNo": "demo1"}, {"styleNo": " DEMO1"}])
    with pytest.raises(ValidationError, match="不能重复"):
        _draft(products=[*two_colors, {"styleNo": "DEMO1", "color": " red "}])
    with pytest.raises(ValidationError, match="款号不能为空"):
        _draft(products=[{"styleNo": "   "}])
    with pytest.raises(ValidationError, match="最长 64"):
        _draft(products=[{"styleNo": "A" * 65}])
    with pytest.raises(ValidationError):
        _draft(products=[])
    with pytest.raises(ValidationError):
        _draft(products=[{"styleNo": f"S{index}"} for index in range(21)])


@pytest.mark.parametrize(
    "overrides",
    [
        pytest.param({"country": "usa"}, id="country-three-letters"),
        pytest.param({"country": "us"}, id="country-lower"),
        pytest.param({"durationSeconds": 2}, id="duration-short"),
        pytest.param({"durationSeconds": 51}, id="duration-long"),
        pytest.param({"referenceUrls": ["file:///etc/passwd"]}, id="reference-scheme"),
        pytest.param({"referenceUrls": ["https://"]}, id="reference-hostless"),
        pytest.param(
            {"products": [{"styleNo": STYLE_NO, "imageUrls": ["ftp://example.com/a.png"]}]},
            id="product-image-scheme",
        ),
        pytest.param(
            {"referenceUrls": [f"https://example.com/{index}" for index in range(MAX_URLS + 1)]},
            id="too-many-references",
        ),
    ],
)
def test_rejects_out_of_range_fields(overrides: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        _draft(**overrides)


@pytest.mark.parametrize(
    "body",
    [
        pytest.param(
            {
                "video": {
                    "uploadId": str(uuid.uuid4()),
                    "fileName": "成片.mp4",
                    "durationMs": 2**31,
                }
            },
            id="duration-overflow",
        ),
        pytest.param({"deliveryUrl": "https://example.com/v"}, id="link-without-video"),
    ],
)
def test_delivery_rejects_out_of_range_fields(body: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        TaskDeliverIn.model_validate(body)


def _title(at: datetime) -> str:
    product = TaskProduct(
        position=0,
        style_no="SDFA24014W-2",
        color="BLACK",
        image_urls=(),
        brand=TaskBrand(id=2, name="DREAM PAIRS"),
        ct=None,
        cover_url=None,
    )
    return task_title(submitted_at=at, number=10087, first=product, platform="TikTok", country="US")


def test_title_date_crosses_day_and_year_at_utc8_midnight() -> None:
    assert _title(datetime(2026, 3, 31, 15, 59, 59, tzinfo=UTC)).startswith("20260331_")
    assert _title(datetime(2026, 3, 31, 16, 0, tzinfo=UTC)).startswith("20260401_")
    assert _title(datetime(2026, 12, 31, 16, 0, tzinfo=UTC)).startswith("20270101_")
