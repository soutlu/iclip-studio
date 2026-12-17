from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import TypedDict

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

from iclip.domains.publishing.models import MetricValues, PublicationStatus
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

    ``day`` 与 ``since`` 是存储归日用的日期（按北京时间，一天一份）；显示日期以 ``capturedAt`` 为准。"""

    day: date
    values: PublicationMetricValues
    added: PublicationMetricValues
    since: date | None
    captured_at: datetime


class PublicationOut(CamelModel):
    id: uuid.UUID
    delivery_video_id: uuid.UUID
    task_id: uuid.UUID
    platform: str
    account: str
    caption: str
    ai_generated: bool
    status: PublicationStatus
    external_url: str | None
    published_at: datetime | None
    error: str | None
    metrics: PublicationMetricsOut | None
    daily: list[PublicationDailyOut]


class PublicationListOut(CamelModel):
    items: list[PublicationOut]


def _values(values: MetricValues) -> PublicationMetricValues:
    return PublicationMetricValues(**values)  # type: ignore[typeddict-item]


def publication_out(view: PublicationView) -> PublicationOut:
    publication = view.publication
    return PublicationOut(
        id=publication.id,
        delivery_video_id=publication.delivery_video_id,
        task_id=publication.task_id,
        platform=publication.platform,
        account=publication.account,
        caption=publication.caption,
        ai_generated=publication.ai_generated,
        status=publication.status,
        external_url=publication.external_url,
        published_at=publication.published_at,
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


__all__ = [
    "PublicationDailyOut",
    "PublicationListOut",
    "PublicationMetricValues",
    "PublicationMetricsOut",
    "PublicationOut",
    "publication_out",
]
