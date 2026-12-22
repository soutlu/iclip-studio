from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from iclip.common.time import business_today
from iclip.domains.identity.infra_sql import users_named
from iclip.domains.publishing.infra_sql import published_delivery_ids
from iclip.domains.tasks.infra_sql import SqlTaskRepository
from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.task_deliveries import upload_file

STYLE_NO = "DEMO24001W"

URL = "/tasks"


def future(days: int = 7) -> date:
    return business_today() + timedelta(days=days)


def draft_body(**overrides: Any) -> dict[str, Any]:
    """一份可以直接提交的完整内容（HTTP 形状）。"""

    body: dict[str, Any] = {
        "products": [{"styleNo": STYLE_NO, "color": "BLACK"}],
        "deliveryType": "finished_video",
        "productionMethod": "ai",
        "businessLine": "mkt",
        "deadline": future().isoformat(),
        "description": "三十秒的上身效果",
        "country": "US",
        "platform": "TikTok",
        "durationSeconds": 30,
        "referenceUrls": [],
    }
    body.update(overrides)
    return body


async def create(
    client: httpx.AsyncClient, *, task_id: uuid.UUID | None = None, **body: Any
) -> httpx.Response:
    return await client.post(URL, json={"id": str(task_id or uuid.uuid4()), **draft_body(**body)})


async def drafted(client: httpx.AsyncClient, **body: Any) -> dict[str, Any]:
    response = await create(client, **body)
    assert response.status_code == 201, response.text
    return response.json()["task"]


async def submitted(client: httpx.AsyncClient, **body: Any) -> dict[str, Any]:
    response = await create(client, submit=True, **body)
    assert response.status_code == 201, response.text
    task = response.json()["task"]
    assert task["status"] == "submitted"
    return task


# 以调用方看到的待验收版本为条件的动作
_VERSIONED = frozenset({"accept", "request-changes", "withdraw-delivery"})


async def act(client: httpx.AsyncClient, task_id: str, action: str, **body: Any) -> dict[str, Any]:
    """做一个动作并要求成功；交付版本上的动作没给 ``expectedVersion`` 时先读出当前待验收的版本号。"""

    if action in _VERSIONED and "expectedVersion" not in body:
        current = (await client.get(f"{URL}/{task_id}")).json()["task"]
        body["expectedVersion"] = current["deliveries"][-1]["version"]
    response = await client.post(f"{URL}/{task_id}/{action}", json=body or None)
    assert response.status_code == 200, response.text
    return response.json()["task"]


async def withdraw(client: httpx.AsyncClient, *task_ids: str) -> list[dict[str, Any]]:
    """把这些单撤回为草稿并要求成功，按传入顺序返回。"""

    response = await client.post(f"{URL}/withdraw", json={"ids": list(task_ids)})
    assert response.status_code == 200, response.text
    return response.json()["tasks"]


async def producing(
    creator: httpx.AsyncClient, producer: httpx.AsyncClient, **body: Any
) -> dict[str, Any]:
    task = await submitted(creator, **body)
    return await act(producer, task["id"], "claim")


async def deliver_video(
    producer: httpx.AsyncClient,
    bucket: MemoryObjectStore,
    task_id: str,
    name: str = "cut.mp4",
    **extra: Any,
) -> dict[str, Any]:
    upload = await upload_file(producer, bucket, f"cut-{uuid.uuid4()}".encode())
    return await act(
        producer, task_id, "deliver", video={"uploadId": upload["id"], "fileName": name, **extra}
    )


async def delivered(
    creator: httpx.AsyncClient,
    producer: httpx.AsyncClient,
    bucket: MemoryObjectStore,
    **body: Any,
) -> dict[str, Any]:
    task = await producing(creator, producer, **body)
    return await deliver_video(producer, bucket, task["id"])


async def started(
    creator: httpx.AsyncClient, producer: httpx.AsyncClient, bucket: MemoryObjectStore
) -> dict[str, Any]:
    """进行中且已开始制作的单：交付过一版又撤回了交付。"""

    task = await delivered(creator, producer, bucket)
    return await act(producer, task["id"], "withdraw-delivery")


@dataclass(frozen=True)
class People:
    """下单人、制作人（认领后）与旁人三个已登录的编辑者账号。"""

    creator: httpx.AsyncClient
    producer: httpx.AsyncClient
    stranger: httpx.AsyncClient
    creator_id: str
    producer_id: str
    stranger_id: str


@asynccontextmanager
async def people_of(app: FastAPI, pg_url: str) -> AsyncGenerator[People]:
    async with (
        make_client(app) as creator,
        make_client(app) as producer,
        make_client(app) as stranger,
    ):
        ids = [
            await login_as_editor(client, pg_url, username=name)
            for client, name in ((creator, "carol"), (producer, "peter"), (stranger, "sam"))
        ]
        yield People(creator, producer, stranger, *ids)


def task_repository(engine: AsyncEngine) -> SqlTaskRepository:
    """与组合根同样接线的需求单仓储，供绕过服务层的测试直接调用。"""

    return SqlTaskRepository(
        engine, published_deliveries=published_delivery_ids(), users_named=users_named
    )


async def insert_task(
    conn: AsyncConnection,
    *,
    creator: uuid.UUID,
    status: str = "draft",
    producer: uuid.UUID | None = None,
    title: str | None = None,
    at: datetime | None = None,
) -> uuid.UUID:
    """直接写库造一张单（不经过状态机），给需求单之外的测试铺数据用。"""

    task_id = uuid.uuid4()
    moment = at or datetime.now(UTC)
    await conn.execute(
        text(
            "INSERT INTO iclip.tasks (id, status, title, creator_user_id, producer_user_id,"
            " delivery_type, production_method, created_at, updated_at)"
            " VALUES (:id, :status, :title, :creator, :producer, 'finished_video', 'ai', :at, :at)"
        ),
        {
            "id": task_id,
            "status": status,
            "title": title,
            "creator": creator,
            "producer": producer,
            "at": moment,
        },
    )
    await conn.execute(
        text(
            "INSERT INTO iclip.task_products (task_id, position, style_no)"
            " VALUES (:id, 0, :style_no)"
        ),
        {"id": task_id, "style_no": STYLE_NO},
    )
    return task_id


__all__ = [
    "STYLE_NO",
    "URL",
    "People",
    "act",
    "create",
    "deliver_video",
    "delivered",
    "draft_body",
    "drafted",
    "future",
    "insert_task",
    "people_of",
    "producing",
    "started",
    "submitted",
    "task_repository",
    "withdraw",
]
