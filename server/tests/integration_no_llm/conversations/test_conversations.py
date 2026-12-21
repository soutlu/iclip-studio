from __future__ import annotations

import asyncio
import json
import uuid

import httpx
import pytest
from agent_runtime.harness.step_store_pg import PgStepStore
from fastapi import FastAPI
from procrastinate.testing import InMemoryConnector
from pydantic_ai.messages import ModelRequest, ModelResponse, TextPart, UserPromptPart
from pydantic_ai_harness.step_persistence import RunRecord, StepEvent
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.common.errors import NotFound
from iclip.domains.conversations.infra_sql import SqlConversationRepository
from iclip.domains.conversations.repository import (
    MISSING_COLLECTION,
    MISSING_TASK,
    AuditFilter,
)
from iclip.domains.conversations.schemas import DEFAULT_TITLE
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import GenerationOutput
from iclip.platform.media.codec import SOFTWARE
from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.generation import (
    MEDIA_ENVS,
    config_with_media,
    image_request,
    make_job,
    video_request,
)
from tests.helpers.model_providers import GOOD_KEY, KeyCheckingProbe
from tests.helpers.runtime_backed import build_backed_app

URL = "/conversations"
SEARCH = f"{URL}/search"
AGENT_ID = "storyboard"


async def create(client: httpx.AsyncClient, **body: object) -> httpx.Response:
    return await client.post(URL, json={"agentId": AGENT_ID, **body})


async def seed_workspace_files(engine: AsyncEngine, namespace: str, files: dict[str, str]) -> None:
    async with engine.begin() as conn:
        for path, content in files.items():
            await conn.execute(
                text(
                    "INSERT INTO agent_runtime.workspace_files "
                    "(namespace, path, content, version, created_at, updated_at) "
                    "VALUES (:ns, :path, :content, 1, now(), now())"
                ),
                {"ns": namespace, "path": path, "content": content},
            )


def shots_document(*, image_url: str, index: int = 1) -> str:
    return json.dumps(
        {
            "aspect_ratio": "9:16",
            "shots": [
                {
                    "index": index,
                    "prompt": {
                        "global_settings": "人物与门厅保持一致。",
                        "timeline": [
                            {
                                "timestamps": [0, 1.2],
                                "prompt": "全景，平视，固定，她走进门厅 @Image1。",
                                "image_indexes": [1],
                            },
                            {
                                "timestamps": [1.2, 8],
                                "prompt": "她走到窗边 @Image1。",
                                "image_indexes": [1],
                            },
                        ],
                    },
                    "seconds": 8,
                    "image_urls": [image_url],
                }
            ],
        },
        ensure_ascii=False,
    )


async def _title_row(engine: AsyncEngine, conversation_id: str) -> tuple[str, str]:
    async with engine.connect() as conn:
        row = (
            await conn.execute(
                text("SELECT title, title_kind FROM iclip.conversations WHERE id = :id").bindparams(
                    id=uuid.UUID(conversation_id)
                )
            )
        ).one()
    return str(row.title), str(row.title_kind)


