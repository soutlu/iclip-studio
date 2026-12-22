from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import procrastinate

from iclip.domains.feedback.api import create_feedback_router
from iclip.domains.feedback.feishu import FeishuApp, FeishuWebhook
from iclip.domains.feedback.queue import (
    ConversationTitle,
    FeedbackQueue,
    FetchImage,
    ReporterName,
)
from iclip.domains.feedback.repository import FeedbackRepository
from iclip.domains.feedback.service import ConversationWritable, FeedbackService, OwnImages


@dataclass(frozen=True, slots=True)
class FeedbackSetup:
    """推送到飞书群要用的东西；``feishu_app`` 与 ``fetch_image`` 用来把图片放进卡片，``reporter_name`` 按用户 id
    取显示名，``conversation_title`` 按对话 id 取标题。"""

    feishu: FeishuWebhook
    feishu_app: FeishuApp
    fetch_image: FetchImage
    connector: procrastinate.BaseConnector
    reporter_name: ReporterName
    conversation_title: ConversationTitle


@dataclass(frozen=True)
class FeedbackModule:
    routers: tuple[Any, ...]

    service: FeedbackService
    queue: FeedbackQueue | None


def build_feedback_module(
    repo: FeedbackRepository,
    *,
    conversation_writable: ConversationWritable,
    own_images: OwnImages,
    setup: FeedbackSetup | None,
) -> FeedbackModule:
    """``setup`` 为 None 时反馈只入库，不建队列也不推送。"""

    queue = (
        None
        if setup is None
        else FeedbackQueue(
            repo,
            feishu=setup.feishu,
            feishu_app=setup.feishu_app,
            fetch_image=setup.fetch_image,
            reporter_name=setup.reporter_name,
            conversation_title=setup.conversation_title,
            connector=setup.connector,
        )
    )
    service = FeedbackService(
        repo,
        conversation_writable=conversation_writable,
        own_images=own_images,
        enqueue=None if queue is None else queue.enqueue_notify,
    )
    return FeedbackModule(routers=(create_feedback_router(service),), service=service, queue=queue)


__all__ = ["FeedbackModule", "FeedbackSetup", "build_feedback_module"]
