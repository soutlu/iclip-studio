from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Annotated, TypedDict

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from iclip.common.time import UtcDatetime
from iclip.domains.publishing.buffer import BufferChannel
from iclip.domains.publishing.models import MAX_CAPTION_CHARS, MetricValues, PublicationStatus
from iclip.domains.publishing.service import PublicationView


class CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel, populate_by_name=True, extra="forbid", frozen=True
    )


# 键名即接口字段名；取不到的指标不出现，不写 0。
class PublicationMetricValues(TypedDict, total=False):
    views: int
    reactions: int
    comments: int
    shares: int
    reach: int
    engagementRate: float
    totalTimeWatched: float
    averageTimeWatched: float


class PublicationMetricsOut(CamelModel):
    """最新一份快照：读取时刻与累计值。"""

    captured_at: datetime
    values: PublicationMetricValues


class PublicationDailyOut(CamelModel):
    """一天的累计值，与较上一份快照（``since`` 那天）的新增；第一份的新增就是它的累计值。

    ``added`` 只含播放、点赞、评论、分享、触达与观看总时长，任一边缺失的指标不出现。

    ``day`` 与 ``since`` 是按 UTC+8 归日的日期，一天一份。"""

    day: date
    values: PublicationMetricValues
    added: PublicationMetricValues
    since: date | None
    captured_at: datetime


class PublicationOut(CamelModel):
    """``scheduledAt`` 是定时发布的时间，立即发布与人工录入的记录为 null；``error`` 是失败原因，可原样显示。"""

    id: uuid.UUID
    delivery_id: uuid.UUID
    task_id: uuid.UUID
    platform: str
    account: str
    caption: str
    ai_generated: bool
    status: PublicationStatus
    external_url: str | None
    published_at: datetime | None
    scheduled_at: datetime | None
    error: str | None
    metrics: PublicationMetricsOut | None
    daily: list[PublicationDailyOut]


class PublicationListOut(CamelModel):
    items: list[PublicationOut]


class PublishIn(CamelModel):
    """``scheduledAt`` 不给即立即发布；给了须带时区，取到秒。``caption`` 可为空。"""

    delivery_id: uuid.UUID
    channel_id: str
    # 上限由发布服务检查，这里只写进合同，供前端读取
    caption: Annotated[str, Field(json_schema_extra={"maxLength": MAX_CAPTION_CHARS})]
    ai_generated: bool
    scheduled_at: UtcDatetime | None = None


class PublicationEnvelope(CamelModel):
    """发起发布的答复：刚记下的发布记录，此时还没有数据。"""

    publication: PublicationOut


class PublishingChannelOut(CamelModel):
    """一个可以发布的 TikTok 账号；``avatarUrl`` 没有头像时为 null。"""

    id: str
    name: str
    avatar_url: str | None


class PublishingChannelListOut(CamelModel):
    items: list[PublishingChannelOut]


def _values(values: MetricValues) -> PublicationMetricValues:
    return PublicationMetricValues(**values)  # type: ignore[typeddict-item]


def publication_out(view: PublicationView) -> PublicationOut:
    publication = view.publication
    return PublicationOut(
        id=publication.id,
        delivery_id=publication.delivery_id,
        task_id=publication.task_id,
        platform=publication.platform,
        account=publication.account,
        caption=publication.caption,
        ai_generated=publication.ai_generated,
        status=publication.status,
        external_url=publication.external_url,
        published_at=publication.published_at,
        scheduled_at=publication.scheduled_at,
        error=publication.error,
        metrics=None
        if view.latest is None
        else PublicationMetricsOut(
            captured_at=view.latest.captured_at, values=_values(view.latest.values)
        ),
        daily=[
            PublicationDailyOut(
                day=item.day,
                values=_values(item.values),
                added=_values(item.added),
                since=item.since,
                captured_at=item.captured_at,
            )
            for item in view.daily
        ],
    )


def channel_out(channel: BufferChannel) -> PublishingChannelOut:
    return PublishingChannelOut(
        id=channel.id, name=channel.shown_name, avatar_url=channel.avatar or None
    )


__all__ = [
    "PublicationDailyOut",
    "PublicationEnvelope",
    "PublicationListOut",
    "PublicationMetricValues",
    "PublicationMetricsOut",
    "PublicationOut",
    "PublishIn",
    "PublishingChannelListOut",
    "PublishingChannelOut",
    "channel_out",
    "publication_out",
]
