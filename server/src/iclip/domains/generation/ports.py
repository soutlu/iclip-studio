from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

from iclip.domains.generation.models import Inheritance
from iclip.domains.identity.public import Principal


class ConversationLineage(Protocol):
    async def ancestry(self, conversation_id: uuid.UUID) -> Inheritance: ...

    async def readable(self, principal: Principal, conversation_id: uuid.UUID) -> bool: ...


class RemoteMediaProbe(Protocol):
    async def duration_ms(self, url: str) -> int: ...


@dataclass(frozen=True, slots=True)
class VoiceSample:
    """参考音频库里一条音色的地址与台词。"""

    url: str
    transcript: str | None


class ReferenceAssets(Protocol):
    """生成要用的参考资产与上传，由组合根接到参考资产库与上传台账上。"""

    async def unlisted(self, reference_ids: Sequence[uuid.UUID]) -> tuple[uuid.UUID, ...]:
        """``reference_ids`` 里不在资料库、或已经移除的那些，按原顺序。"""
        ...

    async def voice(self, reference_id: uuid.UUID) -> VoiceSample | None:
        """一条没移除的音色；不存在、移除了或不是音色时为 None。"""
        ...

    async def own_audio_upload(self, principal: Principal, upload_id: uuid.UUID) -> str | None:
        """调用者本人这条音频上传的地址；不是本人的、不是音频或没有这条时为 None。"""
        ...


class ProgramTakeaways(Protocol):
    """程序经生成接口读到视频地址时记下载，由组合根接到埋点上。"""

    async def program_took(self, principal: Principal, job_ids: Sequence[uuid.UUID]) -> None:
        """程序指明要这些记录并读走了地址：成功有地址的视频与成片各记一次下载，同一人同一条只记
        一次；哪些记录算数由实现判断，调用方把读到的都传进来。"""
        ...

    async def program_listed(self, principal: Principal, job_ids: Sequence[uuid.UUID]) -> None:
        """程序没有指明范围、翻列表读到了这些记录的地址：只记读的人自己的。"""
        ...


__all__ = [
    "ConversationLineage",
    "ProgramTakeaways",
    "ReferenceAssets",
    "RemoteMediaProbe",
    "VoiceSample",
]
