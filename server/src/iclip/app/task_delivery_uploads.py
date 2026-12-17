from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence

from iclip.domains.identity.public import Principal
from iclip.domains.tasks.public import UploadedVideo
from iclip.domains.uploads.service import UploadService


class TaskDeliveryUploads:
    """需求单的 ``DeliveryUploads`` 接到上传台账上。"""

    def __init__(self, uploads: UploadService) -> None:
        self._uploads = uploads

    async def __call__(
        self, principal: Principal, upload_ids: Sequence[uuid.UUID]
    ) -> Mapping[uuid.UUID, UploadedVideo]:
        found = await self._uploads.own_uploads(principal, upload_ids, kind="video")
        # 台账建立以前的旧上传没记大小，不能拿来交付，按不合格处理
        return {
            upload_id: UploadedVideo(url=upload.url, size_bytes=upload.size_bytes)
            for upload_id, upload in found.items()
            if upload.size_bytes is not None
        }


__all__ = ["TaskDeliveryUploads"]
