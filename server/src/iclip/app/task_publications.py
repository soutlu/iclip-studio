from __future__ import annotations

import uuid
from collections.abc import Sequence

from iclip.domains.publishing.repository import PublicationRepository


class TaskPublishedDeliveries:
    """需求单的 ``PublishedDeliveries`` 接到发布记录上。

    发布服务要用需求单服务按交付视频取单，需求单服务又要这里的判定；这里直接读发布记录的仓储，免得两个服务
    互相等对方先建好。
    """

    def __init__(self, publications: PublicationRepository) -> None:
        self._publications = publications

    async def __call__(self, delivery_video_ids: Sequence[uuid.UUID]) -> bool:
        return await self._publications.any_live(delivery_video_ids)


__all__ = ["TaskPublishedDeliveries"]
