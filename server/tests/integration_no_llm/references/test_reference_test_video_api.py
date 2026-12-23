from __future__ import annotations

import json
import uuid
from collections.abc import AsyncGenerator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from procrastinate.testing import InMemoryConnector
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.references.test_prompt import build_test_prompt
from iclip.platform.media.codec import SOFTWARE
from tests.helpers.app import make_client
from tests.helpers.auth import set_roles_in_db
from tests.helpers.generation import MEDIA_ENVS, MemoryObjectStore
from tests.helpers.model_groups import assign_video_models
from tests.helpers.references import (
    DOCUMENT,
    FakeModelCalls,
    config_with_studio_and_media,
    model_pipeline,
    plant_reference,
)
from tests.helpers.runtime_backed import build_backed_app

PASSWORD = "password-123"
HAPPYWAN = "happywan-prime"
SEEDANCE = "seedance"
SUBMIT_GRANTS = ["generation:read", "generation:submit"]

FULL = """\
# 出场元素

| 类型 | 名字 | 辨识特征 | 首次出现 |
| :--- | :--- | :--- | :--- |
| 人物 | 金色短发女生 | 二十岁出头的白人女性。 | 0.0 |
| 产品 | 厚底毛口拖鞋 | 一双浅卡其色麂皮厚底拖鞋。 | 0.0 |

# 时间线

## 0.0-6.2 · 场景引入

### 镜 01 · 0.0-2.4

**镜头语言**：开场，手持，平视全景
**画面**：金色短发女生站在涂鸦墙前。
**BGM**：无
**音效**：1.2 滑板落地声
**包装**：无
**关键帧**：0.4

### 镜 02 · 2.4-6.2

**镜头语言**：硬切，低机位，脚部特写
**画面**：她的右脚踩上滑板。
**BGM**：无
**音效**：无
**包装**：无
**关键帧**：3.0

# 整片分析

## 想达到什么
记住这双拖鞋。
"""


@pytest.fixture
def media_app(base_env: None, engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    for name, value in MEDIA_ENVS.items():
        monkeypatch.setenv(name, value)
    breakdowns, tagger = model_pipeline(FakeModelCalls())
    return build_backed_app(
        config_with_studio_and_media(),
        engine=engine,
        object_store=MemoryObjectStore(),
        queue_connector=InMemoryConnector(),
        reference_breakdowns=breakdowns,
        library_tagger=tagger,
        media_codec=SOFTWARE,
    )


@pytest.fixture
async def http(media_app: FastAPI, engine: AsyncEngine) -> AsyncGenerator[httpx.AsyncClient]:
    await assign_video_models(engine, [HAPPYWAN, SEEDANCE])
    async with make_client(media_app) as client:
        yield client


async def login_as(client: httpx.AsyncClient, pg_url: str, username: str, role: str) -> uuid.UUID:
    email = f"{username}@example.com"
    created = await client.post(
        "/auth/register", json={"email": email, "password": PASSWORD, "username": username}
    )
    if created.status_code == 201:
        await set_roles_in_db(pg_url, email, [role])
    logged_in = await client.post("/auth/login", data={"username": username, "password": PASSWORD})
    assert logged_in.status_code == 204, logged_in.text
    return uuid.UUID((await client.get("/users/me")).json()["user"]["id"])


async def trial_jobs(engine: AsyncEngine) -> list[dict[str, Any]]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT id, owner_user_id, kind, operation, status, request, metadata,"
                " conversation_id, shot_index FROM iclip.generation_jobs"
                " WHERE operation = 'trial' ORDER BY created_at"
            )
        )
        return [dict(row) for row in rows.mappings()]


async def settle(
    engine: AsyncEngine, reference_id: uuid.UUID, *, output_url: str | None = None, **columns: str
) -> None:
    """改这条参考视频最近一次试生成的记录。"""

    assignments = [f"{name} = :{name}" for name in columns]
    if output_url is not None:
        assignments.append("output = CAST(:output AS jsonb)")
    async with engine.begin() as conn:
        await conn.execute(
            text(
                f"UPDATE iclip.generation_jobs SET {', '.join(assignments)}, finished_at = now()"
                " WHERE id = (SELECT test_job_id FROM iclip.reference_videos"
                " WHERE reference_id = :reference_id)"
            ),
            {**columns, "output": json.dumps({"url": output_url}), "reference_id": reference_id},
        )


def path(reference_id: uuid.UUID) -> str:
    return f"/references/videos/{reference_id}/test-generations"


def start(**fields: str) -> dict[str, str]:
    return {"model": HAPPYWAN, "resolution": "480p", "aspectRatio": "9:16", **fields}


async def listed_status(client: httpx.AsyncClient, reference_id: uuid.UUID) -> str | None:
    items = (await client.get("/references/videos")).json()["items"]
    (item,) = [one for one in items if one["id"] == str(reference_id)]
    status: str | None = item["testVideoStatus"]
    return status


