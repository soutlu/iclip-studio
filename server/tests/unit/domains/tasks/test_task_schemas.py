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
        {"products": [{"style_no": STYLE_NO, "image_oss_urls": ["file:///etc/passwd"]}]},
        {"products": [{"style_no": STYLE_NO}], "reference_image_oss_urls": {"model": ["https://"]}},
        {"products": [{"style_no": STYLE_NO}], "reference_video_oss_url": "file:///video.mp4"},
        {"products": [{"style_no": "   "}]},
        {"products": [{"style_no": STYLE_NO}, {"style_no": f" {STYLE_NO}"}]},
    ],
)
def test_custom_task_input_validators_reject_invalid_urls_and_style_nos(
    inputs: dict[str, object],
) -> None:
    with pytest.raises(ValidationError):
        TaskCreateIn.model_validate({**BODY, "inputs": inputs})
