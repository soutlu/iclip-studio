from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from io import BytesIO
from typing import NoReturn

import httpx
import pytest
from fastapi import FastAPI
from PIL import Image
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker
from structlog.testing import capture_logs

from iclip.common.errors import ValidationFailed
from iclip.domains.identity.acting import ActAs
from iclip.domains.identity.infra_sql import SqlUserRepository
from iclip.domains.identity.models import Principal
from iclip.domains.uploads.api import create_uploads_router
from iclip.domains.uploads.infra_sql import SqlUploadRepository
from iclip.domains.uploads.models import (
    MAX_BYTES,
    MAX_LONG_EDGE_PIXELS,
    MIN_SHORT_EDGE_PIXELS,
    Inheritance,
    MediaUpload,
)
from iclip.domains.uploads.service import UploadService
from iclip.platform.object_store.direct_upload import API_KEY_HEADER, UPLOADER_HEADER
from iclip.platform.object_store.store import ObjectStoreUnavailable
from iclip.platform.outbound.fetch import FetchTooLarge
from iclip.platform.outbound.guard import FetchFailed
from tests.helpers.app import app_with_principal
from tests.helpers.fork_lineage import make_user
from tests.helpers.media import multi_picture_jpeg
from tests.helpers.uploads import FakeBucket

MD5_ETAG = "0123456789ABCDEF0123456789ABCDEF"
EXTERNAL = "https://img.example.com/look.jpg?token=abc"


def _uploader(user_id: uuid.UUID, *, api_key_id: uuid.UUID | None = None) -> Principal:
    return Principal(
        kind="user" if api_key_id is None else "api_key",
        user_id=user_id,
        permissions=frozenset({"uploads:write"}),
        audit_label="tester",
        api_key_id=api_key_id,
        username="tester",
        key_name=None if api_key_id is None else "gateway",
    )


@dataclass
class _FakeFetch:
    body: bytes = b""
    error: Exception | None = None
    calls: list[tuple[str, int]] = field(default_factory=list[tuple[str, int]])

    async def __call__(self, url: str, *, max_bytes: int) -> bytes:
        self.calls.append((url, max_bytes))
        if self.error is not None:
            raise self.error
        return self.body


async def _no_conversation(_principal: Principal, _conversation_id: uuid.UUID) -> NoReturn:
    raise AssertionError("挂对话的确认在 test_uploads.py 里覆盖")


class _NoLineage:
    async def ancestry(self, conversation_id: uuid.UUID) -> Inheritance:
        raise AssertionError("列上传在 test_uploads.py 里覆盖")

    async def readable(self, principal: Principal, conversation_id: uuid.UUID) -> bool:
        raise AssertionError("列上传在 test_uploads.py 里覆盖")


def _service(
    engine: AsyncEngine,
    bucket: FakeBucket,
    *,
    repo: SqlUploadRepository | None = None,
    fetch: _FakeFetch | None = None,
) -> UploadService:
    return UploadService(
        bucket,
        repo or SqlUploadRepository(engine),
        fetch=fetch or _FakeFetch(),
        conversation_writable=_no_conversation,
        lineage=_NoLineage(),
    )


def _http_app(
    engine: AsyncEngine,
    bucket: FakeBucket,
    *,
    granted: Principal | None,
    repo: SqlUploadRepository | None = None,
) -> FastAPI:
    app = app_with_principal(granted)
    app.include_router(
        create_uploads_router(
            _service(engine, bucket, repo=repo),
            act_as=ActAs(SqlUserRepository(async_sessionmaker(engine, expire_on_commit=False))),
        )
    )
    return app


def _client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver")


async def _sign(
    http: httpx.AsyncClient,
    content_type: str = "image/jpeg",
    *,
    width: int | None = 1200,
    height: int | None = 1600,
    purpose: str | None = None,
) -> httpx.Response:
    body: dict[str, object] = {"contentType": content_type}
    if purpose is not None:
        body["purpose"] = purpose
    if width is not None:
        body["width"] = width
    if height is not None:
        body["height"] = height
    return await http.post("/uploads/sign", json=body)


