from __future__ import annotations

import asyncio
import contextlib
import uuid
from dataclasses import dataclass
from typing import Final, Protocol

import procrastinate
import structlog
from procrastinate.exceptions import AlreadyEnqueued

from iclip.domains.feedback.feishu import FeishuFailure, FeishuWebhook, feedback_card
from iclip.domains.feedback.repository import FeedbackRepository

_logger = structlog.stdlib.get_logger(__name__)

QUEUE: Final = "feedback"

NOTIFY_TASK: Final = "feedback.notify"

_STOP_MARGIN_SECONDS: Final = 5


class ReporterName(Protocol):
    async def __call__(self, user_id: uuid.UUID, /) -> str: ...


class ConversationTitle(Protocol):
    async def __call__(self, conversation_id: uuid.UUID, /) -> str: ...


@dataclass(frozen=True, slots=True)
class FeedbackQueueSettings:
    concurrency: int = 1
    shutdown_grace_seconds: int = 10
    heartbeat_interval_seconds: int = 10
    stalled_worker_timeout_seconds: int = 30


class FeedbackQueue:
    """把有问题内容的反馈推送到飞书群。任务只带反馈 id，执行时读当前内容；不自动重试。"""

    def __init__(
        self,
        repo: FeedbackRepository,
        *,
        feishu: FeishuWebhook,
        reporter_name: ReporterName,
        conversation_title: ConversationTitle,
        connector: procrastinate.BaseConnector,
        settings: FeedbackQueueSettings | None = None,
    ) -> None:
        self._repo = repo
        self._feishu = feishu
        self._reporter_name = reporter_name
        self._conversation_title = conversation_title
        self._settings = settings or FeedbackQueueSettings()
        self._app = procrastinate.App(connector=connector)
        self._worker: asyncio.Task[None] | None = None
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
        )
        await self._feishu.send(card)
        _logger.info("反馈已推送到飞书", feedback_id=str(feedback_id))

    def start(self) -> None:
        if self._worker is not None:
            return
        settings = self._settings
        self._worker = asyncio.create_task(
            self._app.run_worker_async(
                queues=[QUEUE],
                name=QUEUE,
                concurrency=settings.concurrency,
                shutdown_graceful_timeout=settings.shutdown_grace_seconds,
                update_heartbeat_interval=settings.heartbeat_interval_seconds,
                stalled_worker_timeout=settings.stalled_worker_timeout_seconds,
                install_signal_handlers=False,
                delete_jobs="successful",
            ),
            name="feedback-worker",
        )

    async def stop(self) -> None:
        if self._worker is None:
            return
        worker, self._worker = self._worker, None
        worker.cancel()
        _, pending = await asyncio.wait(
            {worker}, timeout=self._settings.shutdown_grace_seconds + _STOP_MARGIN_SECONDS
        )
        if pending:
            _logger.warning("反馈推送 worker 没在关停宽限期内收干净，不再等它")


__all__ = [
    "NOTIFY_TASK",
    "QUEUE",
    "ConversationTitle",
    "FeedbackQueue",
    "FeedbackQueueSettings",
    "ReporterName",
]
