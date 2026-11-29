from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncGenerator

import httpx
import pytest
from fastapi import FastAPI
from procrastinate.testing import InMemoryConnector
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.config.models import IclipStudioSection
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import GenerationJob, GenerationOutput
from iclip.platform.media.codec import SOFTWARE
from tests.helpers.app import OBJECT_STORE_KEYS, make_client, make_runtime_config
from tests.helpers.auth import register_and_login, set_roles_in_db
from tests.helpers.generation import MemoryObjectStore, make_job, trial_request, video_request
from tests.helpers.references import (
    FakeArk,
    ark_pipeline,
    config_with_studio,
    plant_reference,
    plant_user,
    reference_row,
    upload_video,
)
from tests.helpers.runtime_backed import build_backed_app
from tests.helpers.tagging import plant_entry, tag_id

PASSWORD = "password-123"


@pytest.fixture
def bucket() -> MemoryObjectStore:
    return MemoryObjectStore()


@pytest.fixture
def studio_app(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    bucket: MemoryObjectStore,
) -> FastAPI:
    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    breakdowns, tagger = ark_pipeline(FakeArk())
    return build_backed_app(
        config_with_studio(),
        engine=engine,
        object_store=bucket,
        queue_connector=InMemoryConnector(),
        reference_breakdowns=breakdowns,
        library_tagger=tagger,
        media_codec=SOFTWARE,
    )


@pytest.fixture
async def http(studio_app: FastAPI) -> AsyncGenerator[httpx.AsyncClient]:
    async with make_client(studio_app) as client:
        yield client


async def login_as(client: httpx.AsyncClient, pg_url: str, username: str, role: str) -> None:
    email = f"{username}@example.com"
    created = await client.post(
        "/auth/register", json={"email": email, "password": PASSWORD, "username": username}
    )
    if created.status_code == 201:
        await set_roles_in_db(pg_url, email, [role])
    logged_in = await client.post("/auth/login", data={"username": username, "password": PASSWORD})
    assert logged_in.status_code == 204, logged_in.text


async def finished(repo: SqlGenerationRepository, job: GenerationJob, url: str) -> GenerationJob:
    created = await repo.create(job)
    await repo.mark_completed(
        created.id, output=GenerationOutput(url=url), provider_status="succeeded"
    )
    return created