async def test_auth_viewer_crud_idempotency_concurrency_and_tombstone_guards(
    app: FastAPI, client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    assert (await create(client)).status_code == 401
    missing = "00000000-0000-0000-0000-000000000000"
    assert (await client.get(f"{URL}/{missing}/workspace/files")).status_code == 401
    assert (
        await client.get(f"{URL}/{missing}/workspace/file", params={"path": "x"})
    ).status_code == 401

    async with make_client(app) as viewer:
        await register_and_login(viewer, username="viewer", email="viewer@example.com")
        await set_roles_in_db(pg_url, "viewer@example.com", ["viewer"])
        assert (await create(viewer)).status_code == 403
        listed_viewer = await viewer.get(SEARCH)
        assert (listed_viewer.status_code, listed_viewer.json()) == (200, {"items": []})

    owner_id = await login_as_editor(client, pg_url)
    owner = uuid.UUID(owner_id)

    # Validation & unknown guards
    assert (await client.post(URL, json={"agentId": ""})).status_code == 422
    assert (await client.post(URL, json={"nope": 1})).status_code == 422
    assert (await client.delete(f"{URL}/{missing}")).status_code == 404
    assert (await client.patch(f"{URL}/{missing}", json={"title": "x"})).status_code == 404

    # Basic open, read, rename, delete
    opened = await create(client)
    assert opened.status_code == 201, opened.text
    conv = opened.json()["conversation"]
    assert (conv["agentId"], conv["lastRunId"]) == (AGENT_ID, None)
    assert conv["title"]
    renamed = await client.patch(f"{URL}/{conv['id']}", json={"title": "开场那段"})
    assert renamed.status_code == 200 and renamed.json()["conversation"]["title"] == "开场那段"
    read_one = await client.get(f"{URL}/{conv['id']}")
    assert read_one.status_code == 200
    assert (read_one.json()["conversation"]["id"], read_one.json()["conversation"]["title"]) == (
        conv["id"],
        "开场那段",
    )
    assert [item["title"] for item in (await client.get(SEARCH)).json()["items"]] == ["开场那段"]
    assert (await client.delete(f"{URL}/{conv['id']}")).status_code == 204
    assert (await client.get(SEARCH)).json()["items"] == []

    # Client-minted ID idempotency & concurrency
    minted = str(uuid.uuid4())
    first_mint = await create(client, id=minted, title="第一幕")
    assert first_mint.status_code == 201 and first_mint.json()["conversation"]["id"] == minted
    again_mint = await create(client, id=minted, title="改了标题")
    assert again_mint.status_code == 200 and again_mint.json()["conversation"]["title"] == "第一幕"

    race_id = str(uuid.uuid4())
    r1, r2 = await asyncio.gather(
        create(client, id=race_id, title="第一次提交"),
        create(client, id=race_id, title="同时提交"),
    )
    assert sorted([r1.status_code, r2.status_code]) == [200, 201]
    assert r1.json()["conversation"] == r2.json()["conversation"]

    # Another user cannot see, rename, delete, or claim minted ID
    async with make_client(app) as other:
        await login_as_editor(other, pg_url, username="maya")
        assert (await other.get(SEARCH)).json()["items"] == []
        assert (await other.get(f"{URL}/{minted}")).status_code == 404
        assert (await other.patch(f"{URL}/{minted}", json={"title": "归我了"})).status_code == 404
        assert (await other.delete(f"{URL}/{minted}")).status_code == 404
        assert (await create(other, id=minted)).status_code == 404
        assert (await other.get(SEARCH)).json()["items"] == []

        # Retained transcript & workspace survive delete; tombstone cannot be reassigned
        tomb_id = str(uuid.uuid4())
        assert (await create(client, id=tomb_id)).status_code == 201
        await seed_workspace_files(engine, f"{owner_id}/{tomb_id}", {"分镜.md": "稿子"})
        store = PgStepStore(engine)
        run_id = f"storyboard-{uuid.uuid4().hex[:8]}"
        original_text = "原属主的私有创作要求"
        await store.register_run(RunRecord(run_id=run_id, conversation_id=tomb_id))
        await store.append_event(
            StepEvent(run_id=run_id, conversation_id=tomb_id, kind="run_completed", step_index=1)
        )
        assert await store.save_conversation_head(
            tomb_id,
            [
                ModelRequest(parts=[UserPromptPart(original_text)], run_id=run_id),
                ModelResponse(parts=[TextPart("已记录。")], run_id=run_id),
            ],
            revision=0,
        )
        history = await client.get(f"{URL}/{tomb_id}/transcript")
        assert history.status_code == 200
        assert history.json()["items"][0]["content"] == [{"type": "text", "text": original_text}]

        assert (await client.delete(f"{URL}/{tomb_id}")).status_code == 204
        assert (await client.delete(f"{URL}/{tomb_id}")).status_code == 404
        assert (await client.get(f"{URL}/{tomb_id}")).status_code == 404
        for caller in (other, client):
            assert (await create(caller, id=tomb_id)).status_code == 404
            assert (await caller.get(f"{URL}/{tomb_id}/transcript")).status_code == 404
        retained = await store.conversation_head(tomb_id)
        prompts = [
            part.content
            for message in retained.messages
            if isinstance(message, ModelRequest)
            for part in message.parts
            if isinstance(part, UserPromptPart)
        ]
        assert prompts == [original_text]
        async with engine.connect() as conn:
            files = (
                await conn.execute(
                    text(
                        "SELECT count(*) FROM agent_runtime.workspace_files WHERE namespace = :ns"
                    ),
                    {"ns": f"{owner_id}/{tomb_id}"},
                )
            ).scalar_one()
        assert files == 1, "删对话保留工作区供复盘"

    # Governor reads tombstone; repository blocks mutations on tombstone
    async with make_client(app) as governor:
        await register_and_login(governor, username="gov", email="gov@example.com")
        await set_roles_in_db(pg_url, "gov@example.com", ["root"])
        tomb_resp = await governor.get(f"{URL}/{tomb_id}")
        assert tomb_resp.status_code == 200
        assert tomb_resp.json()["conversation"]["deletedAt"] is not None
        assert (await governor.get(f"{URL}/{uuid.uuid4()}")).status_code == 404

    repo = SqlConversationRepository(engine)
    tomb_uuid = uuid.UUID(tomb_id)
    for viewer_id in (owner, None):
        with pytest.raises(NotFound):
            await repo.get(tomb_uuid, owner=viewer_id)
    tombstone = await repo.get(tomb_uuid, owner=None, include_deleted=True)
    assert tombstone.deleted_at is not None
    assert tomb_uuid not in {c.id for c in await repo.list_for_owner(owner=owner, limit=20)}
    assert tomb_uuid not in {c.id for c in await repo.list_ungrouped(owner=owner, limit=20)}
    live_rows = await repo.list_audit(AuditFilter(owner=owner, deleted="live"), limit=20)
    deleted_rows = await repo.list_audit(AuditFilter(owner=owner, deleted="deleted"), limit=20)
    all_rows = await repo.list_audit(AuditFilter(owner=owner, deleted="all"), limit=20)
    assert tomb_uuid not in {c.id for c in live_rows}
    assert tomb_uuid in {c.id for c in deleted_rows}
    assert await repo.count_audit(AuditFilter(owner=owner, deleted="deleted")) == 2
    assert await repo.count_audit(AuditFilter(owner=owner, deleted="all")) == len(all_rows)
    for op in (
        repo.rename(tomb_uuid, owner=owner, title="改不了"),
        repo.set_task(tomb_uuid, owner=owner, task_id=None),
        repo.touch_run(tomb_uuid, owner=owner, agent_id=AGENT_ID, run_id="run-1"),
        repo.delete(tomb_uuid, owner=owner),
    ):
        with pytest.raises(NotFound):
            await op
    assert await repo.apply_generated_title(tomb_uuid, title="起不了名") is False


async def test_attribution_precheck_search_ordering_and_title_rules(
    app: FastAPI, client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    await login_as_editor(client, pg_url)

    # Missing task/collection fails before opening runtime session, then minted ID remains usable
    missing = str(uuid.uuid4())
    task_minted, collection_minted = str(uuid.uuid4()), str(uuid.uuid4())
    bad_task = await create(client, id=task_minted, taskId=missing)
    bad_collection = await create(client, id=collection_minted, collectionId=missing)
    assert (bad_task.status_code, bad_task.json()["detail"]) == (422, MISSING_TASK)
    assert (bad_collection.status_code, bad_collection.json()["detail"]) == (
        422,
        MISSING_COLLECTION,
    )
    async with engine.connect() as conn:
        opened_sessions = (
            await conn.execute(text("SELECT count(*) FROM agent_runtime.sessions"))
        ).scalar_one()
    assert opened_sessions == 0, "前置归属校验没过，运行时不能提前开会话"
    for minted in (task_minted, collection_minted):
        corrected = await create(client, id=minted)
        assert corrected.status_code == 201 and corrected.json()["conversation"]["id"] == minted
        assert (await client.delete(f"{URL}/{minted}")).status_code == 204

    # Ordering (newest-first by creation, unaffected by rename) and title search isolation
    first = (await create(client, title="夏季亚麻系列广告")).json()["conversation"]
    await create(client, title="通勤背包短视频")
    await create(client, title="亚麻衬衫二剪")
    await client.patch(f"{URL}/{first['id']}", json={"title": "夏季亚麻改过名"})

    assert [item["title"] for item in (await client.get(SEARCH)).json()["items"]] == [
        "亚麻衬衫二剪",
        "通勤背包短视频",
        "夏季亚麻改过名",
    ]
    hit = await client.get(SEARCH, params={"q": "亚麻"})
    assert [item["title"] for item in hit.json()["items"]] == ["亚麻衬衫二剪", "夏季亚麻改过名"]
    assert (await client.get(SEARCH, params={"q": "%"})).json()["items"] == []
    assert len((await client.get(SEARCH, params={"q": "  "})).json()["items"]) == 3

    async with make_client(app) as other:
        await login_as_editor(other, pg_url, username="maya")
        assert (await other.get(SEARCH, params={"q": "亚麻"})).json()["items"] == []

    # Generated vs custom title rules
    repo = SqlConversationRepository(engine)
    default_id = (await create(client)).json()["conversation"]["id"]
    assert await _title_row(engine, default_id) == (DEFAULT_TITLE, "default")
    assert await repo.apply_generated_title(uuid.UUID(default_id), title="夜景延时") is True
    assert await _title_row(engine, default_id) == ("夜景延时", "generated")
    assert await repo.apply_generated_title(uuid.UUID(default_id), title="别的名字") is False
    assert await _title_row(engine, default_id) == ("夜景延时", "generated")

    renamed_id = (await create(client)).json()["conversation"]["id"]
    await client.patch(f"{URL}/{renamed_id}", json={"title": "开场那段"})
    assert await _title_row(engine, renamed_id) == ("开场那段", "custom")
    assert await repo.apply_generated_title(uuid.UUID(renamed_id), title="夜景延时") is False
    assert await _title_row(engine, renamed_id) == ("开场那段", "custom")

    named_at_create = (await create(client, title="第三幕")).json()["conversation"]
    assert named_at_create["title"] == "第三幕"
    assert await _title_row(engine, named_at_create["id"]) == ("第三幕", "custom")


async def test_workspace_files_read_write_permissions_and_shot_validation(
    app: FastAPI, client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    user_id = await login_as_editor(client, pg_url)
    mine = (await create(client, title="这段")).json()["conversation"]["id"]
    other = (await create(client, title="另一段")).json()["conversation"]["id"]
    empty = (await create(client, title="空的")).json()["conversation"]["id"]
    frame_url = "https://cdn.test/frames/s1-1.jpg"
    original_shots = shots_document(image_url=frame_url)
    await seed_workspace_files(
        engine,
        f"{user_id}/{mine}",
        {"分镜/第一集.md": "第一集的稿子", "提纲.md": "三幕", "video_shot.json": original_shots},
    )
    await seed_workspace_files(engine, f"{user_id}/{other}", {"别的.md": "不该出现"})

    # List & read & missing/malformed
    listed = await client.get(f"{URL}/{mine}/workspace/files")
    assert listed.status_code == 200, listed.text
    files = listed.json()["files"]
    assert [item["path"] for item in files] == ["video_shot.json", "分镜/第一集.md", "提纲.md"]
    assert {item["version"] for item in files} == {1}
    assert all(item["sizeBytes"] > 0 and item["updatedAt"] for item in files)
    read = await client.get(f"{URL}/{mine}/workspace/file", params={"path": "分镜/第一集.md"})
    assert read.json() == {
        "file": {"path": "分镜/第一集.md", "content": "第一集的稿子", "version": 1}
    }
    assert [
        item["path"]
        for item in (await client.get(f"{URL}/{other}/workspace/files")).json()["files"]
    ] == ["别的.md"]
    assert (await client.get(f"{URL}/{empty}/workspace/files")).json() == {"files": []}
    assert (
        await client.get(f"{URL}/{mine}/workspace/file", params={"path": "没有.md"})
    ).status_code == 404
    assert (
        await client.get(f"{URL}/{mine}/workspace/file", params={"path": "../越界.md"})
    ).status_code == 422

    # Write with optimistic lock & version conflict
    written = await client.put(
        f"{URL}/{mine}/workspace/file",
        json={"path": "提纲.md", "content": "四幕", "expectedVersion": 1},
    )
    assert written.status_code == 200
    assert written.json() == {"file": {"path": "提纲.md", "content": "四幕", "version": 2}}
    assert (await client.get(f"{URL}/{mine}/workspace/file", params={"path": "提纲.md"})).json()[
        "file"
    ]["content"] == "四幕"
    assert (
        await client.put(
            f"{URL}/{mine}/workspace/file",
            json={"path": "提纲.md", "content": "五幕", "expectedVersion": 1},
        )
    ).status_code == 409
    assert (
        await client.put(
            f"{URL}/{mine}/workspace/file",
            json={"path": "还没有.md", "content": "x", "expectedVersion": 1},
        )
    ).status_code == 409

    # Permissions: stranger 404, root 200 read / 403 write
    put_body = {"path": "提纲.md", "content": "我来改", "expectedVersion": 2}
    async with make_client(app) as stranger:
        await login_as_editor(stranger, pg_url, username="mallory")
        assert (await stranger.get(f"{URL}/{mine}/workspace/files")).status_code == 404
        assert (
            await stranger.get(f"{URL}/{mine}/workspace/file", params={"path": "提纲.md"})
        ).status_code == 404
        assert (
            await stranger.put(f"{URL}/{mine}/workspace/file", json=put_body)
        ).status_code == 404
    async with make_client(app) as governor:
        await register_and_login(governor, username="gov", email="gov@example.com")
        await set_roles_in_db(pg_url, "gov@example.com", ["root"])
        assert (
            await governor.get(f"{URL}/{mine}/workspace/file", params={"path": "提纲.md"})
        ).status_code == 200
        assert (
            await governor.put(f"{URL}/{mine}/workspace/file", json=put_body)
        ).status_code == 403
    assert (await client.get(f"{URL}/{mine}/workspace/file", params={"path": "提纲.md"})).json()[
        "file"
    ] == {"path": "提纲.md", "content": "四幕", "version": 2}

    # video_shot.json document validator: swap URL, non-consecutive index, mismatched image_indexes,
    # leading slash, 31 images rejected, 0 images accepted
    path = "video_shot.json"
    swapped = await client.put(
        f"{URL}/{mine}/workspace/file",
        json={
            "path": path,
            "content": shots_document(image_url="https://cdn.test/另一张.jpg"),
            "expectedVersion": 1,
        },
    )
    assert swapped.status_code == 200, swapped.text

    broken = await client.put(
        f"{URL}/{mine}/workspace/file",
        json={
            "path": path,
            "content": shots_document(image_url=frame_url, index=2),
            "expectedVersion": 2,
        },
    )
    assert broken.status_code == 422 and "连续编号" in broken.json()["detail"]

    mismatched_doc = json.loads(swapped.json()["file"]["content"])
    mismatched_doc["shots"][0]["prompt"]["timeline"][0]["image_indexes"] = []
    mismatched = await client.put(
        f"{URL}/{mine}/workspace/file",
        json={
            "path": path,
            "content": json.dumps(mismatched_doc, ensure_ascii=False),
            "expectedVersion": 2,
        },
    )
    assert mismatched.status_code == 422 and "image_indexes" in mismatched.json()["detail"]

    assert (
        await client.put(
            f"{URL}/{mine}/workspace/file",
            json={
                "path": f"/{path}",
                "content": shots_document(image_url=frame_url),
                "expectedVersion": 2,
            },
        )
    ).status_code == 422

    too_many_doc = json.loads(swapped.json()["file"]["content"])
    too_many_doc["shots"][0]["image_urls"] = [
        f"https://cdn.test/frames/s1-{i}.jpg" for i in range(1, 32)
    ]
    too_many = await client.put(
        f"{URL}/{mine}/workspace/file",
        json={
            "path": path,
            "content": json.dumps(too_many_doc, ensure_ascii=False),
            "expectedVersion": 2,
        },
    )
    assert too_many.status_code == 422 and "image_urls" in too_many.json()["detail"]
    assert (await client.get(f"{URL}/{mine}/workspace/file", params={"path": path})).json()[
        "file"
    ] == swapped.json()["file"]

    no_images_doc = json.loads(swapped.json()["file"]["content"])
    shot = no_images_doc["shots"][0]
    shot["image_urls"] = []
    for item in shot["prompt"]["timeline"]:
        item["prompt"] = item["prompt"].replace(" @Image1", "")
        item["image_indexes"] = []
    no_images_content = json.dumps(no_images_doc, ensure_ascii=False)
    no_images = await client.put(
        f"{URL}/{mine}/workspace/file",
        json={"path": path, "content": no_images_content, "expectedVersion": 2},
    )
    assert no_images.status_code == 200
    assert no_images.json()["file"] == {"path": path, "content": no_images_content, "version": 3}


async def _pending_video(
    repo: SqlGenerationRepository, owner: uuid.UUID, conversation: uuid.UUID | None
) -> uuid.UUID:
    job = await repo.create(
        make_job(video_request(), owner_user_id=owner, conversation_id=conversation)
    )
    return job.id


async def _video_progress(http: httpx.AsyncClient) -> dict[str, str]:
    response = await http.get(f"{URL}/video-progress")
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"conversations"}
    conversations: dict[str, str] = body["conversations"]
    return conversations


async def test_video_progress_lists_unfinished_videos_by_conversation_within_what_one_may_see(
    base_env: None, engine: AsyncEngine, pg_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in MEDIA_ENVS.items():
        monkeypatch.setenv(name, value)
    media_app = build_backed_app(
        config_with_media(),
        engine=engine,
        queue_connector=InMemoryConnector(),
        media_codec=SOFTWARE,
        credential_probe=KeyCheckingProbe({GOOD_KEY}),
    )
    repo = SqlGenerationRepository(engine)
    async with make_client(media_app) as client:
        logan = uuid.UUID(await login_as_editor(client, pg_url))
        assert await _video_progress(client) == {}

        queued, submitting, submitted = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        await _pending_video(repo, logan, queued)
        await _pending_video(repo, logan, queued)
        await _pending_video(repo, logan, submitting)
        await repo.mark_submitting(await _pending_video(repo, logan, submitting))
        await _pending_video(repo, logan, submitted)
        handed_over = await _pending_video(repo, logan, submitted)
        await repo.mark_submitting(handed_over)
        await repo.mark_submitted(handed_over, provider_task_id="up-1", provider_status="running")
        completed = await _pending_video(repo, logan, uuid.uuid4())
        await repo.mark_completed(
            completed,
            output=GenerationOutput(url="https://cdn.example.test/done.mp4"),
            provider_status="succeeded",
        )
        failed = await _pending_video(repo, logan, uuid.uuid4())
        await repo.mark_failed(failed, error_code="UPSTREAM", error_message="上游拒绝")
        await repo.create(
            make_job(image_request(), owner_user_id=logan, conversation_id=uuid.uuid4())
        )
        await _pending_video(repo, logan, None)
        own = {str(queued): "queued", str(submitting): "running", str(submitted): "running"}

        async with make_client(media_app) as mallory_http:
            mallory = uuid.UUID(await login_as_editor(mallory_http, pg_url, username="mallory"))
            theirs = uuid.uuid4()
            await _pending_video(repo, mallory, theirs)
            everyone = {**own, str(theirs): "queued"}

            assert await _video_progress(client) == own
            assert await _video_progress(mallory_http) == {str(theirs): "queued"}

        async with make_client(media_app) as governor:
            await register_and_login(governor, username="gov", email="gov@example.com")
            await set_roles_in_db(pg_url, "gov@example.com", ["root"])
            assert await _video_progress(governor) == everyone

            issued = await governor.post(
                "/api-keys",
                json={"name": "partner-app", "permissions": ["agent:read", "users:act_as"]},
            )
            assert issued.status_code == 201, issued.text
            token = issued.json()["apiKey"]["token"]

        async with make_client(media_app) as gateway:
            gateway.headers["Authorization"] = f"Bearer {token}"
            assert await _video_progress(gateway) == everyone
