from __future__ import annotations

import contextlib
import uuid
from typing import Final, Protocol

import procrastinate
import structlog
from procrastinate.exceptions import AlreadyEnqueued

from iclip.domains.feedback.feishu import (
    MAX_IMAGE_BYTES,
    FeishuApp,
    FeishuFailure,
    FeishuWebhook,
    feedback_card,
)
from iclip.domains.feedback.models import Feedback
from iclip.domains.feedback.repository import FeedbackRepository
from iclip.platform.outbound.guard import FetchFailed
from iclip.platform.queue_workers import QueueWorkers

_logger = structlog.stdlib.get_logger(__name__)

QUEUE: Final = "feedback"

NOTIFY_TASK: Final = "feedback.notify"

_CONCURRENCY: Final = 1
_SHUTDOWN_GRACE_SECONDS: Final = 10


class ReporterName(Protocol):
    async def __call__(self, user_id: uuid.UUID, /) -> str: ...


class ConversationTitle(Protocol):
    async def __call__(self, conversation_id: uuid.UUID, /) -> str: ...


class FetchImage(Protocol):
    """按地址取图片内容，超过 ``max_bytes`` 或取不到时抛 ``FetchFailed``。"""

    async def __call__(self, url: str, *, max_bytes: int) -> bytes: ...


class FeedbackQueue:
    """把有问题内容的反馈推送到飞书群。任务只带反馈 id，执行时读当前内容；不自动重试。"""

    def __init__(
        self,
        repo: FeedbackRepository,
        *,
        feishu: FeishuWebhook,
        feishu_app: FeishuApp,
        fetch_image: FetchImage,
        reporter_name: ReporterName,
        conversation_title: ConversationTitle,
        connector: procrastinate.BaseConnector,
    ) -> None:
        self._repo = repo
        self._feishu = feishu
        self._feishu_app = feishu_app
        self._fetch_image = fetch_image
        self._reporter_name = reporter_name
        self._conversation_title = conversation_title
        self._app = procrastinate.App(connector=connector)
        self._workers = QueueWorkers(
            self._app, {QUEUE: _CONCURRENCY}, shutdown_grace_seconds=_SHUTDOWN_GRACE_SECONDS
        )
        self._notify = self._app.task(name=NOTIFY_TASK, queue=QUEUE)(self.run_notify)

    @property
    def app(self) -> procrastinate.App:
        return self._app

    async def enqueue_notify(self, feedback_id: uuid.UUID) -> None:
        """排一个推送任务。同一条反馈已有任务在等时不再排：那个任务执行时读到的就是最新内容。"""

        # procrastinate 把任务参数写进日志与任务表，参数只能带反馈 id，不能带反馈内容。
        with contextlib.suppress(AlreadyEnqueued):
            await self._notify.configure(
                queueing_lock=f"feedback-notify:{feedback_id}"
            ).defer_async(feedback_id=str(feedback_id))

    async def run_notify(self, feedback_id: str) -> None:
        """推送一条反馈：记录已不存在或已没有问题内容时不推送。"""

        try:
            await self._send(uuid.UUID(feedback_id))
        except FeishuFailure as exc:
            failure = exc
        else:
            return
        # 失败的任务由 procrastinate 连同调用栈写进日志，控制台格式还带各层的局部变量（反馈内容、Webhook 地址）；
        # 换一个新异常抛出，不带下层的调用栈。
        raise FeishuFailure(error=failure.error, status=failure.status, code=failure.code) from None

    async def _send(self, feedback_id: uuid.UUID) -> None:
        feedback = await self._repo.get(feedback_id)
        if feedback is None or not feedback.content.has_issue:
            _logger.info("反馈已不存在或没有问题内容，不推送", feedback_id=str(feedback_id))
            return
        card = feedback_card(
            feedback,
            reporter=await self._reporter_name(feedback.user_id),
            title=await self._conversation_title(feedback.conversation_id),
            image_keys=[
                await self._image_key(feedback, at)
                for at in range(1, len(feedback.content.images) + 1)
            ],
        )
        await self._feishu.send(card)
        _logger.info("反馈已推送到飞书", feedback_id=str(feedback_id))

    async def _image_key(self, feedback: Feedback, at: int) -> str | None:
        """把第 ``at`` 张图片传到飞书。没传成时记一条错误并交回 None，不拦住反馈本身的推送。"""

        try:
            content = await self._fetch_image(
                feedback.content.images[at - 1], max_bytes=MAX_IMAGE_BYTES
            )
            return await self._feishu_app.upload_image(content)
        except (FetchFailed, FeishuFailure) as exc:
            _logger.error(
                "反馈图片未能传到飞书，卡片里改放链接",
                feedback_id=str(feedback.id),
                image=at,
                reason=str(exc),
            )
            return None

    def start(self) -> None:
        self._workers.start()

    async def stop(self) -> None:
        await self._workers.stop()


__all__ = [
    "NOTIFY_TASK",
    "QUEUE",
    "ConversationTitle",
    "FeedbackQueue",
    "FetchImage",
    "ReporterName",
]
