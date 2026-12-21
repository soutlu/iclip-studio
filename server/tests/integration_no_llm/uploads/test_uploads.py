from __future__ import annotations

import hashlib
import uuid
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit

import httpx
import pytest
from fastapi import FastAPI
from procrastinate.testing import InMemoryConnector
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.app.conversation_fork import ForkLineageAdapter
from iclip.domains.conversations.infra_sql import SqlConversationRepository
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import GenerationOutput
from iclip.domains.identity.models import Principal
from iclip.domains.uploads.infra_sql import SqlUploadRepository
from iclip.domains.uploads.models import MediaKind, MediaUpload
from iclip.domains.uploads.service import UploadService
from iclip.platform.media.codec import SOFTWARE
from tests.helpers.agents import AgentSeed, seed_agents
from tests.helpers.app import (
    OBJECT_STORE_KEYS,
    TEST_OBJECT_STORE,
    make_client,
    make_runtime_config,
)
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.fork_lineage import make_user
from tests.helpers.fork_lineage import open_conversation as open_conversation_row
from tests.helpers.generation import MEDIA_ENVS, MemoryObjectStore, config_with_media, make_music
from tests.helpers.model_providers import GOOD_KEY, KeyCheckingProbe
from tests.helpers.runtime_backed import build_backed_app, config_services_of
from tests.helpers.uploads import FakeBucket


@pytest.fixture
def bucket() -> MemoryObjectStore:
    return MemoryObjectStore()


@pytest.fixture
async def uploads_app(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    bucket: MemoryObjectStore,
) -> FastAPI:
    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    return build_backed_app(
        make_runtime_config(object_store=TEST_OBJECT_STORE),
        engine=engine,
        object_store=bucket,
        credential_probe=KeyCheckingProbe({GOOD_KEY}),
    )


@pytest.fixture
async def client(uploads_app: FastAPI) -> AsyncGenerator[httpx.AsyncClient]:
    async with make_client(uploads_app) as c:
        yield c


async def sign(client: httpx.AsyncClient, content_type: str) -> httpx.Response:
    return await client.post(
        "/uploads/sign", json={"contentType": content_type, "width": 1200, "height": 1600}
    )


async def uploaded(
    client: httpx.AsyncClient, bucket: MemoryObjectStore, content_type: str, ext: str
) -> tuple[str, str]:
    upload_id = (await sign(client, content_type)).json()["uploadId"]
    key = f"iclip/agent/uploads/{upload_id}.{ext}"
    await bucket.put_public_object(object_key=key, content=b"x" * 10, content_type=content_type)
    return upload_id, key


async def stored(engine: AsyncEngine, upload_id: str) -> MediaUpload:
    found = await SqlUploadRepository(engine).get(uuid.UUID(upload_id))
    assert found is not None
    return found


async def upload_rows(engine: AsyncEngine) -> int:
    async with engine.connect() as conn:
        return int(
            (await conn.execute(text("SELECT count(*) FROM iclip.media_uploads"))).scalar_one()
        )


async def confirmed_upload(
    http: httpx.AsyncClient,
    bucket: MemoryObjectStore,
    content: bytes,
    content_type: str = "video/mp4",
    ext: str = "mp4",
) -> tuple[str, str, dict[str, object]]:
    upload_id = (await sign(http, content_type)).json()["uploadId"]
    key = f"iclip/agent/uploads/{upload_id}.{ext}"
    await bucket.put_public_object(object_key=key, content=content, content_type=content_type)
    response = await http.post(f"/uploads/{upload_id}/confirm")
    assert response.status_code == 200, response.text
    return upload_id, key, response.json()


