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
from iclip.platform.db.engine import build_engine
from iclip.platform.media.codec import SOFTWARE
from tests.helpers.agents import CONVERSABLE_SEEDS, seed_agents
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
from tests.helpers.pg import connected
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
    built = build_backed_app(
        make_runtime_config(object_store=TEST_OBJECT_STORE),
        engine=engine,
        object_store=bucket,
        credential_probe=KeyCheckingProbe({GOOD_KEY}),
    )
    await seed_agents(config_services_of(built), engine, CONVERSABLE_SEEDS)
    return built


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


async def stored(pg_url: str, upload_id: str) -> MediaUpload:
    engine = build_engine(pg_url)
    try:
        found = await SqlUploadRepository(engine).get(uuid.UUID(upload_id))
    finally:
        await engine.dispose()
    assert found is not None
    return found


async def upload_rows(pg_url: str) -> int:
    async with connected(pg_url) as conn:
        found = await conn.execute(text("SELECT count(*) FROM iclip.media_uploads"))
        return int(found.scalar_one())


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


async def test_upload_round_trip_hands_back_the_record(
    client: httpx.AsyncClient, pg_url: str, bucket: MemoryObjectStore
) -> None:
    user_id = await login_as_editor(client, pg_url)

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
    await bucket.put_public_object(
        object_key=f"iclip/agent/uploads/{upload_id}.mp4",
        content=b"MP4DATA" * 10,
        content_type="video/mp4",
    )

    confirmed = await client.post(f"/uploads/{upload_id}/confirm")

    assert confirmed.status_code == 200, confirmed.text
    body = confirmed.json()
    assert {key: value for key, value in body.items() if key != "createdAt"} == {
        "id": upload_id,
        "kind": "video",
        "url": f"https://cdn.example.test/iclip/agent/uploads/{upload_id}.mp4",
        "contentType": "video/mp4",
        "sizeBytes": 70,
        "durationMs": None,
        "width": None,
        "height": None,
        "conversationId": None,
    }, "大小与类型取对象存储报的，时长不量，视频不记宽高"
    again = await client.post(f"/uploads/{upload_id}/confirm")
    assert again.json() == body


async def test_confirming_something_nobody_uploaded_is_a_conflict(
    client: httpx.AsyncClient, pg_url: str
) -> None:
    await login_as_editor(client, pg_url)

    assert (await client.post(f"/uploads/{uuid.uuid4()}/confirm")).status_code == 409
    assert await upload_rows(pg_url) == 0, "核对不过不落记录"


async def test_confirming_records_every_media_type_even_without_media_generation(
    client: httpx.AsyncClient, pg_url: str, bucket: MemoryObjectStore
) -> None:
    user_id = await login_as_editor(client, pg_url)
    for content_type, ext, kind in (
        ("image/png", "png", "image"),
        ("video/mp4", "mp4", "video"),
        ("audio/mpeg", "mp3", "audio"),
        ("audio/wav", "wav", "audio"),
        ("audio/mp4", "m4a", "audio"),
    ):
        upload_id, _ = await uploaded(client, bucket, content_type, ext)
        confirmed = await client.post(
            f"/uploads/{upload_id}/confirm", json={"width": 1200, "height": 1600}
        )
        assert confirmed.status_code == 200, (content_type, confirmed.text)
        row = await stored(pg_url, upload_id)
        image = kind == "image"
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
            confirmed.json()["url"],
            content_type,
            10,
            None,
            1200 if image else None,
            1600 if image else None,
            None,
            uuid.UUID(user_id),
            None,
        ), "只有图片记报上来的宽高；时长不量"


