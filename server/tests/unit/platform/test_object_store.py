from __future__ import annotations

import time
from dataclasses import dataclass, field, replace
from urllib.parse import parse_qs, urlsplit

import oss2
import pytest

import iclip.platform.object_store.oss as oss_module
from iclip.platform.object_store.layout import OSS_ROOT
from iclip.platform.object_store.oss import (
    RETRY_ATTEMPTS,
    OssObjectStore,
    OssSettings,
    oss_fetch_url,
    oss_owns_url,
    validate_internal_endpoint,
    validate_public_url_base,
)
from iclip.platform.object_store.store import ObjectStoreUnavailable

SETTINGS = OssSettings("iclip", "https://oss.test", "ak", "sk", "https://cdn.test/")
INTERNAL = replace(SETTINGS, internal_endpoint="https://oss-cn-shenzhen-internal.aliyuncs.com")
PUB_INT = replace(INTERNAL, endpoint="https://oss-cn-shenzhen.aliyuncs.com")
KEY, FILM_KEY = f"{OSS_ROOT}/generated-images/a.png", f"{OSS_ROOT}/whole-films/e.mp4"


@pytest.fixture(autouse=True)
def no_backoff(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(oss_module, "RETRY_BACKOFF_SECONDS", 0.0)


def _timeout() -> oss2.exceptions.RequestError:
    return oss2.exceptions.RequestError(OSError("Read timed out"))


def _srv_err(status: int) -> oss2.exceptions.ServerError:
    return oss2.exceptions.ServerError(status, {}, b"", {})


@dataclass
class FakeHead:
    content_type: str
    content_length: int
    etag: str | None = None
    object_type: str | None = None


@dataclass
class FakeBucket:
    existing: set[str] = field(default_factory=set)
    failures: list[Exception] = field(default_factory=list)
    listed: list[str] = field(default_factory=list)
    head: FakeHead | None = None
    writes: list[tuple[str, bytes, str]] = field(default_factory=list)
    write_headers: list[dict[str, str]] = field(default_factory=list)
    signed: list[tuple[str, str, int, dict[str, str], bool]] = field(default_factory=list)
    deleted: list[str] = field(default_factory=list)

    def _fail(self) -> None:
        if self.failures:
            raise self.failures.pop(0)

    def object_exists(self, key: str) -> bool:
        self._fail()
        return key in self.existing

    def put_object(self, key: str, content: bytes, headers: dict[str, str]) -> None:
        self.writes.append((key, content, headers["Content-Type"]))
        self.write_headers.append(dict(headers))

    def sign_url(
        self,
        method: str,
        key: str,
        expires: int,
        headers: dict[str, str] | None = None,
        slash_safe: bool = False,
    ) -> str:
        self.signed.append((method, key, expires, headers or {}, slash_safe))
        return f"https://oss.test/{key}?signed"

    def list_objects(self, prefix: str, max_keys: int) -> object:
        self._fail()
        keys = [k for k in self.listed if k.startswith(prefix)][:max_keys]
        return type("L", (), {"object_list": [type("I", (), {"key": k})() for k in keys]})()

    def head_object(self, _key: str) -> FakeHead:
        assert self.head is not None
        return self.head

    def delete_object(self, key: str) -> None:
        self._fail()
        self.existing.discard(key)
        self.deleted.append(key)


def _store(bucket: FakeBucket | None = None) -> OssObjectStore:
    return OssObjectStore(SETTINGS, bucket=bucket or FakeBucket())


async def _put(
    bucket: FakeBucket | None = None,
    key: str = KEY,
    content: bytes = b"X",
    meta: dict[str, str] | None = None,
) -> str:
    return await _store(bucket).put_public_object(
        object_key=key, content=content, content_type="image/png", metadata=meta
    )


async def test_put_find_delete_retries_and_input_validation() -> None:
    b = FakeBucket()
    assert (
        await _put(b, f"{OSS_ROOT}/generated-images/a b.png", meta={"x-oss-meta-uploader": "u-1"})
        == f"https://cdn.test/{OSS_ROOT}/generated-images/a%20b.png"
    )
    assert b.write_headers == [{"Content-Type": "image/png", "x-oss-meta-uploader": "u-1"}]

    existing = FakeBucket(existing={KEY})
    assert await _put(existing) == f"https://cdn.test/{KEY}" and existing.writes == []

    for bad_key in (
        "",
        "   ",
        "/",
        f"{OSS_ROOT}/a//b",
        f"{OSS_ROOT}/../x.png",
        f"{OSS_ROOT}/a/./b.png",
        "iclip/other/a.png",
    ):
        with pytest.raises(ValueError):
            await _put(key=bad_key)
    with pytest.raises(ValueError, match="不能为空"):
        await _put(content=b"")

    for err in (_timeout(), _srv_err(503)):
        rb = FakeBucket(failures=[err])
        await _put(rb)
        assert len(rb.writes) == 1
    exhausted = FakeBucket(failures=[_timeout() for _ in range(RETRY_ATTEMPTS + 1)])
    with pytest.raises(ObjectStoreUnavailable, match=f"试了 {RETRY_ATTEMPTS} 次"):
        await _put(exhausted)
    assert len(exhausted.failures) == 1
    refused = FakeBucket(failures=[_srv_err(403), _srv_err(403)])
    with pytest.raises(ObjectStoreUnavailable) as e403:
        await _put(refused)
    assert "试了" not in str(e403.value) and len(refused.failures) == 1

    found = await _store(
        FakeBucket(
            failures=[_timeout()], listed=[KEY], head=FakeHead("image/png", 7, "0" * 32, "Normal")
        )
    ).find_object(prefix=f"{OSS_ROOT}/generated-images/a.")
    assert found is not None and (found.object_key, found.size_bytes, found.object_type) == (
        KEY,
        7,
        "Normal",
    )
    assert await _store().find_object(prefix=f"{OSS_ROOT}/uploads/x.") is None
    with pytest.raises(ObjectStoreUnavailable):
        await _store(
            FakeBucket(
                listed=[f"{OSS_ROOT}/uploads/x.png", f"{OSS_ROOT}/uploads/x.mp4"],
                head=FakeHead("image/png", 1),
            )
        ).find_object(prefix=f"{OSS_ROOT}/uploads/x.")

    del_ok = FakeBucket(existing={KEY}, failures=[_timeout()])
    await _store(del_ok).delete_object(KEY)
    assert del_ok.deleted == [KEY]
    del_403 = FakeBucket(existing={KEY}, failures=[_srv_err(403), _srv_err(403)])
    with pytest.raises(ObjectStoreUnavailable, match="删除"):
        await _store(del_403).delete_object(KEY)
    assert len(del_403.failures) == 1
    with pytest.raises(ValueError, match=OSS_ROOT):
        await _store().delete_object("uploads/a.mp4")


async def test_url_validation_internal_rewrite_bucket_routing_and_signing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for bad in ("", "cdn.test", "ftp://cdn.test"):
        with pytest.raises(ValueError, match=r"object_store\.public_url_base"):
            validate_public_url_base(bad)
    for bad in (
        "oss.aliyuncs.com",
        "ftp://oss.test",
        "https://",
        "https://oss.test/iclip",
        "https://oss.test?x=1",
    ):
        with pytest.raises(ValueError, match=r"object_store\.internal_endpoint"):
            validate_internal_endpoint(bad)

    fetch = oss_fetch_url(INTERNAL)
    assert (
        fetch(f"https://cdn.test/{KEY}?x-oss-process=image/info")
        == f"https://iclip.oss-cn-shenzhen-internal.aliyuncs.com/{KEY}?x-oss-process=image/info"
    )
    assert oss_fetch_url(SETTINGS)(f"https://cdn.test/{KEY}") == f"https://cdn.test/{KEY}"
    for other in (
        "https://vendor.test/a.mp4",
        "https://cdn.test.evil/iclip/agent/a.png",
        "https://cdn.test",
        "http://cdn.test/iclip/agent/a.png",
    ):
        assert fetch(other) == other and not oss_owns_url(INTERNAL)(other)
    assert oss_owns_url(SETTINGS)(f"https://cdn.test/{KEY}") and oss_owns_url(INTERNAL)(
        f"https://cdn.test/{KEY}"
    )

    data, signing = FakeBucket(listed=[KEY], head=FakeHead("image/png", 1)), FakeBucket()
    dual = OssObjectStore(INTERNAL, bucket=data, signing_bucket=signing)
    await dual.put_public_object(object_key=KEY, content=b"X", content_type="image/png")
    await dual.delete_object(KEY)
    wanted = {"Content-Type": "image/png", "x-oss-meta-uploader": "3c1e"}
    assert dual.sign_put(object_key=KEY, headers=wanted).endswith("?signed")
    assert (data.signed, signing.writes) == ([], []) and signing.signed[0][3:] == (wanted, True)

    for bad_key, ctype in (("uploads/a.png", "image/png"), (KEY, " ")):
        with pytest.raises(ValueError):
            dual.sign_put(object_key=bad_key, headers={"Content-Type": ctype})
        with pytest.raises(ValueError):
            dual.sign_server_upload(object_key=bad_key, content_type=ctype, expires_seconds=60)

    monkeypatch.setattr(time, "time", lambda: 1_800_000_000.0)
    real = OssObjectStore(PUB_INT)
    assert (
        urlsplit(real.sign_put(object_key=KEY, headers={"Content-Type": "image/png"})).netloc
        == "iclip.oss-cn-shenzhen.aliyuncs.com"
    )
    signed = real.sign_server_upload(
        object_key=FILM_KEY, content_type="video/mp4", expires_seconds=3600
    )
    parts = urlsplit(signed.url)
    assert (parts.netloc, parts.path, dict(signed.headers)) == (
        "iclip.oss-cn-shenzhen-internal.aliyuncs.com",
        f"/{FILM_KEY}",
        {"Content-Type": "video/mp4"},
    )
    q = {k: v[0] for k, v in parse_qs(parts.query).items()}
    ref = oss2.Bucket(
        oss2.Auth("ak", "sk"), "https://oss-cn-shenzhen-internal.aliyuncs.com", "iclip"
    )

    def sig_for(ct: str) -> str:
        return parse_qs(
            urlsplit(
                ref.sign_url("PUT", FILM_KEY, 3600, slash_safe=True, headers={"Content-Type": ct})
            ).query
        )["Signature"][0]

    assert (
        q["Expires"] == str(1_800_003_600)
        and q["Signature"] == sig_for("video/mp4")
        and q["Signature"] != sig_for("image/png")
    )
    assert (
        urlsplit(
            OssObjectStore(SETTINGS)
            .sign_server_upload(object_key=FILM_KEY, content_type="video/mp4", expires_seconds=3600)
            .url
        ).netloc
        == "iclip.oss.test"
    )
