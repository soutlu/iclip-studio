from __future__ import annotations

import io
import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime

import httpx
import pytest
from procrastinate.testing import InMemoryConnector
from structlog.dev import RichTracebackFormatter
from structlog.testing import capture_logs

from iclip.domains.feedback.feishu import FeishuFailure, FeishuWebhook
from iclip.domains.feedback.models import Feedback, FeedbackContent
from iclip.domains.feedback.queue import FeedbackQueue
from iclip.domains.feedback.schemas import FeedbackIn
from iclip.domains.feedback.service import FeedbackService
from iclip.domains.identity.public import Principal

WEBHOOK_URL = "https://open.feishu.example/hook/test-token"
SECRET = "test-secret"
COMMENT = "主角的脸换了，第二镜也不对"


class OneFeedback:
    def __init__(self, feedback: Feedback, *, notify: bool = True) -> None:
        self.feedback = feedback
        self.notify = notify

    async def put(self, feedback: Feedback) -> tuple[Feedback, bool]:
        return self.feedback, self.notify

    async def get(self, feedback_id: uuid.UUID) -> Feedback | None:
        return self.feedback if feedback_id == self.feedback.id else None


def an_issue() -> Feedback:
    now = datetime.now(UTC)
    return Feedback(
        id=uuid.uuid4(),
        conversation_id=uuid.uuid4(),
        prompt_id="prompt-1",
        turn=2,
        user_id=uuid.uuid4(),
        content=FeedbackContent(tags=("misunderstood",), comment=COMMENT),
        error="RuntimeError: 超时",
        created_at=now,
        updated_at=now,
    )


async def reporter(_: uuid.UUID) -> str:
    return "陈一"


async def title(_: uuid.UUID) -> str:
    return "春季新品"


async def test_a_failed_push_fails_the_job_without_leaking_into_its_logged_traceback() -> None:
    feedback = an_issue()
    feishu = FeishuWebhook(
        WEBHOOK_URL,
        SECRET,
        transport=httpx.MockTransport(lambda request: httpx.Response(500, text=str(request.url))),
    )
    queue = FeedbackQueue(
        OneFeedback(feedback),
        feishu=feishu,
        reporter_name=reporter,
        conversation_title=title,
        connector=InMemoryConnector(),
    )

    with pytest.raises(FeishuFailure) as raised:
        await queue.run_notify(str(feedback.id))
    await feishu.aclose()

    assert (raised.value.error, raised.value.status) == ("HTTPStatus", 500)
    # 控制台日志格式渲染异常时用的格式化器，带各层局部变量；去掉本测试自己这一层，从任务函数起看
    caught_here = raised.value.__traceback__
    assert caught_here is not None
    rendered = io.StringIO()
    RichTracebackFormatter(width=200)(rendered, (FeishuFailure, raised.value, caught_here.tb_next))
    for leaked in (WEBHOOK_URL, "test-token", SECRET, COMMENT):
        assert leaked not in rendered.getvalue()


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
