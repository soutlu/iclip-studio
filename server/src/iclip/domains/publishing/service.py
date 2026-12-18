from __future__ import annotations

import math
import uuid
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Final

from iclip.common.errors import Conflict, NotFound, ValidationFailed
from iclip.common.time import business_date
from iclip.domains.publishing.models import (
    COUNT_METRICS,
    METRIC_KEYS,
    PUBLICATION_STATUSES,
    DailyMetrics,
    MetricSnapshot,
    Publication,
    PublicationStatus,
    daily_series,
)
from iclip.domains.publishing.repository import PublicationRepository
from iclip.domains.tasks.public import Task

MAX_DELIVERY_IDS: Final = 100

DeliveryTaskOf = Callable[[uuid.UUID], Awaitable[Task | None]]
"""按交付版本 id 取它所属的需求单，没有这一版为 None。"""


@dataclass(frozen=True, slots=True)
class PublicationView:
    """读接口的一条：发布记录、最新一份快照与按日序列。"""

    publication: Publication
    latest: MetricSnapshot | None
    daily: tuple[DailyMetrics, ...]


def _checked_metrics(values: Mapping[str, object]) -> dict[str, int | float]:
    checked: dict[str, int | float] = {}
    for key, value in values.items():
        if key not in METRIC_KEYS:
            raise ValidationFailed(f"未知的指标：{key}")
        if isinstance(value, bool) or not isinstance(value, int | float):
            raise ValidationFailed(f"指标 {key} 须为数字")
        if not math.isfinite(value) or value < 0:
            raise ValidationFailed(f"指标 {key} 须为非负数")
        if key in COUNT_METRICS:
            if isinstance(value, float) and not value.is_integer():
                raise ValidationFailed(f"指标 {key} 须为整数")
            checked[key] = int(value)
        else:
            checked[key] = float(value)
    return checked


class PublicationService:
    """交付版本的发布记录与每日数据。写入方法不经 HTTP：人工录入由运维脚本调用，快照由取数任务调用；经 Buffer
    发起发布见 ``PublishService``。"""

    def __init__(self, repo: PublicationRepository, *, delivery_task_of: DeliveryTaskOf) -> None:
        self._repo = repo
        self._delivery_task_of = delivery_task_of

    async def record_publication(
        self,
        *,
        delivery_id: uuid.UUID,
        platform: str,
        account: str,
        caption: str,
        ai_generated: bool,
        status: PublicationStatus,
        created_by: uuid.UUID,
        provider_post_id: str | None = None,
        external_url: str | None = None,
        published_at: datetime | None = None,
        error: str | None = None,
    ) -> Publication:
        """给一版交付记一条发布。

        这一版不存在抛 ``NotFound``；没带视频、不是验收通过的版本、或这一版已有记录时抛 ``Conflict``。
        """

        if status not in PUBLICATION_STATUSES:
            raise ValidationFailed(f"未知的发布状态：{status}")
        task = await self._delivery_task_of(delivery_id)
        delivery = (
            None
            if task is None
            else next((item for item in task.deliveries if item.id == delivery_id), None)
        )
        if task is None or delivery is None:
            raise NotFound("交付版本不存在")
        if delivery.video is None:
            raise Conflict("该版本没有视频，不能发布")
        if delivery.outcome != "accepted":
            raise Conflict("只有验收通过的版本可以发布")
        now = datetime.now(UTC)
        publication = Publication(
            id=uuid.uuid4(),
            delivery_id=delivery_id,
            task_id=task.id,
            platform=platform,
            account=account,
            caption=caption,
            ai_generated=ai_generated,
            status=status,
            channel_id=None,
            provider_post_id=provider_post_id,
            external_url=external_url,
            published_at=published_at,
            scheduled_at=None,
            post_requested_at=None,
            error=error,
            created_by=created_by,
            created_at=now,
            updated_at=now,
        )
        if not await self._repo.insert(publication):
            raise Conflict("该视频已有发布记录")
        return publication

    async def record_snapshot(
        self,
        publication_id: uuid.UUID,
        metrics: Mapping[str, int | float],
        captured_at: datetime,
    ) -> MetricSnapshot:
        """记一次累计值快照。日期取 ``captured_at`` 在 UTC+8 的那一天，同一天再记覆盖当天那条。

        取不到的指标不要传，不要写 0；未知指标、非数字或负数抛 ``ValidationFailed``。
        """

        if captured_at.tzinfo is None:
            raise ValidationFailed("读取时刻须带时区")
        if await self._repo.get(publication_id) is None:
            raise NotFound("发布记录不存在")
        snapshot = MetricSnapshot(
            day=business_date(captured_at),
            values=_checked_metrics(metrics),
            captured_at=captured_at,
        )
        await self._repo.put_snapshot(publication_id, snapshot)
        return snapshot

    async def for_task(self, task_id: uuid.UUID) -> tuple[PublicationView, ...]:
        return await self._views(await self._repo.list_by_task(task_id))

    async def for_deliveries(
        self, delivery_ids: Sequence[uuid.UUID]
    ) -> tuple[PublicationView, ...]:
        if len(delivery_ids) > MAX_DELIVERY_IDS:
            raise ValidationFailed(f"deliveryId 一次最多 {MAX_DELIVERY_IDS} 个")
        return await self._views(await self._repo.list_by_deliveries(delivery_ids))

    async def _views(self, publications: Sequence[Publication]) -> tuple[PublicationView, ...]:
        snapshots = await self._repo.snapshots([publication.id for publication in publications])
        views: list[PublicationView] = []
        for publication in publications:
            found = snapshots.get(publication.id, ())
            views.append(
                PublicationView(
                    publication=publication,
                    latest=found[-1] if found else None,
                    daily=daily_series(found),
                )
            )
        return tuple(views)


__all__ = ["MAX_DELIVERY_IDS", "DeliveryTaskOf", "PublicationService", "PublicationView"]
