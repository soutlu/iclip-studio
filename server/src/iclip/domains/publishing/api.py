from __future__ import annotations

import uuid
from collections.abc import Generator
from contextlib import contextmanager
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response

from iclip.common.errors import ValidationFailed
from iclip.domains.identity.public import PUBLISH_PERMISSION, Principal, require_permission
from iclip.domains.publishing.buffer import BufferFailure
from iclip.domains.publishing.publish import UNCONFIGURED, PublishingUnconfigured, PublishService
from iclip.domains.publishing.schemas import (
    PublicationEnvelope,
    PublicationListOut,
    PublishIn,
    PublishingChannelListOut,
    channel_out,
    publication_out,
)
from iclip.domains.publishing.service import PublicationService, PublicationView

_ONE_FILTER = "taskId 与 deliveryId 须给且只给一项"


@contextmanager
def _buffer_failure_as_502() -> Generator[None]:
    try:
        yield
    except BufferFailure as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


def create_publishing_router(
    service: PublicationService, publisher: PublishService | None
) -> APIRouter:
    router = APIRouter(prefix="/publications", tags=["publications"])

    def configured() -> PublishService:
        if publisher is None:
            raise PublishingUnconfigured(UNCONFIGURED)
        return publisher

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

    @router.post("", response_model=PublicationEnvelope, status_code=201)
    async def publish(
        body: PublishIn,
        principal: Annotated[Principal, require_permission(PUBLISH_PERMISSION)],
    ) -> PublicationEnvelope:
        """经 Buffer 把一版交付发布到 TikTok，答状态为发布中的发布记录；上传与建帖在后台进行。

        ``scheduledAt`` 不给即立即发布，给了则由 Buffer 到点发布，须晚于当前至少 15 分钟。这一版发布失败过时
        复用那条记录重新发布。交付版本不存在 404；需求单投放平台不是 TikTok、版本没有视频、没验收通过、视频
        超过 100 MB，或这一版正在发布、已排期、已发布 409；文案超过 2200 个字、定时时间太近或不带时区、账号不
        在可选列表里 422；未配置发布 409（``code`` 为 ``publishing_unconfigured``）；Buffer 读不到账号列表 502。
        """

        with _buffer_failure_as_502():
            publication = await configured().publish(
                principal,
                delivery_id=body.delivery_id,
                channel_id=body.channel_id,
                caption=body.caption,
                ai_generated=body.ai_generated,
                scheduled_at=body.scheduled_at,
            )
        return PublicationEnvelope(
            publication=publication_out(PublicationView(publication, latest=None, daily=()))
        )

    @router.post("/{publication_id}/cancel", status_code=204)
    async def cancel_publication(
        publication_id: uuid.UUID,
        principal: Annotated[Principal, require_permission(PUBLISH_PERMISSION)],
    ) -> Response:
        """取消一条已排期的发布：在 Buffer 删掉帖子，并删掉这条发布记录，这一版可以再发。

        记录不存在 404；不是已排期，或帖子在 Buffer 已开始发送或已发出 409；未配置发布 409（``code`` 为
        ``publishing_unconfigured``）；Buffer 查不到帖子状态或删帖没有成功 502。帖子在 Buffer 已不存在时直接
        删掉记录。
        """

        with _buffer_failure_as_502():
            await configured().cancel(principal, publication_id)
        return Response(status_code=204)

    return router


def create_publishing_channels_router(publisher: PublishService | None) -> APIRouter:
    router = APIRouter(prefix="/publishing", tags=["publications"])

    @router.get("/channels", response_model=PublishingChannelListOut)
    async def list_publishing_channels(
        principal: Annotated[Principal, require_permission(PUBLISH_PERMISSION)],
    ) -> PublishingChannelListOut:
        """可以发布到的 TikTok 账号：Buffer 组织下没有断开连接的 TikTok 频道，顺序同 Buffer。

        未配置发布 409（``code`` 为 ``publishing_unconfigured``）；Buffer 读不到 502。
        """

        del principal
        if publisher is None:
            raise PublishingUnconfigured(UNCONFIGURED)
        with _buffer_failure_as_502():
            channels = await publisher.channels()
        return PublishingChannelListOut(items=[channel_out(channel) for channel in channels])

    return router


__all__ = ["create_publishing_channels_router", "create_publishing_router"]