async def test_upload_round_trip_media_kinds_dedup_act_as_and_permissions(
    uploads_app: FastAPI,
    client: httpx.AsyncClient,
    engine: AsyncEngine,
    pg_url: str,
    bucket: MemoryObjectStore,
) -> None:
    # Unprivileged viewer gets 403 on sign & listing
    async with make_client(uploads_app) as viewer:
        await register_and_login(viewer, username="viewer", email="viewer@example.com")
        await set_roles_in_db(pg_url, "viewer@example.com", ["viewer"])
        assert (await sign(viewer, "image/jpeg")).status_code == 403
        me = (await viewer.get("/users/me")).json()["user"]
        assert "inspirations:read" in me["permissions"] and "uploads:write" not in me["permissions"]
        await set_roles_in_db(pg_url, "viewer@example.com", [])
        assert (await viewer.get(f"/conversations/{uuid.uuid4()}/uploads")).status_code == 403

    # Sign & confirm round trip, missing-object 409, idempotent re-confirm
    user_id = await login_as_editor(client, pg_url)
    assert (await client.post(f"/uploads/{uuid.uuid4()}/confirm")).status_code == 409
    assert await upload_rows(engine) == 0

    signed = await sign(client, "video/mp4")
    assert signed.status_code == 200, signed.text
    ticket = signed.json()
    upload_id = ticket["uploadId"]
    assert str(uuid.UUID(upload_id)) == upload_id
    upload_url = urlsplit(ticket["upload"]["url"])
    assert upload_url.scheme == "https" and upload_url.netloc
    assert upload_url.path.endswith(f"/{upload_id}.mp4")
    assert ticket["upload"]["method"] == "PUT"
    assert datetime.fromisoformat(ticket["upload"]["expiresAt"]) > datetime.now(UTC)
    assert ticket["upload"]["headers"] == {
        "Content-Type": "video/mp4",
        "x-oss-meta-uploader": user_id,
    }
    first_key = f"iclip/agent/uploads/{upload_id}.mp4"
    video_bytes = b"MP4DATA" * 10
    await bucket.put_public_object(
        object_key=first_key, content=video_bytes, content_type="video/mp4"
    )
    confirmed = await client.post(f"/uploads/{upload_id}/confirm")
    assert confirmed.status_code == 200, confirmed.text
    body = confirmed.json()
    assert {k: v for k, v in body.items() if k != "createdAt"} == {
        "id": upload_id,
        "kind": "video",
        "url": f"https://cdn.example.test/{first_key}",
        "contentType": "video/mp4",
        "sizeBytes": 70,
        "durationMs": None,
        "width": None,
        "height": None,
        "conversationId": None,
    }
    assert (await client.post(f"/uploads/{upload_id}/confirm")).json() == body

    # Same video uploaded again by same user and another user shares first address & deletes dup
    async with make_client(uploads_app) as sara_http:
        sara_id = await login_as_editor(sara_http, pg_url, username="sara")
        md5 = hashlib.md5(video_bytes).hexdigest()
        for caller, caller_id in ((client, user_id), (sara_http, sara_id)):
            dup_id, dup_key, dup = await confirmed_upload(caller, bucket, video_bytes)
            assert (dup["id"], dup["url"], dup["sizeBytes"]) == (dup_id, body["url"], 70)
            assert (await caller.post(f"/uploads/{dup_id}/confirm")).json() == dup
            assert (first_key in bucket.objects, dup_key in bucket.objects) == (True, False)
            row = await stored(engine, dup_id)
            assert (row.owner_user_id, row.url, row.content_md5) == (
                uuid.UUID(caller_id),
                body["url"],
                md5,
            )

    # Every media kind records correctly (only image stores dims); images/audio do NOT dedup
    for content_type, ext, kind in (
        ("image/png", "png", "image"),
        ("video/mp4", "mp4", "video"),
        ("audio/mpeg", "mp3", "audio"),
        ("audio/wav", "wav", "audio"),
        ("audio/mp4", "m4a", "audio"),
    ):
        uid, _ = await uploaded(client, bucket, content_type, ext)
        res = await client.post(f"/uploads/{uid}/confirm", json={"width": 1200, "height": 1600})
        assert res.status_code == 200, (content_type, res.text)
        row = await stored(engine, uid)
        is_img = kind == "image"
        assert (
            row.kind,
            row.url,
            row.content_type,
            row.size_bytes,
            row.duration_ms,
            row.width,
            row.height,
            row.conversation_id,
            row.owner_user_id,
            row.api_key_id,
        ) == (
            kind,
            res.json()["url"],
            content_type,
            10,
            None,
            1200 if is_img else None,
            1600 if is_img else None,
            None,
            uuid.UUID(user_id),
            None,
        )

    dup_media = b"MEDIADATA" * 10
    for content_type, ext in (("image/png", "png"), ("audio/mpeg", "mp3")):
        id1, k1, u1 = await confirmed_upload(client, bucket, dup_media, content_type, ext)
        id2, k2, u2 = await confirmed_upload(client, bucket, dup_media, content_type, ext)
        assert (u1["url"], u2["url"]) == (
            f"https://cdn.example.test/{k1}",
            f"https://cdn.example.test/{k2}",
        )
        assert (k1 in bucket.objects, k2 in bucket.objects) == (True, True)
        assert [(await stored(engine, i)).content_md5 for i in (id1, id2)] == [None, None]

    # Act-as API key keeps first owner on re-confirm
    async with make_client(uploads_app) as root:
        await register_and_login(root, username="root", email="root@example.com")
        await set_roles_in_db(pg_url, "root@example.com", ["root"])
        issued = (
            await root.post(
                "/api-keys",
                json={"name": "partner-app", "permissions": ["uploads:write", "users:act_as"]},
            )
        ).json()["apiKey"]
        async with make_client(uploads_app) as gateway:
            gateway.headers["Authorization"] = f"Bearer {issued['token']}"
            gw_id, _ = await uploaded(gateway, bucket, "image/png", "png")
            first = await gateway.post(f"/uploads/{gw_id}/confirm", json={"userName": "Sara.Hong"})
            again = await gateway.post(f"/uploads/{gw_id}/confirm", json={"userName": "Eva.Lin"})
        users = (await root.get("/users")).json()["items"]
    assert first.status_code == 200 and again.json() == first.json()
    sara_hong = next(u["id"] for u in users if u["username"] == "Sara.Hong")
    gw_row = await stored(engine, gw_id)
    assert (str(gw_row.owner_user_id), str(gw_row.api_key_id)) == (sara_hong, issued["id"])


