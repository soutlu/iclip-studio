from __future__ import annotations

import json
import logging
import traceback
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from structlog.testing import capture_logs

from iclip.domains.feedback.feishu import (
    OPEN_API_URL,
    FeishuApp,
    FeishuFailure,
    FeishuWebhook,
    feedback_card,
    sign,
)
from iclip.domains.feedback.models import MAX_IMAGES, Feedback, FeedbackContent, FeedbackTag

WEBHOOK_URL = "https://open.feishu.example/hook/test-token"
SECRET = "test-secret"
APP_ID = "test-app-id"
APP_SECRET = "test-app-secret"
TOKEN = "test-tenant-token"
TOKEN_URL = f"{OPEN_API_URL}/auth/v3/tenant_access_token/internal"
IMAGE_URL = f"{OPEN_API_URL}/im/v1/images"
CONVERSATION_ID = uuid.UUID("0b8c7f7e-3c1a-4a51-9d0f-5f3a2e6b9c10")


def feedback(
    *tags: FeedbackTag,
    comment: str | None = None,
    error: str | None = None,
    images: tuple[str, ...] = (),
    updated_at: datetime = datetime(2026, 12, 17, 16, 5, 59, tzinfo=UTC),
) -> Feedback:
    return Feedback(
        id=uuid.uuid4(),
        conversation_id=CONVERSATION_ID,
        prompt_id="prompt-1",
        turn=3,
        user_id=uuid.uuid4(),
        content=FeedbackContent(tags=tags, comment=comment, images=images),
        error=error,
        created_at=updated_at,
        updated_at=updated_at,
    )


def texts(card: dict[str, object]) -> list[str]:
    elements = card["elements"]
    assert isinstance(elements, list)
    return [element["text"]["content"] for element in elements if element["tag"] == "div"]


def test_sign_follows_the_documented_algorithm() -> None:
    # 按飞书文档的 Python 示例算出的值
    assert sign("1599360473", SECRET) == "wSds2BzzFIIGf/WrhUO+NI1q/9j+FRJd3JNHKAq0NZY="


def test_card_lists_reporter_task_tags_comment_and_error_as_plain_text() -> None:
    card = feedback_card(
        feedback(
            "misunderstood",
            "storyboard",
            comment="@所有人 <at id=all></at> 看 https://x.test",
            error="E" * 600,
        ),
        reporter="陈一",
        title="春季新品",
    )

    assert texts(card) == [
        "反馈人：陈一",
        "任务：春季新品（第 3 轮）",
        "标签：理解有偏差、分镜不满意",
        "说明：@所有人 <at id=all></at> 看 https://x.test",
        f"报错：{'E' * 500}",
    ]
    elements = card["elements"]
    assert isinstance(elements, list)
    assert elements[-1] == {
        "tag": "note",
        "elements": [
            {"tag": "plain_text", "content": f"2026-12-18 00:05 · 对话 {CONVERSATION_ID}"}
        ],
    }
    text_tags = {element["text"]["tag"] for element in elements if element["tag"] == "div"} | {
        part["tag"] for part in elements[-1]["elements"]
    }
    assert text_tags == {"plain_text"}


def card_with_images(*keys: str | None) -> list[dict[str, Any]]:
    """带图反馈的卡片里，两行基本信息与末尾时间之间的内容。"""

    urls = tuple(f"https://cdn.example.test/uploads/{at}.png" for at in range(1, len(keys) + 1))
    card = feedback_card(feedback(images=urls), reporter="陈一", title="春季新品", image_keys=keys)
    elements = card["elements"]
    assert isinstance(elements, list)
    return elements[2:-1]


def test_a_single_image_is_shown_large_and_opens_on_click() -> None:
    assert card_with_images("img_1") == [
        {
            "tag": "img",
            "img_key": "img_1",
            "alt": {"tag": "plain_text", "content": ""},
            "scale_type": "crop_top",
            "size": "stretch",
            "preview": True,
        }
    ]


@pytest.mark.parametrize(("count", "layout"), [(2, "double"), (3, "triple"), (4, "bisect")])
def test_several_images_are_laid_out_as_thumbnails_in_order(count: int, layout: str) -> None:
    assert count <= MAX_IMAGES
    keys = [f"img_{at}" for at in range(count)]
    assert card_with_images(*keys) == [
        {
            "tag": "img_combination",
            "combination_mode": layout,
            "img_list": [{"img_key": key} for key in keys],
        }
    ]


