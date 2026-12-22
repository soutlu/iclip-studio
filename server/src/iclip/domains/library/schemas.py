from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel, populate_by_name=True, extra="forbid", frozen=True
    )


class ScriptCutOut(CamelModel):
    """一镜：起止秒、正文、正文里引用的参考图编号（``@ImageN`` 的 N，按首次出现顺序）。"""

    start: float
    end: float
    prompt: str
    image_indexes: list[int]


class ScriptOut(CamelModel):
    """结构化的镜头组：全局设定加逐镜时间线。"""

    global_settings: str
    timeline: list[ScriptCutOut]


class TakeOut(CamelModel):
    """一版素材片对应的出片：参数与脚本照出片那一刻的请求。合成沿原作取，原作可以在祖先对话里。"""

    id: uuid.UUID
    model: str | None
    aspect_ratio: str | None
    seconds: int | None
    resolution: str | None
    generate_audio: bool | None
    prompt: str
    script: ScriptOut | None
    reference_image_urls: list[str]


class FaceOut(CamelModel):
    """一版素材片的版本头：卡面放的那一版，也是详情里每一版的公共部分。"""

    kind: Literal["take", "composite"]
    job_id: uuid.UUID
    output_url: str
    watermark_output_url: str | None
    duration_ms: int | None
    finished_at: datetime
    user_name: str | None


class VersionOut(FaceOut):
    """详情里的一版：版本头加它对应的出片。"""

    take: TakeOut


class ShotGroupOut(CamelModel):
    """卡里的一个镜头组：有镜号的按镜号成组；没有镜号的是一条出片连同同原作的合成。"""

    shot_index: int | None
    versions: list[VersionOut]


class LibraryVideoOut(CamelModel):
    """资料库的一张素材卡：一段对话的分镜，装着这段对话读得到的全部素材片（自己的加继承来的）；
    不挂对话的出片一条一张卡，同原作的合成跟着它。"""

    id: uuid.UUID
    conversation_id: uuid.UUID | None
    can_open_conversation: bool
    title: str | None
    agent_id: str | None
    task_id: uuid.UUID | None
    user_name: str | None
    group_count: int
    version_count: int
    face: FaceOut
    take: TakeOut


class LibraryVideosOut(CamelModel):
    items: list[LibraryVideoOut]
    next_cursor: str | None
    total: int | None


class LibraryVideoDetailOut(CamelModel):
    video: LibraryVideoOut
    groups: list[ShotGroupOut]
    can_make_same: bool


class FilmPerformanceOut(CamelModel):
    """成片发布后的播放数据：``views`` 是最新的累计播放；``multiple`` 是播放相对账号平时的倍数，账号此前的
    视频太少、算不出平时的播放时为空。"""

    views: int
    multiple: float | None


class WholeFilmOut(CamelModel):
    """资料库的一条成片：一张需求单最后验收通过的那一版交付。

    ``userName`` 是交付人；``deliveryId`` 是这一版的 id，发布记录按它认；没有发布或还没有取到播放时
    ``performance`` 为空。"""

    task_id: uuid.UUID
    task_number: int
    title: str | None
    delivery_id: uuid.UUID
    version: int
    url: str
    file_name: str
    size_bytes: int
    duration_ms: int | None
    delivered_at: datetime
    user_name: str | None
    performance: FilmPerformanceOut | None


class WholeFilmsOut(CamelModel):
    items: list[WholeFilmOut]
    next_cursor: str | None
    total: int | None


class HitCasesOut(CamelModel):
    items: list[WholeFilmOut]


class LibraryAuthorOut(CamelModel):
    user_name: str
    count: int


class LibraryAuthorsOut(CamelModel):
    items: list[LibraryAuthorOut]


__all__ = [
    "FaceOut",
    "FilmPerformanceOut",
    "HitCasesOut",
    "LibraryAuthorOut",
    "LibraryAuthorsOut",
    "LibraryVideoDetailOut",
    "LibraryVideoOut",
    "LibraryVideosOut",
    "ScriptCutOut",
    "ScriptOut",
    "ShotGroupOut",
    "TakeOut",
    "VersionOut",
    "WholeFilmOut",
    "WholeFilmsOut",
]