async def _row_count(engine: AsyncEngine) -> int:
    async with engine.connect() as conn:
        return int(
            (await conn.execute(text("SELECT count(*) FROM iclip.media_uploads"))).scalar_one()
        )


def _picture(width: int = 1200, height: int = 1600, fmt: str = "PNG") -> bytes:
    out = BytesIO()
    Image.new("RGB", (width, height), "white").save(out, format=fmt)
    return out.getvalue()


async def test_sign_enforces_auth_permissions_api_key_headers_and_input_bounds(
    engine: AsyncEngine,
) -> None:
    me, key = await make_user(engine), uuid.uuid4()
    bucket = FakeBucket()

    async with _client(_http_app(engine, bucket, granted=None)) as anon:
        for path in ("/uploads/sign", f"/uploads/{uuid.uuid4()}/confirm"):
            assert (await anon.post(path, json={"contentType": "image/jpeg"})).status_code == 401

    reader = Principal(
        kind="user", user_id=me, permissions=frozenset({"inspirations:read"}), audit_label="viewer"
    )
    async with _client(_http_app(engine, bucket, granted=reader)) as no_write:
        assert (await _sign(no_write)).status_code == 403
        assert (await no_write.post(f"/uploads/{uuid.uuid4()}/confirm")).status_code == 403

    async with _client(_http_app(engine, bucket, granted=_uploader(me, api_key_id=key))) as http:
        for bad_type in ("application/pdf", "image/gif", "", "视频"):
            assert (await _sign(http, bad_type)).status_code == 422
        for w, h in (
            (MIN_SHORT_EDGE_PIXELS - 1, 4000),
            (4000, MIN_SHORT_EDGE_PIXELS - 1),
            (MAX_LONG_EDGE_PIXELS + 1, 4000),
            (4000, MAX_LONG_EDGE_PIXELS + 1),
            (None, None),
            (1200, None),
        ):
            assert (await _sign(http, width=w, height=h)).status_code == 422
        assert bucket.signed == []

        signed = await _sign(http)
        assert signed.status_code == 200, signed.text
        expected_headers = {
            "Content-Type": "image/jpeg",
            UPLOADER_HEADER: str(me),
            API_KEY_HEADER: str(key),
        }
        assert signed.json()["upload"]["headers"] == expected_headers
        assert bucket.signed[0][1] == expected_headers

        for w, h in (
            (MIN_SHORT_EDGE_PIXELS, MIN_SHORT_EDGE_PIXELS),
            (MAX_LONG_EDGE_PIXELS, MAX_LONG_EDGE_PIXELS),
        ):
            assert (await _sign(http, width=w, height=h)).status_code == 200
        assert (await _sign(http, "video/mp4", width=None, height=None)).status_code == 200

        assert (await _sign(http, width=800, height=40, purpose="feedback")).status_code == 200
        for w, h in ((MAX_LONG_EDGE_PIXELS + 1, 40), (None, None)):
            assert (await _sign(http, width=w, height=h, purpose="feedback")).status_code == 422


