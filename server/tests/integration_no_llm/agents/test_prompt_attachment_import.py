from __future__ import annotations

import json
import uuid
from collections.abc import AsyncGenerator, Mapping
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path

import pytest
from fastapi import FastAPI
from PIL import Image
from pydantic_ai.models import Model
from sqlalchemy import text

from iclip.platform.db.engine import build_engine
from iclip.platform.outbound.guard import FetchFailed
from tests.helpers.agents import AgentSeed, model_builder, seed_agents
from tests.helpers.app import (
    OBJECT_STORE_KEYS,
    TEST_OBJECT_STORE,
    make_client,
    make_runtime_config,
    new_conversation,
    settled,
)
from tests.helpers.auth import login_as_editor
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.model_providers import GOOD_KEY, KeyCheckingProbe
from tests.helpers.pg import connected, reset_database
from tests.helpers.runtime_backed import build_backed_app, config_services_of

AGENT_ID = "storyboard"
BUCKET_BASE = "https://iclip-test.oss-ap-southeast-1.aliyuncs.com"
EXTERNAL = "https://img.example.com/look.jpg?token=abc"
ALREADY_OURS = f"{BUCKET_BASE}/iclip/agent/uploads/{uuid.uuid4()}.png"


def picture() -> bytes:
    out = BytesIO()
    Image.new("RGB", (1200, 1600), "white").save(out, format="PNG")
    return out.getvalue()


@dataclass
class CountingFetch:
    body: bytes = field(default_factory=picture)
    error: Exception | None = None
    calls: list[str] = field(default_factory=list[str])

    async def __call__(self, url: str, *, max_bytes: int) -> bytes:
        self.calls.append(url)
        if self.error is not None:
            raise self.error
        return self.body


@pytest.fixture
def agent_seeds() -> tuple[AgentSeed, ...]:
    return (AgentSeed(AGENT_ID),)


@pytest.fixture
def bucket() -> MemoryObjectStore:
    return MemoryObjectStore(base=BUCKET_BASE)


@pytest.fixture
def fetch() -> CountingFetch:
    return CountingFetch()


@pytest.fixture
async def oss_app(
    base_env: None,
    migrated_pg: str,
    monkeypatch: pytest.MonkeyPatch,
    agent_seeds: tuple[AgentSeed, ...],
    models: Mapping[str, Model],
    bucket: MemoryObjectStore,
    fetch: CountingFetch,
    tmp_path: Path,
) -> AsyncGenerator[FastAPI]:
    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    engine = build_engine(migrated_pg)
    async with engine.begin() as conn:
        await reset_database(conn)
    try:
        built = build_backed_app(
            make_runtime_config(
                object_store=TEST_OBJECT_STORE.model_copy(update={"public_url_base": BUCKET_BASE})
            ),
            engine=engine,
            skill_cache_dir=tmp_path / "skills",
            build_model=model_builder(models),
            credential_probe=KeyCheckingProbe({GOOD_KEY}),
            object_store=bucket,
            image_fetcher=fetch,
        )
        await seed_agents(config_services_of(built), engine, agent_seeds)
        yield built
    finally:
        await engine.dispose()


def image(url: str) -> dict[str, object]:
    return {"type": "image", "source": {"kind": "url", "url": url}}


async def queued_image_urls(pg_url: str, conversation_id: str) -> list[list[str]]:
    async with connected(pg_url) as conn:
        rows = await conn.execute(
            text(
                "SELECT content FROM agent_runtime.agent_jobs "
                "WHERE conversation_id = :cid ORDER BY created_at"
            ),
            {"cid": conversation_id},
        )
        return [
            [part["source"]["url"] for part in json.loads(row[0]) if part["type"] == "image"]
            for row in rows
        ]


async def image_uploads(pg_url: str) -> list[tuple[uuid.UUID, str]]:
    async with connected(pg_url) as conn:
        rows = await conn.execute(
            text("SELECT owner_user_id, url FROM iclip.media_uploads WHERE kind = 'image'")
        )
        return [(row[0], row[1]) for row in rows]


