from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import procrastinate

from iclip.domains.publishing.api import create_publishing_router
from iclip.domains.publishing.buffer import BufferClient
from iclip.domains.publishing.queue import MetricsQueue
from iclip.domains.publishing.repository import PublicationRepository
from iclip.domains.publishing.service import DeliveryTaskOf, PublicationService


@dataclass(frozen=True, slots=True)
class PublishingSetup:
    buffer: BufferClient
    connector: procrastinate.BaseConnector


@dataclass(frozen=True)
class PublishingModule:
    routers: tuple[Any, ...]

    service: PublicationService
    queue: MetricsQueue | None


def build_publishing_module(
    repo: PublicationRepository,
    *,
    delivery_task_of: DeliveryTaskOf,
    setup: PublishingSetup | None,
) -> PublishingModule:
    """``delivery_task_of`` 按交付版本 id 取所属需求单，记发布时用来核对这一版能否发布并带出需求单 id；
    ``setup`` 为 None 时不定时读取帖子数据。"""

    service = PublicationService(repo, delivery_task_of=delivery_task_of)
    queue = (
        MetricsQueue(repo, service, buffer=setup.buffer, connector=setup.connector)
        if setup is not None
        else None
    )
    return PublishingModule(
        routers=(create_publishing_router(service),), service=service, queue=queue
    )


__all__ = ["PublishingModule", "PublishingSetup", "build_publishing_module"]
