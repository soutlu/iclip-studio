from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from pydantic import ValidationError

from iclip.domains.tasks.models import TaskBrand, TaskProduct, task_title
from iclip.domains.tasks.schemas import (
    MAX_DELIVERY_VIDEOS,
    MAX_FILE_NAME_CHARS,
    MAX_URLS,
    TaskCreateIn,
    TaskDeliverIn,
    TaskDraftIn,
    TaskImagesIn,
)
from tests.helpers.tasks import STYLE_NO, draft_body


def _draft(**overrides: Any) -> TaskDraftIn:
    return TaskDraftIn.model_validate(draft_body(**overrides))


def test_style_numbers_are_trimmed_upper_cased_and_unique() -> None:
    draft = _draft(products=[{"styleNo": "  demo24001w "}, {"styleNo": "Demo24002W"}])
    assert [product.style_no for product in draft.products] == ["DEMO24001W", "DEMO24002W"]

    with pytest.raises(ValidationError, match="不能重复"):
        _draft(products=[{"styleNo": "demo1"}, {"styleNo": " DEMO1"}])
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
        pytest.param({"products": [{"styleNo": STYLE_NO, "color": "C" * 51}]}, id="color"),
        pytest.param({"description": "字" * 4001}, id="description"),
        pytest.param({"country": "usa"}, id="country-three-letters"),
        pytest.param({"country": "us"}, id="country-lower"),
        pytest.param({"durationSeconds": 2}, id="duration-short"),
        pytest.param({"durationSeconds": 51}, id="duration-long"),
        pytest.param({"platform": "P" * 61}, id="platform"),
        pytest.param({"deliveryType": "movie"}, id="delivery-type"),
        pytest.param({"productionMethod": "manual"}, id="production-method"),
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


def test_defaults_and_normalization() -> None:
    draft = TaskDraftIn.model_validate(
        {
            "products": [{"styleNo": STYLE_NO}],
            "deliveryType": "remix",
            "productionMethod": "live",
            "platform": "   ",
            "description": "  说明  ",
            "referenceUrls": [" https://example.com/a ", "https://example.com/a"],
        }
    )
    assert (draft.country, draft.platform, draft.deadline, draft.description) == (
        "US",
        None,
        None,
        "说明",
    )
    assert draft.products[0].color == ""
    assert draft.reference_urls == ["https://example.com/a"]


def test_image_lists_dedupe_before_counting() -> None:
    repeated = ["https://example.com/a.png"] * (MAX_URLS + 4)
    assert TaskImagesIn(image_urls=repeated).image_urls == ["https://example.com/a.png"]
    assert TaskImagesIn(image_urls=[]).image_urls == []
    with pytest.raises(ValidationError, match="最多 16"):
        TaskImagesIn(image_urls=[f"https://example.com/{index}.png" for index in range(17)])


def test_create_requires_client_id_and_forbids_unknown_fields() -> None:
    with pytest.raises(ValidationError):
        TaskCreateIn.model_validate(draft_body())
    created = TaskCreateIn.model_validate({"id": str(uuid.uuid4()), **draft_body()})
    assert (created.submit, created.user_name) == (False, None)
    with pytest.raises(ValidationError):
        TaskCreateIn.model_validate({"id": str(uuid.uuid4()), "title": "x", **draft_body()})


def _video(**overrides: Any) -> dict[str, Any]:
    return {"uploadId": str(uuid.uuid4()), "fileName": "成片.mp4", **overrides}


def test_delivery_takes_videos_a_link_or_both() -> None:
    both = TaskDeliverIn.model_validate(
        {"videos": [_video(fileName="  成片.mp4 ")], "deliveryUrl": " https://example.com/v "}
    )
    assert (both.videos[0].file_name, both.delivery_url) == ("成片.mp4", "https://example.com/v")
    blank_link = TaskDeliverIn.model_validate({"videos": [_video()], "deliveryUrl": "  "})
    assert blank_link.delivery_url is None
    link_only = TaskDeliverIn.model_validate({"deliveryUrl": "https://example.com/v"})
    assert link_only.videos == []
    with pytest.raises(ValidationError, match="请上传视频或填写交付链接"):
        TaskDeliverIn.model_validate({"videos": [], "deliveryUrl": ""})


@pytest.mark.parametrize(
    "body",
    [
        pytest.param(
            {"videos": [_video() for _ in range(MAX_DELIVERY_VIDEOS + 1)]}, id="too-many-videos"
        ),
        pytest.param({"videos": [_video(fileName="   ")]}, id="blank-file-name"),
        pytest.param(
            {"videos": [_video(fileName="a" * (MAX_FILE_NAME_CHARS + 1))]}, id="long-file-name"
        ),
        pytest.param({"videos": [_video(durationMs=-1)]}, id="negative-duration"),
        pytest.param({"videos": [_video(durationMs=2**31)]}, id="duration-overflow"),
        pytest.param({"deliveryUrl": "ftp://example.com/v"}, id="link-scheme"),
    ],
)
def test_delivery_rejects_out_of_range_fields(body: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        TaskDeliverIn.model_validate(body)


def test_delivery_rejects_the_same_upload_twice() -> None:
    upload_id = str(uuid.uuid4())
    with pytest.raises(ValidationError, match="不能重复"):
        TaskDeliverIn.model_validate(
            {"videos": [_video(uploadId=upload_id), _video(uploadId=upload_id)]}
        )


def _product(style_no: str = "SDFA24014W-2", brand: str | None = "DREAM PAIRS") -> TaskProduct:
    return TaskProduct(
        position=0,
        style_no=style_no,
        color="BLACK",
        image_urls=(),
        brand=None if brand is None else TaskBrand(id=2, name=brand),
        ct=None,
        cover_url=None,
    )


def _title(at: datetime, **overrides: Any) -> str:
    fields: dict[str, Any] = {
        "number": 10087,
        "first": _product(),
        "platform": "TikTok",
        "country": "US",
    }
    fields.update(overrides)
    return task_title(submitted_at=at, **fields)


def test_title_uses_full_brand_name_and_beijing_date() -> None:
    assert (
        _title(datetime(2026, 12, 16, 3, 0, tzinfo=UTC))
        == "20261216-Q4-DREAM PAIRS-SDFA24014W-2-TikTok-10087-US"
    )
    # 北京时间已是次日
    assert _title(datetime(2026, 12, 16, 16, 30, tzinfo=UTC)).startswith("20261217-Q4-")


def test_title_quarter_boundaries_follow_beijing_time() -> None:
    assert _title(datetime(2026, 3, 31, 15, 59, tzinfo=UTC)).startswith("20260331-Q1-")
    assert _title(datetime(2026, 3, 31, 16, 0, tzinfo=UTC)).startswith("20260401-Q2-")
    assert _title(datetime(2026, 12, 31, 16, 0, tzinfo=UTC)).startswith("20270101-Q1-")


def test_title_skips_empty_segments() -> None:
    at = datetime(2026, 7, 1, 4, 0, tzinfo=UTC)
    assert (
        _title(at, first=_product(brand=None), platform=None) == "20260701-Q3-SDFA24014W-2-10087-US"
    )