async def test_confirming_again_keeps_the_one_record_and_its_first_owner(
    uploads_app: FastAPI, pg_url: str, bucket: MemoryObjectStore
) -> None:
    async with make_client(uploads_app) as root:
        await register_and_login(root)
        await set_roles_in_db(pg_url, "logan@example.com", ["root"])
        created = await root.post(
            "/api-keys",
            json={"name": "partner-app", "permissions": ["uploads:write", "users:act_as"]},
        )
        assert created.status_code == 201, created.text
        issued = created.json()["apiKey"]
        async with make_client(uploads_app) as gateway:
            gateway.headers["Authorization"] = f"Bearer {issued['token']}"
            upload_id, _ = await uploaded(gateway, bucket, "image/png", "png")
            first = await gateway.post(
                f"/uploads/{upload_id}/confirm", json={"userName": "Sara.Hong"}
            )
            again = await gateway.post(
                f"/uploads/{upload_id}/confirm", json={"userName": "Eva.Lin"}
            )
        users = (await root.get("/users")).json()["items"]

    assert first.status_code == 200, first.text
    assert again.json() == first.json()
    assert await upload_rows(pg_url) == 1
    row = await stored(pg_url, upload_id)
    sara = next(user["id"] for user in users if user["username"] == "Sara.Hong")
    assert (str(row.owner_user_id), str(row.api_key_id)) == (sara, issued["id"])


@pytest.mark.parametrize("second_user", ["logan", "sara"], ids=["同一个人", "另一个人"])
async def test_the_same_video_uploaded_again_shares_the_first_address(
    uploads_app: FastAPI, pg_url: str, bucket: MemoryObjectStore, second_user: str
) -> None:
    content = b"MP4DATA" * 10
    async with make_client(uploads_app) as first_http, make_client(uploads_app) as second_http:
        first_user_id = await login_as_editor(first_http, pg_url)
        second_user_id = (
            first_user_id
            if second_user == "logan"
            else await login_as_editor(second_http, pg_url, username=second_user)
        )
        second_client = first_http if second_user == "logan" else second_http
        first_id, first_key, first = await confirmed_upload(first_http, bucket, content)
        second_id, second_key, second = await confirmed_upload(second_client, bucket, content)
        again = await second_client.post(f"/uploads/{second_id}/confirm")

    assert first["url"] == f"https://cdn.example.test/{first_key}"
    assert (second["id"], second["url"], second["sizeBytes"]) == (second_id, first["url"], 70)
    assert again.status_code == 200, again.text
    assert again.json() == second
    assert (first_key in bucket.objects, second_key in bucket.objects) == (True, False)
    assert await upload_rows(pg_url) == 2
    first_row, second_row = await stored(pg_url, first_id), await stored(pg_url, second_id)
    md5 = hashlib.md5(content).hexdigest()
    assert (first_row.owner_user_id, first_row.url, first_row.content_md5) == (
        uuid.UUID(first_user_id),
        first["url"],
        md5,
    )
    assert (second_row.owner_user_id, second_row.url, second_row.content_md5) == (
        uuid.UUID(second_user_id),
        first["url"],
        md5,
    )


async def test_the_same_image_or_music_uploaded_twice_keeps_two_addresses(
    client: httpx.AsyncClient, pg_url: str, bucket: MemoryObjectStore
) -> None:
    await login_as_editor(client, pg_url)
    content = b"MEDIADATA" * 10
    for content_type, ext in (("image/png", "png"), ("audio/mpeg", "mp3")):
        first_id, first_key, first = await confirmed_upload(
            client, bucket, content, content_type, ext
        )
        second_id, second_key, second = await confirmed_upload(
            client, bucket, content, content_type, ext
        )
        assert (first["url"], second["url"]) == (
            f"https://cdn.example.test/{first_key}",
            f"https://cdn.example.test/{second_key}",
        )
        assert (first_key in bucket.objects, second_key in bucket.objects) == (True, True)
        rows = [await stored(pg_url, upload_id) for upload_id in (first_id, second_id)]
        assert [row.content_md5 for row in rows] == [None, None]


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
    await seed_agents(config_services_of(built), engine, CONVERSABLE_SEEDS)
    return built