async def issue_key(client: httpx.AsyncClient, permissions: list[str]) -> str:
    created = await client.post(
        "/api-keys", json={"name": "partner-app", "permissions": permissions}
    )
    assert created.status_code == 201, created.text
    return str(created.json()["apiKey"]["token"])


def machine(app: FastAPI, token: str) -> httpx.AsyncClient:
    client = make_client(app)
    client.headers["Authorization"] = f"Bearer {token}"
    return client


async def test_test_video_submission_permissions_governor_and_api_keys(
    media_app: FastAPI, http: httpx.AsyncClient, pg_url: str, engine: AsyncEngine
) -> None:
    maya = await login_as(http, pg_url, "maya", "editor")
    ref_owner = await plant_reference(
        engine, owner=maya, video_url="https://cdn.example.test/1.mp4", document=FULL
    )
    ref_gov = await plant_reference(
        engine, owner=maya, video_url="https://cdn.example.test/2.mp4", document=FULL
    )
    ref_act = await plant_reference(
        engine, owner=maya, video_url="https://cdn.example.test/3.mp4", document=FULL
    )

    # Non-owner editor & viewer cannot submit
    await login_as(http, pg_url, "sara", "editor")
    by_editor = await http.post(path(ref_owner), json=start())
    await login_as(http, pg_url, "vera", "viewer")
    by_viewer = await http.post(path(ref_owner), json=start())
    assert (by_editor.status_code, by_viewer.status_code) == (403, 403)
    assert by_editor.json()["detail"] and await trial_jobs(engine) == []

    # Owner submits a video from the breakdown with the chosen model and resolution
    await login_as(http, pg_url, "maya", "editor")
    res = await http.post(path(ref_owner), json=start())
    assert res.status_code == 200, res.text
    tv = res.json()["testVideo"]
    assert (tv["status"], tv["url"], tv["errorMessage"], tv["stale"]) == (
        "running",
        None,
        None,
        False,
    )
    assert (tv["model"], tv["resolution"]) == (HAPPYWAN, "480p")
    (job,) = await trial_jobs(engine)
    assert (job["owner_user_id"], job["kind"], job["operation"], job["status"]) == (
        maya,
        "video",
        "trial",
        "pending",
    )
    assert (job["conversation_id"], job["shot_index"], job["metadata"]) == (None, None, None)
    assert tv["jobId"] == str(job["id"])
    req = job["request"]
    assert (
        req["model"],
        req["resolution"],
        req["seconds"],
        req["aspect_ratio"],
        req["generate_audio"],
        req["prompt"],
        req["user_name"],
    ) == ("happywan-prime", "480p", 7, "9:16", True, build_test_prompt(FULL).text, "maya")

    # Governor submits for someone else's ref in governor's name; owner gets 409 meanwhile
    ada = await login_as(http, pg_url, "ada", "admin")
    by_gov = await http.post(path(ref_gov), json=start())
    assert by_gov.status_code == 200
    gov_job = (await trial_jobs(engine))[-1]
    assert (gov_job["owner_user_id"], gov_job["request"]["user_name"]) == (ada, "ada")
    await login_as(http, pg_url, "maya", "editor")
    seen_owner = (await http.get(f"/references/videos/{ref_gov}")).json()["testVideo"]
    assert (await http.post(path(ref_gov), json=start(aspectRatio="16:9"))).status_code == 409
    await login_as(http, pg_url, "sara", "editor")
    seen_reader = (await http.get(f"/references/videos/{ref_gov}")).json()["testVideo"]
    assert seen_owner == seen_reader == by_gov.json()["testVideo"]

    # API keys: plain key blocked on other's ref, requires userName on own ref; act_as key submits as owner
    logan = await login_as(http, pg_url, "logan", "root")
    ref_logan = await plant_reference(
        engine, owner=logan, video_url="https://cdn.example.test/4.mp4", document=FULL
    )
    plain_tok = await issue_key(http, SUBMIT_GRANTS)
    act_tok = await issue_key(http, [*SUBMIT_GRANTS, "users:act_as"])
    async with machine(media_app, plain_tok) as plain_gw, machine(media_app, act_tok) as act_gw:
        assert (await plain_gw.post(path(ref_act), json=start(userName="maya"))).status_code == 403
        assert (await plain_gw.post(path(ref_logan), json=start())).status_code == 422
        named = await plain_gw.post(path(ref_logan), json=start(userName="partner-user"))
        assert named.status_code == 200
        plain_job = (await trial_jobs(engine))[-1]
        assert (plain_job["owner_user_id"], plain_job["request"]["user_name"]) == (
            logan,
            "partner-user",
        )

        acted = await act_gw.post(path(ref_act), json=start(userName="maya"))
        assert acted.status_code == 200
        act_job = (await trial_jobs(engine))[-1]
        assert (act_job["owner_user_id"], act_job["request"]["user_name"]) == (maya, "maya")


