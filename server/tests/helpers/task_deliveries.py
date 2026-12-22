from __future__ import annotations

from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.helpers.app import OBJECT_STORE_KEYS, TEST_OBJECT_STORE, make_runtime_config
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.model_providers import GOOD_KEY, KeyCheckingProbe
from tests.helpers.pg import connected
from tests.helpers.runtime_backed import build_backed_app


def build_uploads_app(
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    bucket: MemoryObjectStore,
    **options: Any,
) -> FastAPI:
    """配了对象存储的应用，交付时能上传视频；上传的内容落在 ``bucket`` 里。``options`` 原样传给
    ``build_backed_app``。"""

    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    return build_backed_app(
        make_runtime_config(object_store=TEST_OBJECT_STORE),
        engine=engine,
        object_store=bucket,
        credential_probe=KeyCheckingProbe({GOOD_KEY}),
        **options,
    )


async def upload_file(
    client: httpx.AsyncClient,
    bucket: MemoryObjectStore,
    content: bytes,
    *,
    content_type: str = "video/mp4",
    ext: str = "mp4",
) -> dict[str, Any]:
    """直传一个文件并确认，交回台账里的那条。内容各不相同，免得视频按 MD5 去重。"""

    signed = await client.post(
        "/uploads/sign", json={"contentType": content_type, "width": 1200, "height": 1600}
    )
    assert signed.status_code == 200, signed.text
    upload_id = signed.json()["uploadId"]
    await bucket.put_public_object(
        object_key=f"iclip/agent/uploads/{upload_id}.{ext}",
        content=content,
        content_type=content_type,
    )
    confirmed = await client.post(f"/uploads/{upload_id}/confirm")
    assert confirmed.status_code == 200, confirmed.text
    return confirmed.json()


async def replace_video_with_link(pg_url: str, delivery_id: str, url: str) -> None:
    """把一版交付的视频换成交付链接。"""

    async with connected(pg_url) as conn:
        await conn.execute(
            text(
                "UPDATE iclip.task_deliveries SET delivery_url = :url, upload_id = NULL,"
                " video_url = NULL, file_name = NULL, size_bytes = NULL, duration_ms = NULL"
                " WHERE id = :id"
            ),
            {"id": delivery_id, "url": url},
        )


__all__ = ["build_uploads_app", "replace_video_with_link", "upload_file"]