async def test_uploads_are_not_generation_records(
    media_app: FastAPI, pg_url: str, bucket: MemoryObjectStore
) -> None:
    async with make_client(media_app) as http:
        await login_as_editor(http, pg_url)
        for content_type, ext in (("image/png", "png"), ("video/mp4", "mp4"), ("audio/mp4", "m4a")):
            upload_id, _ = await uploaded(http, bucket, content_type, ext)
            assert (await http.post(f"/uploads/{upload_id}/confirm")).status_code == 200
            assert (await http.get(f"/generations/{upload_id}")).status_code == 404
        listed = await http.get("/generations")

    assert listed.json()["items"] == []
    assert await upload_rows(pg_url) == 3


async def open_conversation(http: httpx.AsyncClient) -> str:
    created = await http.post("/conversations", json={"agentId": "director"})
    assert created.status_code == 201, created.text
    return str(created.json()["conversation"]["id"])


async def test_conversation_uploads_filter_page_with_before_and_stay_separate_from_generations(
    media_app: FastAPI, pg_url: str, bucket: MemoryObjectStore
) -> None:
    async with make_client(media_app) as http:
        owner = await login_as_editor(http, pg_url)
        mine, another = await open_conversation(http), await open_conversation(http)
        engine = build_engine(pg_url)
        try:
            repo = SqlGenerationRepository(engine)
            generated = await repo.create(
                make_music(owner_user_id=uuid.UUID(owner), conversation_id=uuid.UUID(mine))
            )
            await repo.mark_completed(
                generated.id,
                output=GenerationOutput(url="https://example.test/music.m4a", duration_ms=30_000),
                provider_status="succeeded",
            )
        finally:
            await engine.dispose()
        music_id, _ = await uploaded(http, bucket, "audio/mpeg", "mp3")
        picture_id, _ = await uploaded(http, bucket, "image/png", "png")
        video_id, _ = await uploaded(http, bucket, "video/mp4", "mp4")
        loose_id, _ = await uploaded(http, bucket, "audio/mpeg", "mp3")

        confirmed = await http.post(f"/uploads/{music_id}/confirm", json={"conversationId": mine})
        again = await http.post(f"/uploads/{music_id}/confirm", json={"conversationId": another})
        await http.post(f"/uploads/{picture_id}/confirm", json={"conversationId": mine})
        await http.post(f"/uploads/{video_id}/confirm", json={"conversationId": mine})
        await http.post(f"/uploads/{loose_id}/confirm")
        audio = await http.get(f"/conversations/{mine}/uploads", params={"kind": "audio"})
        everything = await http.get(f"/conversations/{mine}/uploads")
        first_page = await http.get(f"/conversations/{mine}/uploads", params={"limit": 2})
        second_page = await http.get(
            f"/conversations/{mine}/uploads",
            params={"limit": 2, "before": first_page.json()["items"][-1]["id"]},
        )
        missing_cursor = await http.get(
            f"/conversations/{mine}/uploads", params={"limit": 2, "before": str(uuid.uuid4())}
        )
        elsewhere = await http.get(f"/conversations/{another}/uploads", params={"kind": "audio"})
        generated_audio = await http.get(
            "/generations", params={"kind": "audio", "conversationId": mine}
        )

    assert confirmed.status_code == 200, confirmed.text
    assert again.json() == confirmed.json()
    assert confirmed.json()["conversationId"] == mine
    assert [item["id"] for item in audio.json()["items"]] == [music_id]
    assert [item["id"] for item in everything.json()["items"]] == [video_id, picture_id, music_id]
    assert [item["id"] for item in first_page.json()["items"]] == [video_id, picture_id]
    assert [item["id"] for item in second_page.json()["items"]] == [music_id]
    assert missing_cursor.status_code == 404
    assert elsewhere.json()["items"] == []
    assert [item["id"] for item in generated_audio.json()["items"]] == [str(generated.id)]


