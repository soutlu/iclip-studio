from __future__ import annotations

import io
import json
import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from procrastinate.testing import InMemoryConnector
from structlog.dev import RichTracebackFormatter
from structlog.testing import capture_logs

from iclip.domains.feedback.feishu import OPEN_API_URL, FeishuApp, FeishuFailure, FeishuWebhook
from iclip.domains.feedback.models import Feedback, FeedbackContent
from iclip.domains.feedback.queue import FeedbackQueue
from iclip.domains.feedback.schemas import FeedbackIn
from iclip.domains.feedback.service import FeedbackService
from iclip.domains.identity.public import Principal
from iclip.platform.outbound.guard import FetchFailed

WEBHOOK_URL = "https://open.feishu.example/hook/test-token"
SECRET = "test-secret"
APP_SECRET = "test-app-secret"
COMMENT = "主角的脸换了，第二镜也不对"


class OneFeedback:
    def __init__(self, feedback: Feedback, *, notify: bool = True) -> None:
        self.feedback = feedback
        self.notify = notify

    async def put(self, feedback: Feedback) -> tuple[Feedback, bool]:
        return self.feedback, self.notify

    async def get(self, feedback_id: uuid.UUID) -> Feedback | None:
        return self.feedback if feedback_id == self.feedback.id else None


def an_issue(*images: str) -> Feedback:
    now = datetime.now(UTC)
    return Feedback(
        id=uuid.uuid4(),
        conversation_id=uuid.uuid4(),
        prompt_id="prompt-1",
        turn=2,
        user_id=uuid.uuid4(),
        content=FeedbackContent(tags=("misunderstood",), comment=COMMENT, images=images),
        error="RuntimeError: 超时",
        created_at=now,
        updated_at=now,
    )


async def reporter(_: uuid.UUID) -> str:
    return "陈一"


async def title(_: uuid.UUID) -> str:
    return "春季新品"


async def no_fetch(url: str, *, max_bytes: int) -> bytes:
    raise AssertionError(f"没有图片却取了 {url}")


async def test_a_failed_push_fails_the_job_without_leaking_into_its_logged_traceback() -> None:
    feedback = an_issue()
    transport = httpx.MockTransport(lambda request: httpx.Response(500, text=str(request.url)))
    feishu = FeishuWebhook(WEBHOOK_URL, SECRET, transport=transport)
    feishu_app = FeishuApp("test-app-id", APP_SECRET, transport=transport)
    queue = FeedbackQueue(
        OneFeedback(feedback),
        feishu=feishu,
        feishu_app=feishu_app,
        fetch_image=no_fetch,
        reporter_name=reporter,
        conversation_title=title,
        connector=InMemoryConnector(),
    )

    with pytest.raises(FeishuFailure) as raised:
        await queue.run_notify(str(feedback.id))
    await feishu.aclose()
    await feishu_app.aclose()

    assert (raised.value.error, raised.value.status) == ("HTTPStatus", 500)
    # 控制台日志格式渲染异常时用的格式化器，带各层局部变量；去掉本测试自己这一层，从任务函数起看
    caught_here = raised.value.__traceback__
    assert caught_here is not None
    rendered = io.StringIO()
    RichTracebackFormatter(width=200)(rendered, (FeishuFailure, raised.value, caught_here.tb_next))
    for leaked in (WEBHOOK_URL, "test-token", SECRET, COMMENT):
        assert leaked not in rendered.getvalue()


async def test_images_that_cannot_reach_feishu_are_logged_and_the_feedback_is_still_pushed() -> (
    None
):
    gone, refused, taken = (f"https://cdn.example.test/uploads/{at}.png" for at in range(3))
    feedback = an_issue(gone, refused, taken)
    cards: list[dict[str, Any]] = []

    async def fetch(url: str, *, max_bytes: int) -> bytes:
        if url == gone:
            raise FetchFailed("目标地址返回 HTTP 404")
        return url.encode()

    def answer(request: httpx.Request) -> httpx.Response:
        if str(request.url) == WEBHOOK_URL:
            cards.append(json.loads(request.content)["card"])
            return httpx.Response(200, json={"code": 0})
        if str(request.url).startswith(f"{OPEN_API_URL}/auth/"):
            return httpx.Response(200, json={"code": 0, "tenant_access_token": "test-token"})
        if refused.encode() in request.content:
            return httpx.Response(400, json={"code": 234006, "msg": "too large"})
        return httpx.Response(200, json={"code": 0, "data": {"image_key": "img_taken"}})

    transport = httpx.MockTransport(answer)
    feishu = FeishuWebhook(WEBHOOK_URL, SECRET, transport=transport)
    feishu_app = FeishuApp("test-app-id", APP_SECRET, transport=transport)
    queue = FeedbackQueue(
        OneFeedback(feedback),
        feishu=feishu,
        feishu_app=feishu_app,
        fetch_image=fetch,
        reporter_name=reporter,
        conversation_title=title,
        connector=InMemoryConnector(),
    )

    with capture_logs() as logs:
        await queue.run_notify(str(feedback.id))
    await feishu.aclose()
    await feishu_app.aclose()

    (card,) = cards
    linked = [
        element["text"]["content"]
        for element in card["elements"]
        if element["tag"] == "div" and element["text"]["tag"] == "lark_md"
    ]
    assert linked == [
        f"第 1 张图片未能显示，[打开图片]({gone})",
        f"第 2 张图片未能显示，[打开图片]({refused})",
    ]
    assert [element["img_key"] for element in card["elements"] if element["tag"] == "img"] == [
        "img_taken"
    ]
    errors = [log for log in logs if log["log_level"] == "error"]
    assert [log["image"] for log in errors] == [1, 2]
    assert "404" in errors[0]["reason"]
    assert "234006" in errors[1]["reason"]


async def test_an_enqueue_failure_still_saves_and_logs_one_error() -> None:
    feedback = an_issue()

    async def writable(_principal: Principal, _conversation_id: uuid.UUID) -> object:
        return object()

    async def broken_enqueue(_: uuid.UUID) -> None:
        raise ConnectionError(f"queue down while sending {COMMENT}")

    async def no_images(
        _principal: Principal, _upload_ids: Sequence[uuid.UUID]
    ) -> Mapping[uuid.UUID, str]:
        return {}

    service = FeedbackService(
        OneFeedback(feedback),
        conversation_writable=writable,
        own_images=no_images,
        enqueue=broken_enqueue,
    )
    principal = Principal(
        kind="user",
        user_id=feedback.user_id,
        permissions=frozenset({"agent:run"}),
        audit_label="logan",
        username="logan",
    )

    with capture_logs() as logs:
        await service.submit(
            principal,
            feedback.conversation_id,
            feedback.prompt_id,
            FeedbackIn.model_validate({"turn": 2, "tags": ["misunderstood"], "comment": COMMENT}),
        )

    errors = [log for log in logs if log["log_level"] == "error"]
    assert errors == [
        {
            "event": "反馈推送没能排进队列，反馈已保存",
            "log_level": "error",
            "feedback_id": str(feedback.id),
            "error": "ConnectionError",
        }
    ]