async def test_prompt_attachment_import_passthrough_idempotency_failure_and_regenerate(
    oss_app: FastAPI, pg_url: str, bucket: MemoryObjectStore, fetch: CountingFetch
) -> None:
    async with make_client(oss_app) as client:
        user_id = await login_as_editor(client, pg_url)
        c1 = await new_conversation(client, AGENT_ID)

        # 1) External image is imported and rewritten
        body = {
            "prompt_id": "prm_import",
            "content": [{"type": "text", "text": "照这张"}, image(EXTERNAL)],
        }
        sent = await client.post(f"/conversations/{c1}/prompts", json=body)
        assert sent.status_code == 200, sent.text
        assert fetch.calls == [EXTERNAL]
        (stored,) = [k for k in bucket.objects if k.startswith("iclip/agent/uploads/")]
        new_url = f"{BUCKET_BASE}/{stored}"
        assert stored.endswith(".png")
        assert sent.json()["content"][1]["source"]["url"] == new_url
        assert bucket.metadata[stored] == {"x-oss-meta-uploader": user_id}

        # 2) Resending same prompt_id downloads nothing
        fetch.calls.clear()
        again = await client.post(f"/conversations/{c1}/prompts", json=body)
        assert again.status_code == 200 and again.json()["content"] == sent.json()["content"]
        assert fetch.calls == []
        await settled(client, c1)
        assert await queued_image_urls(pg_url, c1) == [[new_url]]
        assert await image_uploads(pg_url) == [(uuid.UUID(user_id), new_url)]

        # 3) Own-bucket address passes through untouched
        c2 = await new_conversation(client, AGENT_ID)
        ours = await client.post(
            f"/conversations/{c2}/prompts",
            json={"prompt_id": "prm_ours", "content": [image(ALREADY_OURS)]},
        )
        assert ours.status_code == 200
        await settled(client, c2)
        assert fetch.calls == []
        assert await queued_image_urls(pg_url, c2) == [[ALREADY_OURS]]

        # 4) Failed import returns 422 and writes nothing
        c3 = await new_conversation(client, AGENT_ID)
        fetch.error = FetchFailed("对方回了 404")
        failed = await client.post(
            f"/conversations/{c3}/prompts",
            json={"prompt_id": "prm_broken", "content": [image(ALREADY_OURS), image(EXTERNAL)]},
        )
        assert failed.status_code == 422 and "第 2 张附件" in failed.json()["detail"]
        assert await queued_image_urls(pg_url, c3) == []

        # 5) Regenerating with external image imports it
        fetch.error = None
        fetch.calls.clear()
        c4 = await new_conversation(client, AGENT_ID)
        await client.post(
            f"/conversations/{c4}/prompts",
            json={"prompt_id": "prm_first", "content": [{"type": "text", "text": "先问"}]},
        )
        await settled(client, c4)
        edited = await client.post(
            f"/conversations/{c4}/turns/t1:regenerate",
            json={"prompt_id": "prm_edit", "content": [image(EXTERNAL)]},
        )
        assert edited.status_code == 200, edited.text
        await settled(client, c4)
        assert fetch.calls == [EXTERNAL]
        (part,) = edited.json()["content"]
        assert part["type"] == "image" and part["source"]["url"].startswith(
            f"{BUCKET_BASE}/iclip/agent/uploads/"
        )
        assert await queued_image_urls(pg_url, c4) == [[], [part["source"]["url"]]]


async def test_without_an_object_store_an_external_image_is_refused(
    app: FastAPI, pg_url: str
) -> None:
    async with make_client(app) as client:
        await login_as_editor(client, pg_url)
        conversation_id = await new_conversation(client, AGENT_ID)
        sent = await client.post(
            f"/conversations/{conversation_id}/prompts",
            json={"prompt_id": "prm_no_bucket", "content": [image(EXTERNAL)]},
        )

    assert sent.status_code == 422 and "OSS" in sent.json()["detail"]
    assert await queued_image_urls(pg_url, conversation_id) == []