async def test_a_conversations_uploads_are_listed_for_whoever_can_read_it(
    uploads_app: FastAPI, pg_url: str, bucket: MemoryObjectStore
) -> None:
    async with (
        make_client(uploads_app) as owner,
        make_client(uploads_app) as stranger,
        make_client(uploads_app) as governor,
    ):
        await login_as_editor(owner, pg_url)
        await login_as_editor(stranger, pg_url, username="mallory")
        await register_and_login(governor, username="gov", email="gov@example.com")
        await set_roles_in_db(pg_url, "gov@example.com", ["root"])
        conversation = await open_conversation(owner)
        upload_id, _ = await uploaded(owner, bucket, "audio/mpeg", "mp3")
        await owner.post(f"/uploads/{upload_id}/confirm", json={"conversationId": conversation})
        path = f"/conversations/{conversation}/uploads"

        seen_by_owner = await owner.get(path)
        seen_by_governor = await governor.get(path)
        seen_by_stranger = await stranger.get(path)

    assert [item["id"] for item in seen_by_owner.json()["items"]] == [upload_id]
    assert [item["id"] for item in seen_by_governor.json()["items"]] == [upload_id]
    assert seen_by_stranger.status_code == 404, "看不见的对话不暴露它有没有上传"


async def test_any_kind_can_be_attached_but_only_to_ones_own_conversation(
    uploads_app: FastAPI, pg_url: str, bucket: MemoryObjectStore
) -> None:
    async with (
        make_client(uploads_app) as owner,
        make_client(uploads_app) as stranger,
        make_client(uploads_app) as governor,
    ):
        await login_as_editor(owner, pg_url)
        await login_as_editor(stranger, pg_url, username="mallory")
        await register_and_login(governor, username="gov", email="gov@example.com")
        await set_roles_in_db(pg_url, "gov@example.com", ["root"])
        conversation = await open_conversation(owner)

        for content_type, ext in (("image/png", "png"), ("video/mp4", "mp4")):
            own_id, _ = await uploaded(owner, bucket, content_type, ext)
            ok = await owner.post(
                f"/uploads/{own_id}/confirm", json={"conversationId": conversation}
            )
            assert ok.status_code == 200, ok.text
            assert (await stored(pg_url, own_id)).conversation_id == uuid.UUID(conversation)

        for uploader, expected in ((stranger, 404), (governor, 403)):
            bad_id, _ = await uploaded(uploader, bucket, "audio/mpeg", "mp3")
            refused = await uploader.post(
                f"/uploads/{bad_id}/confirm", json={"conversationId": conversation}
            )
            assert refused.status_code == expected, refused.text

    assert await upload_rows(pg_url) == 2


async def test_upload_permissions_guard_sign_and_listing(
    client: httpx.AsyncClient, pg_url: str
) -> None:
    await register_and_login(client)
    assert (await sign(client, "image/jpeg")).status_code == 403
    me = (await client.get("/users/me")).json()["user"]
    assert "inspirations:read" in me["permissions"]
    assert "uploads:write" not in me["permissions"]

    await set_roles_in_db(pg_url, "logan@example.com", [])
    assert (await client.get(f"/conversations/{uuid.uuid4()}/uploads")).status_code == 403


async def test_routes_are_absent_without_a_bucket(base_env: None, migrated_pg: str) -> None:
    engine = build_engine(migrated_pg)
    try:
        app = build_backed_app(make_runtime_config(), engine=engine)
        async with make_client(app) as http:
            assert (
                await http.post("/uploads/sign", json={"contentType": "image/jpeg"})
            ).status_code == 404
            assert (await http.post(f"/uploads/{uuid.uuid4()}/confirm")).status_code == 404
            assert (await http.get(f"/conversations/{uuid.uuid4()}/uploads")).status_code == 404
    finally:
        await engine.dispose()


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