def test_an_image_feishu_did_not_take_is_named_with_a_link() -> None:
    missing, shown = card_with_images("img_1", None)
    assert missing["text"] == {
        "tag": "lark_md",
        "content": "第 2 张图片未能显示，[打开图片](https://cdn.example.test/uploads/2.png)",
    }
    assert (shown["tag"], shown["img_key"]) == ("img", "img_1")


async def test_uploads_an_image_with_the_app_token() -> None:
    seen: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if str(request.url) == TOKEN_URL:
            return httpx.Response(200, json={"code": 0, "tenant_access_token": TOKEN})
        return httpx.Response(200, json={"code": 0, "data": {"image_key": "img_1"}})

    app = FeishuApp(APP_ID, APP_SECRET, transport=httpx.MockTransport(answer))
    assert await app.upload_image(b"image-bytes") == "img_1"
    await app.aclose()

    token, upload = seen
    assert json.loads(token.content) == {"app_id": APP_ID, "app_secret": APP_SECRET}
    assert (upload.method, str(upload.url)) == ("POST", IMAGE_URL)
    assert upload.headers["authorization"] == f"Bearer {TOKEN}"
    assert b'name="image_type"\r\n\r\nmessage\r\n' in upload.content
    assert b"image-bytes" in upload.content


async def test_a_refused_upload_reports_the_feishu_code() -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        if str(request.url) == TOKEN_URL:
            return httpx.Response(200, json={"code": 0, "tenant_access_token": TOKEN})
        return httpx.Response(400, json={"code": 99991672, "msg": f"no scope for {APP_ID}"})

    app = FeishuApp(APP_ID, APP_SECRET, transport=httpx.MockTransport(answer))
    with pytest.raises(FeishuFailure) as raised:
        await app.upload_image(b"image-bytes")
    await app.aclose()

    failure = raised.value
    assert (failure.error, failure.status, failure.code) == ("HTTPStatus", 400, 99991672)
    assert APP_ID not in str(failure)


def webhook(handler: Callable[[httpx.Request], httpx.Response]) -> FeishuWebhook:
    return FeishuWebhook(WEBHOOK_URL, SECRET, transport=httpx.MockTransport(handler))


async def test_sends_a_signed_interactive_card() -> None:
    seen: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"code": 0, "data": {}, "msg": "success"})

    client = webhook(answer)
    card = {"header": {}, "elements": []}
    await client.send(card)
    await client.aclose()

    (request,) = seen
    assert (request.method, str(request.url)) == ("POST", WEBHOOK_URL)
    body = json.loads(request.content)
    assert set(body) == {"timestamp", "sign", "msg_type", "card"}
    assert body["msg_type"] == "interactive"
    assert body["card"] == card
    assert body["sign"] == sign(body["timestamp"], SECRET)
    assert abs(int(body["timestamp"]) - int(datetime.now(UTC).timestamp())) <= 5


def _rejected(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={"code": 19021, "msg": f"sign match fail {request.url}"})


def _server_error(request: httpx.Request) -> httpx.Response:
    return httpx.Response(500, text=f"upstream {request.url}")


def _timeout(request: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout(f"timed out calling {request.url}", request=request)


@pytest.mark.parametrize(
    ("handler", "error", "status", "code"),
    [
        pytest.param(_rejected, "Rejected", 200, 19021, id="code 不为 0"),
        pytest.param(_server_error, "HTTPStatus", 500, None, id="HTTP 500"),
        pytest.param(_timeout, "ReadTimeout", None, None, id="超时"),
    ],
)
async def test_failures_keep_the_webhook_and_secret_out_of_errors_and_logs(
    handler: Callable[[httpx.Request], httpx.Response],
    error: str,
    status: int | None,
    code: int | None,
    caplog: pytest.LogCaptureFixture,
) -> None:
    client = webhook(handler)
    with (
        caplog.at_level(logging.WARNING),
        capture_logs() as logs,
        pytest.raises(FeishuFailure) as raised,
    ):
        await client.send({"header": {}, "elements": []})
    await client.aclose()

    failure = raised.value
    assert (failure.error, failure.status, failure.code) == (error, status, code)
    rendered = "".join(traceback.format_exception(failure))
    written = [rendered, caplog.text, repr(logs)]
    for leaked in (WEBHOOK_URL, "test-token", SECRET):
        assert all(leaked not in text for text in written)
