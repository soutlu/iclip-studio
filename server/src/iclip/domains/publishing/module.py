from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from iclip.domains.publishing.api import create_publishing_router
from iclip.domains.publishing.repository import PublicationRepository
from iclip.domains.publishing.service import DeliveryTaskOf, PublicationService


@dataclass(frozen=True)
class PublishingModule:
    routers: tuple[Any, ...]

    service: PublicationService


def build_publishing_module(
    repo: PublicationRepository, *, delivery_task_of: DeliveryTaskOf
) -> PublishingModule:
    """``delivery_task_of`` 按交付版本 id 取所属需求单，记发布时用来核对这一版能否发布并带出需求单 id。"""

    service = PublicationService(repo, delivery_task_of=delivery_task_of)
    return PublishingModule(routers=(create_publishing_router(service),), service=service)


__all__ = ["PublishingModule", "build_publishing_module"]
