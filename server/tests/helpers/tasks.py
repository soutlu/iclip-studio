from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx

from iclip.domains.tasks.models import STATUS_DRAFT, Task, TaskStatus
from iclip.domains.tasks.schemas import TaskInputs

STYLE_NO = "DEMO24001W"


def make_inputs(**overrides: Any) -> TaskInputs:
    fields: dict[str, Any] = {
        "products": [{"style_no": STYLE_NO}],
        "creative_requirement": "三十秒的上身效果",
    }
    fields.update(overrides)
    return TaskInputs(**fields)


def future(days: int = 7) -> datetime:
    return datetime.now(UTC) + timedelta(days=days)


URL = "/tasks"

INPUTS = {
    "products": [
        {
            "style_no": STYLE_NO,
            "name": "秋冬长靴",
            "brand": "品牌甲",
            "category": "鞋靴",
            "color_name": "黑色",
            "image_oss_urls": ["https://example.com/product.jpg"],
        },
        {
            "style_no": "DEMO24002W",
            "name": "同系列短靴",
            "brand": "品牌甲",
            "category": "鞋靴",
            "color_name": "棕色",
            "image_oss_urls": [],
        },
    ],
    "video_spec": {
        "platform": "douyin",
        "video_type": "product_showcase",
        "content_type": "short_video",
        "resolution": "1080p",
        "aspect_ratio": "9:16",
        "duration_seconds": 30,
    },
    "creative_requirement": "三十秒的上身效果",
    "reference_image_oss_urls": {
        "model": ["https://example.com/model.jpg"],
        "outfit": [],
        "prop": [],
    },
    "reference_video_oss_url": None,
}


async def create(client: httpx.AsyncClient, **body: object) -> httpx.Response:
    return await client.post(
        URL,
        json={
            "title": "秋冬新品短视频",
            "inputs": INPUTS,
            "deadline": future().isoformat(),
            **body,
        },
    )


def make_task(
    *,
    status: TaskStatus = STATUS_DRAFT,
    creator_user_id: uuid.UUID | None = None,
    inputs: TaskInputs | None = None,
    deadline: datetime | None = None,
    title: str = "秋冬新品短视频",
    priority: int = 0,
    assignee_user_ids: tuple[uuid.UUID, ...] = (),
) -> Task:
    now = datetime.now(UTC)
    return Task(
        id=uuid.uuid4(),
        title=title,
        status=status,
        priority=priority,
        deadline=deadline
        if deadline is not None
        else (None if status == STATUS_DRAFT else future()),
        creator_user_id=creator_user_id or uuid.uuid4(),
        inputs=inputs or make_inputs(),
        created_at=now,
        updated_at=now,
        assignee_user_ids=assignee_user_ids,
    )


__all__ = [
    "INPUTS",
    "STYLE_NO",
    "URL",
    "create",
    "future",
    "make_inputs",
    "make_task",
]
