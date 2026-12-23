from __future__ import annotations

import uuid
from pathlib import PurePosixPath
from typing import Final
from urllib.parse import urlsplit

from iclip.common.errors import Conflict, ValidationFailed
from iclip.domains.identity.public import Principal
from iclip.domains.mcp_endpoint.deliveries import SignedVideoUpload
from iclip.domains.uploads.models import MAX_BYTES
from iclip.domains.uploads.schemas import UploadSignIn
from iclip.domains.uploads.service import UploadService, UploadUnfinished
from iclip.platform.object_store.store import ObjectStoreUnavailable

_MIB: Final = 1024 * 1024
_UNREACHABLE: Final = "视频存储暂时无法访问，请稍后重试"


class McpVideoUploads:
    """MCP 入口的 ``VideoUploads`` 接到上传服务上。"""

    def __init__(self, uploads: UploadService) -> None:
        self._uploads = uploads

    def sign(
        self, principal: Principal, task_id: uuid.UUID, *, content_type: str, size_bytes: int
    ) -> SignedVideoUpload:
        limit = MAX_BYTES["video"]
        if size_bytes > limit:
            raise ValidationFailed(f"交付视频不能超过 {limit // _MIB} MB")
        try:
            ticket = self._uploads.sign_upload(
                principal, UploadSignIn(content_type=content_type), task_id=task_id
            )
        except ObjectStoreUnavailable as exc:
            raise Conflict(_UNREACHABLE) from exc
        return SignedVideoUpload(
            upload_id=ticket.upload_id,
            url=ticket.upload_url,
            headers=ticket.headers,
            expires_at=ticket.expires_at,
        )

    async def confirm(self, principal: Principal, task_id: uuid.UUID, upload_id: uuid.UUID) -> str:
        try:
            upload = await self._uploads.confirm(principal, upload_id, task_id=task_id)
        except UploadUnfinished as exc:
            raise Conflict("视频还没有上传完成，请先上传到申请的地址再交付") from exc
        except ObjectStoreUnavailable as exc:
            raise Conflict(_UNREACHABLE) from exc
        return PurePosixPath(urlsplit(upload.url).path).name


__all__ = ["McpVideoUploads"]