async def test_confirm_validates_size_limits_dimensions_and_bucket_content_type(
    engine: AsyncEngine,
) -> None:
    me = await make_user(engine)
    bucket = FakeBucket()
    async with _client(_http_app(engine, bucket, granted=_uploader(me))) as http:
        img_id = (await _sign(http)).json()["uploadId"]
        bucket.put(f"iclip/agent/uploads/{img_id}.jpg", content_type="image/jpeg")
        bad_dims = await http.post(
            f"/uploads/{img_id}/confirm",
            json={"width": MIN_SHORT_EDGE_PIXELS - 1, "height": 1600},
        )
        assert bad_dims.status_code == 422
        no_dims = await http.post(f"/uploads/{img_id}/confirm")
        assert no_dims.status_code == 200, no_dims.text
        assert (no_dims.json()["width"], no_dims.json()["height"]) == (None, None)

        audio_id = (await _sign(http, "audio/mpeg", width=None, height=None)).json()["uploadId"]
        bucket.put(
            f"iclip/agent/uploads/{audio_id}.mp3",
            content_type="audio/mpeg",
            size_bytes=MAX_BYTES["audio"] + 1,
        )
        assert MAX_BYTES["audio"] == 50 * 1024 * 1024
        big_audio = await http.post(f"/uploads/{audio_id}/confirm")
        assert big_audio.status_code == 422 and "50" in big_audio.json()["detail"]

        big_img_id = (await _sign(http)).json()["uploadId"]
        bucket.put(
            f"iclip/agent/uploads/{big_img_id}.jpg",
            content_type="image/jpeg",
            size_bytes=MAX_BYTES["image"] + 1,
        )
        assert (await http.post(f"/uploads/{big_img_id}/confirm")).status_code == 422

        pdf_id = (await _sign(http)).json()["uploadId"]
        bucket.put(f"iclip/agent/uploads/{pdf_id}.jpg", content_type="application/pdf")
        assert (await http.post(f"/uploads/{pdf_id}/confirm")).status_code == 422

    assert await _row_count(engine) == 1, "核对不过的都不入库"


async def test_ineligible_etags_skip_md5_and_dedup_handles_delete_failure_and_race(
    engine: AsyncEngine,
) -> None:
    me = await make_user(engine)
    bucket = FakeBucket()
    repo = SqlUploadRepository(engine)

    async with _client(_http_app(engine, bucket, granted=_uploader(me), repo=repo)) as http:
        for content_type, ext, etag, object_type in (
            ("image/jpeg", "jpg", MD5_ETAG, "Normal"),
            ("video/mp4", "mp4", MD5_ETAG, "Multipart"),
            ("video/mp4", "mp4", MD5_ETAG, "Appendable"),
            ("video/mp4", "mp4", f"{MD5_ETAG[:-2]}-3", "Normal"),
            ("video/mp4", "mp4", None, "Normal"),
            ("video/mp4", "mp4", MD5_ETAG, None),
        ):
            upload_id = (await _sign(http, content_type)).json()["uploadId"]
            key = f"iclip/agent/uploads/{upload_id}.{ext}"
            bucket.put(key, content_type=content_type, etag=etag, object_type=object_type)
            res = await http.post(f"/uploads/{upload_id}/confirm")
            assert res.status_code == 200, (content_type, etag, object_type, res.text)
            assert res.json()["url"] == bucket.public_url(key)
            row = await repo.get(uuid.UUID(upload_id))
            assert row is not None and row.content_md5 is None

        first_id = uuid.uuid4()
        first_key = f"iclip/agent/uploads/{first_id}.mp4"
        bucket.put(first_key, content_type="video/mp4", size_bytes=70, etag=MD5_ETAG)
        earlier = await repo.insert(
            MediaUpload(
                id=first_id,
                owner_user_id=me,
                api_key_id=None,
                conversation_id=None,
                kind="video",
                url=bucket.public_url(first_key),
                content_type="video/mp4",
                size_bytes=70,
                duration_ms=30_000,
                width=1080,
                height=1920,
                content_md5=MD5_ETAG.lower(),
                created_at=datetime.now(UTC),
            )
        )

        bucket.delete_fails = True
        dup_id = (await _sign(http, "video/mp4", width=None, height=None)).json()["uploadId"]
        dup_key = f"iclip/agent/uploads/{dup_id}.mp4"
        bucket.put(dup_key, content_type="video/mp4", etag=MD5_ETAG)
        with capture_logs() as logs:
            res = await http.post(f"/uploads/{dup_id}/confirm")
        assert res.status_code == 200 and res.json()["url"] == earlier.url
        warnings = [entry for entry in logs if entry["log_level"] == "warning"]
        assert [(entry["upload_id"], entry["object_key"]) for entry in warnings] == [
            (uuid.UUID(dup_id), dup_key)
        ]
        assert dup_key in bucket.objects

    class _LateSqlUploadRepository(SqlUploadRepository):
        def __init__(self) -> None:
            super().__init__(engine)
            self._missed = False

        async def get(self, upload_id: uuid.UUID) -> MediaUpload | None:
            if not self._missed:
                self._missed = True
                return None
            return await super().get(upload_id)

    bucket.delete_fails = False
    race_id = uuid.uuid4()
    race_key = f"iclip/agent/uploads/{race_id}.mp4"
    race_etag = "FEDCBA9876543210FEDCBA9876543210"
    bucket.put(race_key, content_type="video/mp4", etag=race_etag)
    first = await repo.insert(
        MediaUpload(
            id=race_id,
            owner_user_id=me,
            api_key_id=None,
            conversation_id=None,
            kind="video",
            url=bucket.public_url(race_key),
            content_type="video/mp4",
            size_bytes=1024,
            duration_ms=None,
            width=None,
            height=None,
            content_md5=race_etag.lower(),
            created_at=datetime.now(UTC),
        )
    )
    confirmed = await _service(engine, bucket, repo=_LateSqlUploadRepository()).confirm(
        _uploader(me), race_id
    )
    assert confirmed == first
    assert race_key in bucket.objects, "找到的是自己，不当重复的那份删掉"


