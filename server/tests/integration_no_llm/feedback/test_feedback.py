from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncGenerator, Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest
from agent_runtime.plugins.base import PluginBinder, PluginRegistry
from fastapi import FastAPI
from procrastinate.testing import InMemoryConnector
from pydantic_ai.models import Model
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine
from structlog.testing import capture_logs

from iclip.config import FeishuFeedbackSection
from iclip.domains.feedback.feishu import OPEN_API_URL
from iclip.domains.feedback.infra_sql import SqlFeedbackRepository
from iclip.domains.feedback.models import Feedback, FeedbackContent
from iclip.domains.feedback.queue import NOTIFY_TASK, FeedbackQueue
from tests.helpers.agents import CONVERSABLE_SEEDS, AgentSeed, model_builder, seed_agents
from tests.helpers.app import (
    OBJECT_STORE_KEYS,
    TEST_OBJECT_STORE,
    make_client,
    make_runtime_config,
)
from tests.helpers.auth import (
    login_as_editor,
    register_and_login,
    set_display_name_in_db,
    set_roles_in_db,
)
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.model_providers import GOOD_KEY, KeyCheckingProbe
from tests.helpers.runtime_backed import build_backed_app, config_services_of
from tests.helpers.task_deliveries import upload_file

WEBHOOK_URL = "https://open.feishu.example/hook/test-token"
SECRET = "test-secret"
PROMPT = "prompt-7f3a"

Row = dict[str, Any]


@pytest.fixture
def agent_seeds() -> tuple[AgentSeed, ...]:
    return CONVERSABLE_SEEDS


@pytest.fixture
def connector() -> InMemoryConnector:
    return InMemoryConnector()


@pytest.fixture
def cards() -> list[dict[str, Any]]:
    return []


@pytest.fixture
def bucket() -> MemoryObjectStore:
    return MemoryObjectStore()


@pytest.fixture
async def feishu_app(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    models: Mapping[str, Model],
    runtime_plugins: PluginRegistry | PluginBinder,
    connector: InMemoryConnector,
    cards: list[dict[str, Any]],
    bucket: MemoryObjectStore,
    tmp_path: Path,
) -> FastAPI:
    async def fetch(url: str, *, max_bytes: int) -> bytes:
        content, _ = bucket.objects[url.removeprefix(f"{bucket.base}/")]
        return content

    def feishu(request: httpx.Request) -> httpx.Response:
        if str(request.url) == f"{OPEN_API_URL}/auth/v3/tenant_access_token/internal":
            return httpx.Response(200, json={"code": 0, "tenant_access_token": "test-token"})
        if str(request.url) == f"{OPEN_API_URL}/im/v1/images":
            (name,) = (name for name in ("first", "second") if name.encode() in request.content)
            return httpx.Response(200, json={"code": 0, "data": {"image_key": f"img_{name}"}})
        assert str(request.url) == WEBHOOK_URL
        cards.append(json.loads(request.content)["card"])
        return httpx.Response(200, json={"code": 0, "data": {}, "msg": "success"})

    monkeypatch.setenv("FEISHU_FEEDBACK_WEBHOOK_URL", WEBHOOK_URL)
    monkeypatch.setenv("FEISHU_FEEDBACK_SECRET", SECRET)
    monkeypatch.setenv("FEISHU_APP_ID", "test-app-id")
    monkeypatch.setenv("FEISHU_APP_SECRET", "test-app-secret")
    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    config = make_runtime_config(object_store=TEST_OBJECT_STORE).model_copy(
        update={"feishu_feedback": FeishuFeedbackSection()}
    )
    built = build_backed_app(
        config,
        engine=engine,
        object_store=bucket,
        build_model=model_builder(models),
        credential_probe=KeyCheckingProbe({GOOD_KEY}),
        plugins=runtime_plugins,
        skill_cache_dir=tmp_path / "skills",
        queue_connector=connector,
        image_fetcher=fetch,
        feishu_transport=httpx.MockTransport(feishu),
    )
    await seed_agents(config_services_of(built), engine, CONVERSABLE_SEEDS)
    return built


@pytest.fixture
def queue(feishu_app: FastAPI) -> FeedbackQueue:
    found = feishu_app.state.feedback.queue
    assert found is not None
    return found


@pytest.fixture
async def owner(feishu_app: FastAPI, pg_url: str) -> AsyncGenerator[httpx.AsyncClient]:
    async with make_client(feishu_app) as client:
        await login_as_editor(client, pg_url)
        await set_display_name_in_db(pg_url, "logan@example.com", "陈一")
        yield client


async def new_conversation(client: httpx.AsyncClient, title: str = "春季新品") -> str:
    response = await client.post("/conversations", json={"agentId": "storyboard", "title": title})
    assert response.status_code == 201, response.text
    return response.json()["conversation"]["id"]


async def submit(
    client: httpx.AsyncClient, conversation_id: str, prompt_id: str = PROMPT, **body: Any
) -> httpx.Response:
    return await client.put(
        f"/conversations/{conversation_id}/feedback/{prompt_id}",
        json={"turn": 3, "tags": [], **body},
    )


