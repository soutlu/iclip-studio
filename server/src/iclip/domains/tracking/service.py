from __future__ import annotations

import uuid
from collections.abc import Sequence

from iclip.common.errors import NotFound, ValidationFailed
from iclip.domains.identity.public import Principal
from iclip.domains.tracking.models import TrackingEvent
from iclip.domains.tracking.repository import TrackingRepository
from iclip.domains.tracking.schemas import TrackingEventIn


class TrackingService:
    def __init__(self, repository: TrackingRepository) -> None:
        self._repository = repository

    async def record(self, principal: Principal, event: TrackingEventIn) -> None:
        match event.name:
            case "video.downloaded":
                await self._check_download(event)
        await self._repository.record(
            TrackingEvent(
                name=event.name,
                job_id=event.job_id,
                conversation_id=event.conversation_id,
                user_id=principal.user_id,
                api_key_id=principal.api_key_id,
            )
        )

    async def program_took(self, principal: Principal, job_ids: Sequence[uuid.UUID]) -> None:
        """程序指明要这些记录并读走了地址：成功有地址的视频与成片各记一次下载，形状同下载按钮上报；
        同一人同一条已有下载记录的不再记。用 API Key 读的不论是谁的都记，用会话 Cookie 读的只记
        自己的。"""

        # 旧浏览器不带 Sec-Fetch-*，会被当成程序；只有 API Key 能确定不是在看网页。
        await self._take(principal, job_ids, own_only=principal.kind != "api_key")

    async def program_listed(self, principal: Principal, job_ids: Sequence[uuid.UUID]) -> None:
        """程序没有指明范围、翻列表读到了这些记录的地址：只记读的人自己的，其余同 ``program_took``。"""

        await self._take(principal, job_ids, own_only=True)

    async def _take(
        self, principal: Principal, job_ids: Sequence[uuid.UUID], *, own_only: bool
    ) -> None:
        await self._repository.record_taken(
            principal.user_id, principal.api_key_id, job_ids, own_only=own_only
        )

    async def _check_download(self, event: TrackingEventIn) -> None:
        if event.job_id is None:
            raise ValidationFailed("video.downloaded 须包含 jobId")
        if event.conversation_id is not None:
            raise ValidationFailed("video.downloaded 不可包含 conversationId")
        if not await self._repository.downloadable(event.job_id):
            raise NotFound("未找到可下载的视频")


__all__ = ["TrackingService"]
