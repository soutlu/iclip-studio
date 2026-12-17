from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Query

from iclip.common.errors import ValidationFailed
from iclip.domains.identity.public import Principal, require_permission
from iclip.domains.publishing.schemas import PublicationListOut, publication_out
from iclip.domains.publishing.service import PublicationService

_ONE_FILTER = "taskId 与 deliveryId 须给且只给一项"


def create_publishing_router(service: PublicationService) -> APIRouter:
    router = APIRouter(prefix="/publications", tags=["publications"])

    @router.get("", response_model=PublicationListOut)
    async def list_publications(
        principal: Annotated[Principal, require_permission("tasks:read")],
        task_id: Annotated[uuid.UUID | None, Query(alias="taskId")] = None,
        delivery_ids: Annotated[list[uuid.UUID] | None, Query(alias="deliveryId")] = None,
    ) -> PublicationListOut:
        """交付版本的发布记录，按创建时间排；一版最多一条，只有验收通过的版本可以发布。``taskId`` 取一张单
        的全部；``deliveryId`` 是交付版本的 id，可重复给，最多 100 个；两项须给且只给一项，否则答 422。

        ``metrics`` 是最新一份快照，没有快照为 null；``daily`` 按日期升序，每天的累计值与较上一份快照的新增。"""

        del principal
        if (task_id is None) == (delivery_ids is None):
            raise ValidationFailed(_ONE_FILTER)
        views = (
            await service.for_task(task_id)
            if task_id is not None
            else await service.for_deliveries(delivery_ids or [])
        )
        return PublicationListOut(items=[publication_out(view) for view in views])

    return router


__all__ = ["create_publishing_router"]
