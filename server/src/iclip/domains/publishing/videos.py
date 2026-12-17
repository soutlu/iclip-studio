from __future__ import annotations

from contextlib import AbstractAsyncContextManager
from pathlib import Path
from typing import Protocol


class VideoUnreadable(Exception):
    """交付视频读不出来：下载失败、超出大小上限或文件为空。消息固定，不带地址。"""

    def __init__(self) -> None:
        super().__init__("交付视频读取失败")


class DeliveryVideoFiles(Protocol):
    """把交付视频从对象存储读到本地临时文件。"""

    def fetched(self, url: str, *, max_bytes: int) -> AbstractAsyncContextManager[Path]:
        """进入时下载到临时文件并给出路径，离开时删除；读不出来或超过 ``max_bytes`` 抛 ``VideoUnreadable``。"""
        ...


__all__ = ["DeliveryVideoFiles", "VideoUnreadable"]
