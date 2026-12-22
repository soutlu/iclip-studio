from __future__ import annotations

import json
import logging
import traceback
import uuid
from collections.abc import Callable
from datetime import UTC, datetime

import httpx
import pytest
from structlog.testing import capture_logs

from iclip.domains.feedback.feishu import FeishuFailure, FeishuWebhook, feedback_card, sign
from iclip.domains.feedback.models import Feedback, FeedbackContent, FeedbackTag

WEBHOOK_URL = "https://open.feishu.example/hook/test-token"
SECRET = "test-secret"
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


def test_card_links_each_image_after_the_plain_text_lines() -> None:
    urls = ("https://cdn.example.test/uploads/a.png", "https://cdn.example.test/uploads/b.png")

    card = feedback_card(feedback(images=urls), reporter="陈一", title="春季新品")

    elements = card["elements"]
    assert isinstance(elements, list)
    assert [element["text"] for element in elements if element["tag"] == "div"] == [
        {"tag": "plain_text", "content": "反馈人：陈一"},
        {"tag": "plain_text", "content": "任务：春季新品（第 3 轮）"},
        {"tag": "lark_md", "content": f"图片：[图 1]({urls[0]})　[图 2]({urls[1]})"},
    ]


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
