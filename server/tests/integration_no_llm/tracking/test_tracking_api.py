from __future__ import annotations

import json
import uuid
from collections.abc import Sequence
from datetime import timedelta

import httpx
from sqlalchemy import text
from sqlalchemy.engine import RowMapping
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.generation.models import STATUS_COMPLETED, STATUS_FAILED
from iclip.domains.generation.schemas import (
    KIND_AUDIO,
    KIND_IMAGE,
    KIND_VIDEO,
    KIND_WHOLE_FILM,
    OPERATION_COMPOSE,
    OPERATION_ENHANCE,
    OPERATION_GENERATE,
    OPERATION_RENDER,
    STATUS_PENDING,
)
from iclip.domains.tracking.models import VIDEO_DOWNLOADED
from tests.helpers.auth import register_and_login, set_roles_in_db

EVENTS = "/tracking/events"

_JOBS: tuple[tuple[str, str, str, str, str | None, bool], ...] = (
    ("video", KIND_VIDEO, OPERATION_GENERATE, STATUS_COMPLETED, None, True),
    ("edit", KIND_VIDEO, OPERATION_GENERATE, STATUS_COMPLETED, "video", True),
    ("composite", KIND_VIDEO, OPERATION_COMPOSE, STATUS_COMPLETED, "video", True),
    ("enhancement", KIND_VIDEO, OPERATION_ENHANCE, STATUS_COMPLETED, "video", True),
    ("film", KIND_WHOLE_FILM, OPERATION_RENDER, STATUS_COMPLETED, None, True),
    ("pending", KIND_VIDEO, OPERATION_GENERATE, STATUS_PENDING, None, False),
    ("failed", KIND_VIDEO, OPERATION_GENERATE, STATUS_FAILED, None, False),
    ("no_url", KIND_VIDEO, OPERATION_GENERATE, STATUS_COMPLETED, None, False),
    ("image", KIND_IMAGE, OPERATION_GENERATE, STATUS_COMPLETED, None, True),
    ("music", KIND_AUDIO, OPERATION_GENERATE, STATUS_COMPLETED, None, True),
)
DOWNLOADABLE = ("video", "edit", "composite", "enhancement", "film")


async def login_as(client: httpx.AsyncClient, pg_url: str, username: str, role: str) -> uuid.UUID:
    email = f"{username}@example.com"
    user_id = await register_and_login(client, username=username, email=email)
    await set_roles_in_db(pg_url, email, [role])
    return uuid.UUID(user_id)


async def plant_jobs(engine: AsyncEngine, *, owner: uuid.UUID) -> dict[str, uuid.UUID]:
    conversation_id = uuid.uuid4()
    ids = {label: uuid.uuid4() for label, *_ in _JOBS}
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO iclip.conversations (id, owner_user_id, agent_id, title, created_at,"
                " updated_at) VALUES (:id, :owner, 'storyboard', '凉鞋合集', now(), now())"
            ),
            {"id": conversation_id, "owner": owner},
        )
        for label, kind, operation, status, source, has_url in _JOBS:
            enhancement = operation == OPERATION_ENHANCE
            request = (
                {
                    "segments": [
                        {
                            "sourceJobId": str(ids["edit"]),
                            "url": "https://oss.example.test/edit.mp4",
                            "start": 0,
                            "end": 3,
                        }
                    ]
                }
                if operation == OPERATION_COMPOSE
                else {
                    "model": "video-enhance",
                    "resolution": "1080p",
                    "video_url": "https://oss.example.test/video.mp4",
                    "user_name": "nora",
                }
                if enhancement
                else {"videos": [{"jobId": str(ids["video"])}]}
                if operation == OPERATION_RENDER
                else {"model": "m", "prompt": "p", "user_name": "nora"}
            )
            edit = operation == OPERATION_GENERATE and source is not None
            await conn.execute(
                text(
                    "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, kind,"
                    " operation, provider, request, status, source_job_id, root_job_id,"
                    " output, created_at, finished_at)"
                    " VALUES (:id, :owner, :conversation_id, :kind, :operation, 'test',"
                    " CAST(:request AS jsonb), :status, :source, :root,"
                    " CAST(:output AS jsonb), now(), :finished_at)"
                ),
                {
                    "id": ids[label],
                    "owner": owner,
                    "conversation_id": None if enhancement else conversation_id,
                    "kind": kind,
                    "operation": operation,
                    "request": json.dumps(
                        request | ({"range_start_ms": 1000, "range_end_ms": 4000} if edit else {})
                    ),
                    "finished_at": None,
                    "status": status,
                    "source": None if source is None else ids[source],
                    "root": None if source is None or enhancement else ids["video"],
                    "output": json.dumps({"url": f"https://oss.example.test/{label}.mp4"})
                    if has_url
                    else None,
                },
            )
    return ids