async def test_video_reference_auth_creation_concurrency_sources_and_no_test_video(
    http: httpx.AsyncClient, pg_url: str, engine: AsyncEngine, bucket: MemoryObjectStore
) -> None:
    for path in (
        "/references/videos",
        "/references/videos/filters",
        f"/references/videos/{uuid.uuid4()}",
    ):
        assert (await http.get(path)).status_code == 401

    await login_as(http, pg_url, "maya", "editor")
    maya = uuid.UUID((await http.get("/users/me")).json()["user"]["id"])

    # Own upload: concurrent duplicate makes one reference (201 + 200), replay is 200, list omits document
    upload_id = await upload_video(http, bucket)
    c1, c2 = await asyncio.gather(
        http.post("/references/videos", json={"uploadId": upload_id}),
        http.post("/references/videos", json={"uploadId": upload_id}),
    )
    assert sorted((c1.status_code, c2.status_code)) == [200, 201]
    assert c1.json()["id"] == c2.json()["id"]
    body = c1.json() if c1.status_code == 201 else c2.json()
    again = await http.post("/references/videos", json={"uploadId": upload_id})
    assert again.status_code == 200 and again.json()["id"] == body["id"]
    assert (body["breakdownStatus"], body["userName"], body["canEdit"], body["document"]) == (
        "pending",
        "maya",
        True,
        None,
    )
    page = (await http.get("/references/videos")).json()
    assert (page["total"], page["canUpload"]) == (1, True)
    assert [item["id"] for item in page["items"]] == [body["id"]]
    assert "document" not in page["items"][0]

    detail = await http.get(f"/references/videos/{body['id']}")
    assert (detail.status_code, detail.json()["testVideo"]) == (200, None)
    assert (
        await http.post(
            f"/references/videos/{body['id']}/test-generations", json={"aspectRatio": "9:16"}
        )
    ).status_code in (404, 405)

    # Finished take becomes a reference; other's take / trial / both-fields rejected
    sara = await plant_user(engine, "sara")
    repo = SqlGenerationRepository(engine)
    take_url = "https://cdn.example.test/iclip/agent/video-masters/take.mp4"
    mine = await finished(repo, make_job(video_request(), owner_user_id=maya), take_url)
    theirs = await finished(
        repo, make_job(video_request(), owner_user_id=sara), "https://cdn.example.test/s.mp4"
    )
    trial = await finished(
        repo, make_job(trial_request(), owner_user_id=maya), "https://cdn.example.test/t.mp4"
    )
    from_take = await http.post("/references/videos", json={"sourceJobId": str(mine.id)})
    assert from_take.status_code == 201 and from_take.json()["videoUrl"] == take_url
    row = await reference_row(engine, uuid.UUID(from_take.json()["id"]))
    assert (row["source_job_id"], row["upload_id"]) == (mine.id, None)
    assert (
        await http.post("/references/videos", json={"sourceJobId": str(theirs.id)})
    ).status_code == 404
    assert (
        await http.post("/references/videos", json={"sourceJobId": str(trial.id)})
    ).status_code == 404
    assert (
        await http.post(
            "/references/videos",
            json={"sourceJobId": str(mine.id), "uploadId": str(uuid.uuid4())},
        )
    ).status_code == 422

    # Non-video upload, missing upload, and someone else's upload are 404
    signed = await http.post(
        "/uploads/sign", json={"contentType": "image/png", "width": 800, "height": 800}
    )
    image_id = signed.json()["uploadId"]
    await bucket.put_public_object(
        object_key=f"iclip/agent/uploads/{image_id}.png", content=b"x", content_type="image/png"
    )
    assert (await http.post(f"/uploads/{image_id}/confirm")).status_code == 200
    assert (await http.post("/references/videos", json={"uploadId": image_id})).status_code == 404
    assert (
        await http.post("/references/videos", json={"uploadId": str(uuid.uuid4())})
    ).status_code == 404

    await login_as(http, pg_url, "lina", "editor")
    assert (await http.post("/references/videos", json={"uploadId": upload_id})).status_code == 404


async def test_video_reference_permissions_tags_retagging_and_viewer(
    http: httpx.AsyncClient, pg_url: str, engine: AsyncEngine, bucket: MemoryObjectStore
) -> None:
    await login_as(http, pg_url, "maya", "editor")
    maya = uuid.UUID((await http.get("/users/me")).json()["user"]["id"])
    upload_id = await upload_video(http, bucket)
    reference = (await http.post("/references/videos", json={"uploadId": upload_id})).json()
    path = f"/references/videos/{reference['id']}"
    edit = {"version": 1, "document": "改过"}

    # Colleague sees canEdit=False and gets 403 on all mutations
    await login_as(http, pg_url, "sara", "editor")
    seen = await http.get(path)
    assert (seen.status_code, seen.json()["canEdit"]) == (200, False)
    assert (await http.patch(path, json=edit)).status_code == 403
    assert (await http.put(f"{path}/tags", json={"tagIds": []})).status_code == 403
    assert (await http.post(f"{path}/tagging")).status_code == 403
    assert (await http.delete(path)).status_code == 403
    assert (await http.post(f"{path}/breakdowns")).status_code == 403

    # Viewer reads list & owner filters, cannot upload or rerun
    await login_as(http, pg_url, "vera", "viewer")
    assert (await http.get("/references/videos")).json()["canUpload"] is False
    assert (await http.get("/references/videos/filters")).json() == {
        "owners": [{"userName": "maya", "count": 1}]
    }
    assert (await http.post(f"{path}/breakdowns")).status_code == 403

    # Owner: conflicts while breakdown pending, tags writable, delete removes
    await login_as(http, pg_url, "maya", "editor")
    assert (await http.patch(path, json=edit)).status_code == 409
    assert (await http.post(f"{path}/breakdowns")).status_code == 409
    assert (await http.post(f"{path}/tagging")).status_code == 409
    assert (await http.put(f"{path}/tags", json={"tagIds": []})).status_code == 200
    assert (await http.delete(path)).status_code == 204
    assert (await http.get(path)).status_code == 404
    assert (await http.get("/references/videos")).json()["items"] == []

    # Tag value validation, filtering, and retagging lock
    planted = await plant_reference(engine, owner=maya)
    await plant_entry(engine, planted, status="completed")
    tpath = f"/references/videos/{planted}"
    dimension = await tag_id(engine, "品类")
    runner = await tag_id(engine, "品类", "跑鞋")
    amz = await tag_id(engine, "平台&渠道", "AMZ")
    assert (
        await http.put(f"{tpath}/tags", json={"tagIds": [str(uuid.uuid4())]})
    ).status_code == 422
    assert (await http.put(f"{tpath}/tags", json={"tagIds": [str(dimension)]})).status_code == 422
    replaced = await http.put(f"{tpath}/tags", json={"tagIds": [str(runner), str(amz)]})
    assert replaced.status_code == 200 and set(replaced.json()["tagIds"]) == {str(runner), str(amz)}
    filtered = await http.get("/references/videos", params={"tags": [str(dimension), str(amz)]})
    assert [item["id"] for item in filtered.json()["items"]] == [str(planted)]
    assert (
        await http.get("/references/videos", params={"tags": [str(uuid.uuid4())]})
    ).status_code == 422

    retagged = await http.post(f"{tpath}/tagging")
    assert (retagged.status_code, retagged.json()["tagStatus"], retagged.json()["tagError"]) == (
        200,
        "pending",
        None,
    )
    assert (await http.post(f"{tpath}/tagging")).status_code == 409
    assert (await http.put(f"{tpath}/tags", json={"tagIds": []})).status_code == 409