async def test_import_image_handles_mpo_jpeg_audit_metadata_invalid_inputs_and_store_errors(
    engine: AsyncEngine,
) -> None:
    me, key_id = await make_user(engine), uuid.uuid4()
    principal = _uploader(me, api_key_id=key_id)
    repo = SqlUploadRepository(engine)

    bucket = FakeBucket()
    png = _picture()
    fetch = _FakeFetch(body=png)
    upload_id = uuid.uuid4()
    url = await _service(engine, bucket, repo=repo, fetch=fetch).import_image(
        principal, EXTERNAL, upload_id=upload_id
    )
    object_key = f"iclip/agent/uploads/{upload_id}.png"
    assert url == f"https://cdn.test/{object_key}"
    assert fetch.calls == [(EXTERNAL, MAX_BYTES["image"])]
    assert bucket.written[object_key] == (
        png,
        {UPLOADER_HEADER: str(me), API_KEY_HEADER: str(key_id)},
    )
    stored = await repo.get(upload_id)
    assert stored is not None
    assert (stored.owner_user_id, stored.api_key_id, stored.width, stored.height) == (
        me,
        key_id,
        1200,
        1600,
    )

    mpo_id = uuid.uuid4()
    mpo_url = await _service(
        engine, bucket, repo=repo, fetch=_FakeFetch(body=multi_picture_jpeg())
    ).import_image(_uploader(me), EXTERNAL, upload_id=mpo_id)
    mpo_key = f"iclip/agent/uploads/{mpo_id}.jpg"
    assert mpo_url == f"https://cdn.test/{mpo_key}"
    assert bucket.objects[mpo_key].content_type == "image/jpeg"

    before_count = await _row_count(engine)
    for bad_fetch in (
        _FakeFetch(body=b"<html>not found</html>"),
        _FakeFetch(body=_picture(fmt="GIF")),
        _FakeFetch(body=_picture(200, 1200)),
        _FakeFetch(body=_picture(800, 6400)),
        _FakeFetch(body=b"x" * (MAX_BYTES["image"] + 1)),
        _FakeFetch(error=FetchFailed("对方回了 404")),
        _FakeFetch(error=FetchFailed("img.example.com 解析到了非公网地址 10.0.0.1")),
        _FakeFetch(error=FetchTooLarge("太大")),
    ):
        fresh_bucket = FakeBucket()
        with pytest.raises(ValidationFailed):
            await _service(engine, fresh_bucket, repo=repo, fetch=bad_fetch).import_image(
                _uploader(me), EXTERNAL, upload_id=uuid.uuid4()
            )
        assert fresh_bucket.written == {}

    broken_bucket = FakeBucket()
    broken_bucket.put_fails = True
    with pytest.raises(ObjectStoreUnavailable):
        await _service(engine, broken_bucket, repo=repo, fetch=_FakeFetch(body=png)).import_image(
            _uploader(me), EXTERNAL, upload_id=uuid.uuid4()
        )
    assert await _row_count(engine) == before_count
