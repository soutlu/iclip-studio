from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import procrastinate

from iclip.domains.publishing.api import (
    create_publishing_channels_router,
    create_publishing_router,
)
from iclip.domains.publishing.buffer import BufferClient
from iclip.domains.publishing.publish import PublishService
from iclip.domains.publishing.queue import PublishingQueue
from iclip.domains.publishing.repository import PublicationRepository
from iclip.domains.publishing.service import DeliveryTaskOf, PublicationService
from iclip.domains.publishing.videos import DeliveryVideoFiles


@dataclass(frozen=True, slots=True)
class PublishingSetup:
    """``videos`` 为 None（没有对象存储）时不能发起发布，只读取帖子数据与跟踪已有的发布。"""

    buffer: BufferClient
    organization_id: str
    connector: procrastinate.BaseConnector
    videos: DeliveryVideoFiles | None


@dataclass(frozen=True)
class PublishingModule:
    routers: tuple[Any, ...]

    service: PublicationService
    publisher: PublishService | None
    queue: PublishingQueue | None


def build_publishing_module(
    repo: PublicationRepository,
    *,
    delivery_task_of: DeliveryTaskOf,
    setup: PublishingSetup | None,
) -> PublishingModule:
    """``delivery_task_of`` 按交付版本 id 取所属需求单，发布时用来核对这一版能否发布并取视频；
    ``setup`` 为 None 时不能发起发布，也不定时读取帖子数据。"""

    service = PublicationService(repo, delivery_task_of=delivery_task_of)
    queue: PublishingQueue | None = None
    publisher: PublishService | None = None
    if setup is not None:
        queue = PublishingQueue(
            repo,
            service,
            buffer=setup.buffer,
            organization_id=setup.organization_id,
            delivery_task_of=delivery_task_of,
            videos=setup.videos,
            connector=setup.connector,
        )
        if setup.videos is not None:
            publisher = PublishService(
                repo,
                buffer=setup.buffer,
                organization_id=setup.organization_id,
                delivery_task_of=delivery_task_of,
                enqueue=queue.enqueue_publish,
            )
    return PublishingModule(
        routers=(
            create_publishing_router(service, publisher),
            create_publishing_channels_router(publisher),
        ),
        service=service,
        publisher=publisher,
        queue=queue,
    )


__all__ = ["PublishingModule", "PublishingSetup", "build_publishing_module"]