async def test_without_an_object_store_uploads_are_off_but_reruns_still_work(
    base_env: None, engine: AsyncEngine, migrated_pg: str
) -> None:
    breakdowns, tagger = ark_pipeline(FakeArk())
    app = build_backed_app(
        make_runtime_config().model_copy(update={"iclip_studio": IclipStudioSection()}),
        engine=engine,
        queue_connector=InMemoryConnector(),
        reference_breakdowns=breakdowns,
        library_tagger=tagger,
        media_codec=SOFTWARE,
    )
    async with make_client(app) as client:
        await login_as(client, migrated_pg, "maya", "editor")
        maya = uuid.UUID((await client.get("/users/me")).json()["user"]["id"])
        reference_id = await plant_reference(
            engine, owner=maya, status="failed", error_code="model_call_failed"
        )
        listed = await client.get("/references/videos")
        created = await client.post("/references/videos", json={"uploadId": str(uuid.uuid4())})
        rerun = await client.post(f"/references/videos/{reference_id}/breakdowns")

    assert (listed.status_code, listed.json()["canUpload"]) == (200, False)
    assert created.status_code == 405
    assert rerun.status_code == 200 and rerun.json()["breakdownStatus"] == "pending"


async def test_without_breakdown_configured_only_reads_are_mounted(
    base_env: None, engine: AsyncEngine, migrated_pg: str
) -> None:
    app = build_backed_app(make_runtime_config(), engine=engine)
    async with make_client(app) as client:
        await register_and_login(client, username="maya", email="maya@example.com")
        await set_roles_in_db(migrated_pg, "maya@example.com", ["editor"])
        maya = uuid.UUID((await client.get("/users/me")).json()["user"]["id"])
        reference_id = await plant_reference(engine, owner=maya)
        listed = await client.get("/references/videos")
        created = await client.post("/references/videos", json={"uploadId": str(uuid.uuid4())})
        rerun = await client.post(f"/references/videos/{uuid.uuid4()}/breakdowns")
        retag = await client.post(f"/references/videos/{reference_id}/tagging")
        tagged = await client.put(f"/references/videos/{reference_id}/tags", json={"tagIds": []})
        tree = await client.get("/library-tags")

    assert (listed.status_code, listed.json()["canUpload"]) == (200, False)
    assert (created.status_code, rerun.status_code, retag.status_code) == (405, 404, 404)
    assert (tagged.status_code, tree.status_code) == (200, 200)
