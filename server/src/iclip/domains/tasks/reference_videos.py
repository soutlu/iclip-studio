from __future__ import annotations

import uuid
from contextlib import AbstractAsyncContextManager
from pathlib import Path
from typing import Protocol

from iclip.domains.tasks.models import FetchedVideo


class ReferenceVideoSource(Protocol):
    """从短视频平台取参考视频：解析链接、取视频地址、下载，都在实现里。"""

    def accepts(self, url: str) -> bool:
        """``url`` 是不是受支持平台的视频链接，只看地址本身，不发请求。"""
        ...

    def fetched(self, url: str, *, max_bytes: int) -> AbstractAsyncContextManager[FetchedVideo]:
        """进入时把 ``url`` 上的视频下载到临时文件，离开时删除。

        取不到时抛 ``ReferenceTransferFailed``（带失败类别）；可能会调用按次计费的外部服务，调用方不能重试。
        """
        ...


class ReferenceVideoStore(Protocol):
    """我们自己的对象存储。"""

    def owns(self, url: str) -> bool:
        """``url`` 是不是我们存储桶里的地址。"""
        ...

    async def put(self, reference_id: uuid.UUID, path: Path) -> str:
        """把视频存成这条参考项的对象（按 id 定 key，重复存覆盖同一个对象），返回公网地址。

        存不进去抛 ``ReferenceTransferFailed("store")``。
        """
        ...


__all__ = ["ReferenceVideoSource", "ReferenceVideoStore"]