async def test_test_video_guards_single_flight_and_invalid_breakdowns(
    http: httpx.AsyncClient, pg_url: str, engine: AsyncEngine
) -> None:
    maya = await login_as(http, pg_url, "maya", "editor")

    # Unfinished breakdowns -> 409
    queued = await plant_reference(
        engine,
        owner=maya,
        video_url="https://cdn.example.test/q.mp4",
        status="pending",
        document=None,
    )
    rerunning = await plant_reference(
        engine, owner=maya, video_url="https://cdn.example.test/r.mp4", status="running"
    )
    never_done = await plant_reference(
        engine,
        owner=maya,
        video_url="https://cdn.example.test/f.mp4",
        status="failed",
        document=None,
        error_code="model_failed",
    )
    for one in (queued, rerunning, never_done):
        assert (await http.post(path(one), json=start())).status_code == 409

    # Unusable breakdowns -> 422
    incomplete = await plant_reference(
        engine, owner=maya, video_url="https://cdn.example.test/inc.mp4", document=DOCUMENT
    )
    too_long = await plant_reference(
        engine,
        owner=maya,
        video_url="https://cdn.example.test/long.mp4",
        document=FULL.replace("二十岁出头的白人女性。", "很长的描述。" * 700),
    )
    for one in (incomplete, too_long):
        assert (await http.post(path(one), json=start())).status_code == 422
    assert await trial_jobs(engine) == []

    # Model outside the group's assignment, or no model at all -> 422
    ref = await plant_reference(
        engine, owner=maya, video_url="https://cdn.example.test/ok.mp4", document=FULL
    )
    unassigned = await http.post(path(ref), json=start(model="wan3.0-video-prime"))
    assert (unassigned.status_code, HAPPYWAN in unassigned.json()["detail"]) == (422, True)
    assert (await http.post(path(ref), json={"aspectRatio": "9:16"})).status_code == 422
    assert await trial_jobs(engine) == []

    # Single-flight: submitted blocks 409, failed allows retry
    assert (await http.post(path(ref), json=start())).status_code == 200
    await settle(engine, ref, status="submitted")
    assert (await http.post(path(ref), json=start(aspectRatio="16:9"))).status_code == 409
    await settle(engine, ref, status="failed", error_message="upstream said no")
    retried = await http.post(path(ref), json=start(aspectRatio="16:9"))
    assert (retried.status_code, retried.json()["testVideo"]["status"]) == (200, "running")
    assert [j["request"]["aspect_ratio"] for j in await trial_jobs(engine)] == ["9:16", "16:9"]


async def test_test_video_detail_follows_status_and_staleness(
    http: httpx.AsyncClient, pg_url: str, engine: AsyncEngine
) -> None:
    maya = await login_as(http, pg_url, "maya", "editor")
    ref = await plant_reference(engine, owner=maya, document=FULL)
    detail = f"/references/videos/{ref}"
    assert (await http.get(detail)).json()["testVideo"] is None
    assert await listed_status(http, ref) is None

    await http.post(path(ref), json=start())
    await settle(engine, ref, status="completed", output_url="https://cdn.example.test/t.mp4")

    # Tag edits don't stale; breakdown doc edits do; colleague sees completed & failed
    current = (await http.get(detail)).json()
    tags_only = await http.put(f"{detail}/tags", json={"tagIds": []})
    assert (tags_only.status_code, tags_only.json()["testVideo"]["stale"]) == (200, False)

    await login_as(http, pg_url, "sara", "editor")
    completed = (await http.get(detail)).json()["testVideo"]
    assert (completed["status"], completed["url"], completed["stale"]) == (
        "completed",
        "https://cdn.example.test/t.mp4",
        False,
    )
    assert await listed_status(http, ref) == "completed"

    await login_as(http, pg_url, "maya", "editor")
    edited = await http.patch(
        detail,
        json={
            "version": current["version"],
            "document": FULL.replace("她的右脚踩上滑板。", "她的左脚踩上滑板。"),
        },
    )
    assert (edited.status_code, edited.json()["testVideo"]["stale"]) == (200, True)

    # The next run, on another model, replaces it in both the detail and the list
    await http.post(path(ref), json=start(model=SEEDANCE, resolution="720p"))
    assert await listed_status(http, ref) == "running"
    await settle(engine, ref, status="failed", error_message="upstream said no")
    failed = (await http.get(detail)).json()["testVideo"]
    assert (
        failed["model"],
        failed["resolution"],
        failed["status"],
        failed["errorMessage"],
        failed["stale"],
    ) == (SEEDANCE, "720p", "failed", "upstream said no", False)
    assert await listed_status(http, ref) == "failed"