async def recorded(engine: AsyncEngine) -> Sequence[RowMapping]:
    async with engine.connect() as conn:
        return (
            (
                await conn.execute(
                    text(
                        "SELECT name, job_id, conversation_id, user_id, api_key_id,"
                        " now() - occurred_at AS age FROM iclip.tracking_events"
                    )
                )
            )
            .mappings()
            .all()
        )


def download(job_id: uuid.UUID) -> dict[str, str]:
    return {"name": VIDEO_DOWNLOADED, "jobId": str(job_id)}


async def test_tracking_events_auth_validation_not_found_and_download_recording(
    client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    assert (await client.post(EVENTS, json=download(uuid.uuid4()))).status_code == 401

    owner = await login_as(client, pg_url, "nora", "editor")
    jobs = await plant_jobs(engine, owner=owner)
    video = jobs["video"]

    # Invalid payloads are 422 and record nothing
    conversation = str(uuid.uuid4())
    for body in (
        {"name": "video.played", "jobId": str(video)},
        {"name": VIDEO_DOWNLOADED},
        {"name": VIDEO_DOWNLOADED, "conversationId": conversation},
        {**download(video), "conversationId": conversation},
        {**download(video), "userId": str(uuid.uuid4())},
        {**download(video), "occurredAt": "2026-09-01T00:00:00Z"},
    ):
        assert (await client.post(EVENTS, json=body)).status_code == 422
    assert await recorded(engine) == []

    # Non-downloadable jobs, uploads, and missing UUIDs return identical 404
    refused = [jobs[label] for label, *_ in _JOBS if label not in DOWNLOADABLE]
    uploaded_video = uuid.uuid4()
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO iclip.media_uploads (id, owner_user_id, kind, url, content_type)"
                " VALUES (:id, :owner, 'video', 'https://oss.example.test/up.mp4', 'video/mp4')"
            ),
            {"id": uploaded_video, "owner": owner},
        )
    not_found = [
        await client.post(EVENTS, json=download(job_id))
        for job_id in (*refused, uploaded_video, uuid.uuid4())
    ]
    assert [r.status_code for r in not_found] == [404] * len(not_found)
    assert len({r.json()["detail"] for r in not_found}) == 1
    assert await recorded(engine) == []

    # Any reader records downloads for all finished video kinds
    viewer = await login_as(client, pg_url, "lena", "viewer")
    ok = [await client.post(EVENTS, json=download(jobs[label])) for label in DOWNLOADABLE]
    assert [(r.status_code, r.content) for r in ok] == [(204, b"")] * len(DOWNLOADABLE)
    rows = await recorded(engine)
    assert {
        (row["name"], row["job_id"], row["conversation_id"], row["user_id"], row["api_key_id"])
        for row in rows
    } == {(VIDEO_DOWNLOADED, jobs[label], None, viewer, None) for label in DOWNLOADABLE}
    assert all(timedelta(0) <= row["age"] < timedelta(minutes=1) for row in rows)
