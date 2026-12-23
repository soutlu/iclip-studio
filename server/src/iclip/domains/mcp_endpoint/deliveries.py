"""制作人经 MCP 交付视频：视频由客户端直传到对象存储，这里核对需求单、发上传地址，再把传好的视频记为一版交付。"""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from iclip.common.errors import Conflict
from iclip.domains.identity.public import Principal
from iclip.domains.tasks.public import (
    DeliveryUploadsUnconfigured,
    DeliveryVideoChoice,
    Task,
    TaskService,
    require_deliverable,
)


@dataclass(frozen=True, slots=True)
class SignedVideoUpload:
    """一次直传的许可：往 ``url`` 发一个 PUT，``headers`` 须原样带上。"""

    upload_id: uuid.UUID
    url: str
    headers: Mapping[str, str]
    expires_at: datetime


class VideoUploads(Protocol):
    def sign(
        self, principal: Principal, task_id: uuid.UUID, *, content_type: str, size_bytes: int
    ) -> SignedVideoUpload:
        """为需求单 ``task_id`` 签一个视频直传地址；``size_bytes`` 超出视频上限时 ``ValidationFailed``。"""
        ...

    async def confirm(self, principal: Principal, task_id: uuid.UUID, upload_id: uuid.UUID) -> str:
        """确认视频已传到对象存储并记进上传台账，返回存下的文件名；可重复调用，还没传完时 ``Conflict``。

        不是 ``principal`` 本人为需求单 ``task_id`` 申请的上传时 ``ValidationFailed``，不记台账。
        """
        ...


class TaskVideoDeliveries:
    """``uploads`` 为空表示没有配置对象存储，这时两个操作都抛 ``DeliveryUploadsUnconfigured``。"""

    def __init__(self, tasks: TaskService, uploads: VideoUploads | None) -> None:
        self._tasks = tasks
        self._uploads = uploads

    async def open_upload(
        self, principal: Principal, number: int, *, content_type: str, size_bytes: int
    ) -> SignedVideoUpload:
        uploads = self._configured()
        task = await self._tasks.visible_by_number(principal, number)
        _require_claimed(task)
        require_deliverable(task, principal.user_id, size_bytes=size_bytes)
        return uploads.sign(principal, task.id, content_type=content_type, size_bytes=size_bytes)

    async def deliver(
        self, principal: Principal, number: int, upload_id: uuid.UUID
    ) -> tuple[Task, int]:
        """交付后的单与这个视频所在的版本号。同一个上传已经交付过时不再交付，返回当时那一版。"""

        uploads = self._configured()
        task = await self._tasks.visible_by_number(principal, number)
        for delivery in task.deliveries:
            if delivery.video is not None and delivery.video.upload_id == upload_id:
                return task, delivery.version
        _require_claimed(task)
        require_deliverable(task, principal.user_id)
        file_name = await uploads.confirm(principal, task.id, upload_id)
        delivered = await self._tasks.deliver(
            principal,
            task.id,
            DeliveryVideoChoice(upload_id=upload_id, file_name=file_name, duration_ms=None),
        )
        return delivered, delivered.deliveries[-1].version

    def _configured(self) -> VideoUploads:
        if self._uploads is None:
            raise DeliveryUploadsUnconfigured("未配置对象存储，无法交付视频")
        return self._uploads


def _require_claimed(task: Task) -> None:
    if task.status == "submitted":
        raise Conflict("需求单还没有认领，请先在网页上认领")


__all__ = ["SignedVideoUpload", "TaskVideoDeliveries", "VideoUploads"]