@pytest.fixture
async def media_app(
    base_env: None, engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, bucket: MemoryObjectStore
) -> FastAPI:
    for name, value in MEDIA_ENVS.items():
        monkeypatch.setenv(name, value)
    built = build_backed_app(
        config_with_media(),
        engine=engine,
        object_store=bucket,
        queue_connector=InMemoryConnector(),
        media_codec=SOFTWARE,
        credential_probe=KeyCheckingProbe({GOOD_KEY}),
    )
    await seed_agents(config_services_of(built), engine, (AgentSeed("director"),))
    return built


async def open_conversation(http: httpx.AsyncClient) -> str:
    created = await http.post("/conversations", json={"agentId": "director"})
    assert created.status_code == 201, created.text
    return str(created.json()["conversation"]["id"])


async def test_conversation_uploads_paging_permissions_and_separation_from_generations(
    media_app: FastAPI, engine: AsyncEngine, pg_url: str, bucket: MemoryObjectStore
) -> None:
    async with (
        make_client(media_app) as owner_http,
        make_client(media_app) as stranger,
        make_client(media_app) as governor,
    ):
        owner = await login_as_editor(owner_http, pg_url)
        await login_as_editor(stranger, pg_url, username="mallory")
        await register_and_login(governor, username="gov", email="gov@example.com")
        await set_roles_in_db(pg_url, "gov@example.com", ["root"])
        mine, another = await open_conversation(owner_http), await open_conversation(owner_http)

        # Uploads are not generation records
        repo = SqlGenerationRepository(engine)
        generated = await repo.create(
            make_music(owner_user_id=uuid.UUID(owner), conversation_id=uuid.UUID(mine))
        )
        await repo.mark_completed(
            generated.id,
            output=GenerationOutput(url="https://example.test/music.m4a", duration_ms=30_000),
            provider_status="succeeded",
        )

        music_id, _ = await uploaded(owner_http, bucket, "audio/mpeg", "mp3")
        picture_id, _ = await uploaded(owner_http, bucket, "image/png", "png")
        video_id, _ = await uploaded(owner_http, bucket, "video/mp4", "mp4")
        loose_id, _ = await uploaded(owner_http, bucket, "audio/mpeg", "mp3")

        confirmed = await owner_http.post(
            f"/uploads/{music_id}/confirm", json={"conversationId": mine}
        )
        again = await owner_http.post(
            f"/uploads/{music_id}/confirm", json={"conversationId": another}
        )
        assert confirmed.status_code == 200 and again.json() == confirmed.json()
        assert confirmed.json()["conversationId"] == mine
        assert (await owner_http.get(f"/generations/{music_id}")).status_code == 404

        for uid in (picture_id, video_id):
            ok = await owner_http.post(f"/uploads/{uid}/confirm", json={"conversationId": mine})
            assert ok.status_code == 200
            assert (await stored(engine, uid)).conversation_id == uuid.UUID(mine)
        assert (await owner_http.post(f"/uploads/{loose_id}/confirm")).status_code == 200

        # Filter, before cursor paging, separation from generations
        audio = await owner_http.get(f"/conversations/{mine}/uploads", params={"kind": "audio"})
        everything = await owner_http.get(f"/conversations/{mine}/uploads")
        first_page = await owner_http.get(f"/conversations/{mine}/uploads", params={"limit": 2})
        second_page = await owner_http.get(
            f"/conversations/{mine}/uploads",
            params={"limit": 2, "before": first_page.json()["items"][-1]["id"]},
        )
        assert [i["id"] for i in audio.json()["items"]] == [music_id]
        assert [i["id"] for i in everything.json()["items"]] == [video_id, picture_id, music_id]
        assert [i["id"] for i in first_page.json()["items"]] == [video_id, picture_id]
        assert [i["id"] for i in second_page.json()["items"]] == [music_id]
        assert (
            await owner_http.get(
                f"/conversations/{mine}/uploads",
                params={"limit": 2, "before": str(uuid.uuid4())},
            )
        ).status_code == 404
        assert (
            await owner_http.get(f"/conversations/{another}/uploads", params={"kind": "audio"})
        ).json()["items"] == []
        gen_audio = await owner_http.get(
            "/generations", params={"kind": "audio", "conversationId": mine}
        )
        assert [i["id"] for i in gen_audio.json()["items"]] == [str(generated.id)]

        # Listing follows conversation read permission; attaching is owner-only
        path = f"/conversations/{mine}/uploads"
        assert [i["id"] for i in (await governor.get(path)).json()["items"]] == [
            video_id,
            picture_id,
            music_id,
        ]
        assert (await stranger.get(path)).status_code == 404
        for uploader, expected in ((stranger, 404), (governor, 403)):
            bad_id, _ = await uploaded(uploader, bucket, "audio/mpeg", "mp3")
            refused = await uploader.post(
                f"/uploads/{bad_id}/confirm", json={"conversationId": mine}
            )
            assert refused.status_code == expected
    assert await upload_rows(engine) == 4


