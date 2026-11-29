from __future__ import annotations

import pytest
from pydantic import ValidationError

from iclip.domains.tasks.schemas import TaskCreateIn
from tests.helpers.tasks import STYLE_NO, make_inputs

BODY: dict[str, object] = {
    "title": "秋冬新品短视频",
    "inputs": make_inputs().model_dump(),
}


@pytest.mark.parametrize(
    "inputs",
    [
        pytest.param(
            {"products": [{"style_no": STYLE_NO, "image_oss_urls": ["file:///etc/passwd"]}]},
            id="file-scheme-product-image",
        ),
        pytest.param(
            {
                "products": [{"style_no": STYLE_NO}],
                "reference_image_oss_urls": {"model": ["https://"]},
            },
            id="hostless-reference-image",
        ),
        pytest.param(
            {"products": [{"style_no": STYLE_NO}], "reference_video_oss_url": "file:///video.mp4"},
            id="file-scheme-reference-video",
        ),
        pytest.param({"products": [{"style_no": "   "}]}, id="blank-style-no"),
        pytest.param(
            {"products": [{"style_no": STYLE_NO}, {"style_no": f" {STYLE_NO}"}]},
            id="duplicate-style-no-after-trim",
        ),
    ],
)
def test_custom_task_input_validators_reject_invalid_urls_and_style_nos(
    inputs: dict[str, object],
) -> None:
    with pytest.raises(ValidationError):
        TaskCreateIn.model_validate({**BODY, "inputs": inputs})