async def rows(engine: AsyncEngine) -> list[Row]:
    async with engine.connect() as conn:
        result = await conn.execute(
            text(
                "SELECT id, conversation_id, prompt_id, turn, user_id, tags, comment, images,"
                " error, created_at, updated_at FROM iclip.conversation_feedback ORDER BY created_at"
            )
        )
        return [dict(row) for row in result.mappings()]


def notify_jobs(connector: InMemoryConnector) -> list[dict[str, Any]]:
    return [job for job in connector.jobs.values() if job["task_name"] == NOTIFY_TASK]


def settle(connector: InMemoryConnector) -> None:
    """模拟 worker 已把排着的推送任务都执行完。"""

    for job in notify_jobs(connector):
        job["status"] = "succeeded"


def card_lines(card: dict[str, Any]) -> list[str]:
    return [element["text"]["content"] for element in card["elements"] if element["tag"] == "div"]


async def test_owner_saves_feedback_and_a_resubmission_overwrites_it(
    owner: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    conversation_id = await new_conversation(owner)

    first = await submit(owner, conversation_id, tags=["good"])
    assert first.status_code == 204, first.text
    (saved,) = await rows(engine)
    assert {key: saved[key] for key in ("prompt_id", "turn", "tags", "comment", "error")} == {
        "prompt_id": PROMPT,
        "turn": 3,
        "tags": ["good"],
        "comment": None,
        "error": None,
    }
    assert str(saved["conversation_id"]) == conversation_id

    second = await submit(
        owner,
        conversation_id,
        turn=4,
        tags=["error", "misunderstood"],
        comment="  卡住了  ",
        error="RuntimeError: 超时",
    )
    assert second.status_code == 204, second.text
    (overwritten,) = await rows(engine)
    assert overwritten["id"] == saved["id"]
    assert overwritten["created_at"] == saved["created_at"]
    assert overwritten["updated_at"] > saved["updated_at"]
    assert {key: overwritten[key] for key in ("turn", "tags", "comment", "error")} == {
        "turn": 4,
        "tags": ["misunderstood", "error"],
        "comment": "卡住了",
        "error": "RuntimeError: 超时",
    }

    regenerated = await submit(owner, conversation_id, prompt_id="prompt-8b2c", tags=["good"])
    assert regenerated.status_code == 204
    assert len(await rows(engine)) == 2

    refused = await submit(owner, conversation_id, tags=["good", "error"])
    assert refused.status_code == 422
    assert (
        await owner.put(
            f"/conversations/{conversation_id}/feedback/{'p' * 129}",
            json={"turn": 1, "tags": ["good"]},
        )
    ).status_code == 422


async def test_only_the_owner_may_submit(
    feishu_app: FastAPI, owner: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    conversation_id = await new_conversation(owner)

    async with make_client(feishu_app) as stranger:
        await login_as_editor(stranger, pg_url, username="mallory")
        assert (await submit(stranger, conversation_id, tags=["good"])).status_code == 404
        assert (await submit(stranger, str(uuid.uuid4()), tags=["good"])).status_code == 404
    async with make_client(feishu_app) as governor:
        await register_and_login(governor, username="gov", email="gov@example.com")
        await set_roles_in_db(pg_url, "gov@example.com", ["root"])
        assert (await submit(governor, conversation_id, tags=["good"])).status_code == 403
    assert await rows(engine) == []


async def test_new_issue_content_is_queued_and_pushed_as_a_card(
    owner: httpx.AsyncClient,
    engine: AsyncEngine,
    connector: InMemoryConnector,
    queue: FeedbackQueue,
    cards: list[dict[str, Any]],
) -> None:
    conversation_id = await new_conversation(owner)

    assert (await submit(owner, conversation_id, tags=["good"])).status_code == 204
    assert notify_jobs(connector) == []

    assert (
        await submit(owner, conversation_id, tags=["good"], comment="片尾太长")
    ).status_code == 204
    (job,) = notify_jobs(connector)
    (saved,) = await rows(engine)
    assert job["args"] == {"feedback_id": str(saved["id"])}
    assert job["queueing_lock"] == f"feedback-notify:{saved['id']}"

    # 任务还在等时补一句：不再排第二个，也不算排队失败，执行时读到的是最新内容
    with capture_logs() as logs:
        follow_up = await submit(
            owner, conversation_id, tags=["storyboard"], comment="片尾太长，分镜也乱"
        )
    assert follow_up.status_code == 204
    assert [log for log in logs if log["log_level"] == "error"] == []
    assert len(notify_jobs(connector)) == 1

    await queue.run_notify(job["args"]["feedback_id"])
    (card,) = cards
    assert card_lines(card) == [
        "反馈人：陈一",
        "任务：春季新品（第 3 轮）",
        "标签：分镜不满意",
        "说明：片尾太长，分镜也乱",
    ]
    settle(connector)

    assert (
        await submit(owner, conversation_id, tags=["storyboard"], comment="片尾太长，分镜也乱")
    ).status_code == 204
    assert (
        await submit(
            owner, conversation_id, tags=["storyboard", "suggestion"], comment="片尾太长，分镜也乱"
        )
    ).status_code == 204
    assert len(notify_jobs(connector)) == 1

    assert (
        await submit(owner, conversation_id, tags=["storyboard"], comment="再补一句")
    ).status_code == 204
    assert len(notify_jobs(connector)) == 2


async def test_images_are_saved_and_each_new_one_is_pushed_again(
    owner: httpx.AsyncClient,
    engine: AsyncEngine,
    connector: InMemoryConnector,
    queue: FeedbackQueue,
    cards: list[dict[str, Any]],
    bucket: MemoryObjectStore,
) -> None:
    conversation_id = await new_conversation(owner)

    async def image(content: bytes) -> dict[str, Any]:
        return await upload_file(owner, bucket, content, content_type="image/png", ext="png")

    first, second = await image(b"first"), await image(b"second")
    only_image = await submit(owner, conversation_id, imageUploadIds=[first["id"]])
    assert only_image.status_code == 204, only_image.text
    (saved,) = await rows(engine)
    assert saved["images"] == [first["url"]]
    (job,) = notify_jobs(connector)
    settle(connector)

    both = [second["id"], first["id"]]
    assert (await submit(owner, conversation_id, imageUploadIds=both)).status_code == 204
    (saved,) = await rows(engine)
    assert saved["images"] == [second["url"], first["url"]]
    assert len(notify_jobs(connector)) == 2
    await queue.run_notify(job["args"]["feedback_id"])
    (card,) = cards
    (images,) = (element for element in card["elements"] if element["tag"] == "img_combination")
    assert images["img_list"] == [{"img_key": "img_second"}, {"img_key": "img_first"}]
    settle(connector)

    assert (await submit(owner, conversation_id, imageUploadIds=[first["id"]])).status_code == 204
    (saved,) = await rows(engine)
    assert saved["images"] == [first["url"]]
    assert len(notify_jobs(connector)) == 2


async def test_only_images_uploaded_by_the_owner_can_be_attached(
    feishu_app: FastAPI,
    owner: httpx.AsyncClient,
    engine: AsyncEngine,
    bucket: MemoryObjectStore,
    pg_url: str,
) -> None:
    conversation_id = await new_conversation(owner)
    mine = await upload_file(owner, bucket, b"mine", content_type="image/png", ext="png")
    video = await upload_file(owner, bucket, b"video")
    async with make_client(feishu_app) as stranger:
        await login_as_editor(stranger, pg_url, username="mallory")
        theirs = await upload_file(stranger, bucket, b"theirs", content_type="image/png", ext="png")

    for refused in (theirs["id"], video["id"], str(uuid.uuid4())):
        response = await submit(owner, conversation_id, imageUploadIds=[mine["id"], refused])
        assert response.status_code == 422, response.text
        assert response.json()["detail"] == "图片须为本人上传的图片"
    assert await rows(engine) == []


async def test_a_job_for_feedback_without_issue_content_sends_nothing(
    owner: httpx.AsyncClient,
    engine: AsyncEngine,
    connector: InMemoryConnector,
    queue: FeedbackQueue,
    cards: list[dict[str, Any]],
) -> None:
    conversation_id = await new_conversation(owner)
    assert (await submit(owner, conversation_id, tags=["error"])).status_code == 204
    (job,) = notify_jobs(connector)
    assert (await submit(owner, conversation_id, tags=["good"])).status_code == 204

    await queue.run_notify(job["args"]["feedback_id"])
    await queue.run_notify(str(uuid.uuid4()))
    assert cards == []


async def test_two_concurrent_first_submissions_push_once(engine: AsyncEngine) -> None:
    repo = SqlFeedbackRepository(engine)
    conversation_id = uuid.uuid4()
    now = datetime.now(UTC)

    def submitted() -> Feedback:
        return Feedback(
            id=uuid.uuid4(),
            conversation_id=conversation_id,
            prompt_id=PROMPT,
            turn=1,
            user_id=uuid.uuid4(),
            content=FeedbackContent(tags=("error",), comment="卡住了"),
            error=None,
            created_at=now,
            updated_at=now,
        )

    results = await asyncio.gather(*(repo.put(submitted()) for _ in range(4)))
    assert sorted(notify for _, notify in results) == [False, False, False, True]
    assert len({saved.id for saved, _ in results}) == 1
    assert len(await rows(engine)) == 1


async def test_without_feishu_feedback_is_saved_but_not_queued(
    app: FastAPI, client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    assert app.state.feedback.queue is None
    await login_as_editor(client, pg_url)
    conversation_id = await new_conversation(client)
    assert (await submit(client, conversation_id, tags=["error"])).status_code == 204
    assert len(await rows(engine)) == 1