async def test_routes_are_absent_without_a_bucket(base_env: None, engine: AsyncEngine) -> None:
    app = build_backed_app(make_runtime_config(), engine=engine)
    async with make_client(app) as http:
        assert (
            await http.post("/uploads/sign", json={"contentType": "image/jpeg"})
        ).status_code == 404
        assert (await http.post(f"/uploads/{uuid.uuid4()}/confirm")).status_code == 404
        assert (await http.get(f"/conversations/{uuid.uuid4()}/uploads")).status_code == 404


async def _plant_upload(
    engine: AsyncEngine,
    owner: uuid.UUID,
    conversation_id: uuid.UUID,
    kind: MediaKind,
    created_at: datetime,
) -> MediaUpload:
    upload = await SqlUploadRepository(engine).insert(
        MediaUpload(
            id=uuid.uuid4(),
            owner_user_id=owner,
            api_key_id=None,
            conversation_id=conversation_id,
            kind=kind,
            url=f"https://cdn.test/iclip/agent/uploads/{uuid.uuid4()}.mp3",
            content_type="audio/mpeg",
            size_bytes=10,
            duration_ms=None,
            width=None,
            height=None,
            content_md5=None,
            created_at=created_at,
        )
    )
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE iclip.media_uploads SET created_at = :at WHERE id = :id"),
            {"at": created_at, "id": upload.id},
        )
    return upload


async def test_a_fork_sees_the_uploads_its_source_had_when_it_was_forked(
    engine: AsyncEngine,
) -> None:
    conversations = SqlConversationRepository(engine)
    author, forker = await make_user(engine), await make_user(engine)
    source = await open_conversation_row(conversations, author)
    fork = await open_conversation_row(conversations, forker, forked_from=source.id)
    forked_at = fork.created_at
    before_fork = await _plant_upload(
        engine, author, source.id, "audio", forked_at - timedelta(hours=1)
    )
    video_before_fork = await _plant_upload(
        engine, author, source.id, "video", forked_at - timedelta(minutes=30)
    )
    after_fork = await _plant_upload(
        engine, author, source.id, "audio", forked_at + timedelta(hours=1)
    )
    in_fork = await _plant_upload(engine, forker, fork.id, "audio", forked_at + timedelta(hours=2))

    async def fetch_nothing(url: str, *, max_bytes: int) -> bytes:
        raise AssertionError("列上传不下载")

    async def writable(_principal: Principal, _conversation_id: uuid.UUID) -> None:
        return None

    async def can_read(_principal: Principal, _conversation_id: uuid.UUID) -> bool:
        return True

    service = UploadService(
        FakeBucket(),
        SqlUploadRepository(engine),
        fetch=fetch_nothing,
        conversation_writable=writable,
        lineage=ForkLineageAdapter(conversations=conversations, readable=can_read),
    )
    caller = Principal(
        kind="user",
        user_id=forker,
        permissions=frozenset({"generation:read", "uploads:write"}),
        audit_label="tester",
    )

    audio = await service.conversation_uploads(caller, fork.id, limit=20, kind="audio")
    everything = await service.conversation_uploads(caller, fork.id, limit=20)
    by_address = await service.conversation_uploads_at(
        fork.id, [before_fork.url, after_fork.url, in_fork.url]
    )

    assert [upload.id for upload in audio] == [in_fork.id, before_fork.id]
    assert [upload.id for upload in everything] == [
        in_fork.id,
        video_before_fork.id,
        before_fork.id,
    ]
    assert {url: upload.id for url, upload in by_address.items()} == {
        before_fork.url: before_fork.id,
        in_fork.url: in_fork.id,
    }, "分叉之后源对话才挂上的不算"
