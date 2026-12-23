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
BAD_SIGN_INPUTS = [
    pytest.param("uploads/a.png", "image/png", id="key-outside-namespace"),
    pytest.param(KEY, " ", id="blank-content-type"),
]


@pytest.fixture(autouse=True)
def no_backoff(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(oss_module, "RETRY_BACKOFF_SECONDS", 0.0)


@pytest.fixture
def frozen_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(time, "time", lambda: 1_800_000_000.0)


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
    headers: dict[str, str] = field(default_factory=dict)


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


def _dual() -> tuple[OssObjectStore, FakeBucket, FakeBucket]:
    data, signing = FakeBucket(listed=[KEY], head=FakeHead("image/png", 1)), FakeBucket()
    return OssObjectStore(INTERNAL, bucket=data, signing_bucket=signing), data, signing


async def _put(
    bucket: FakeBucket | None = None,
    key: str = KEY,
    content: bytes = b"X",
    meta: dict[str, str] | None = None,
) -> str:
    return await _store(bucket).put_public_object(
        object_key=key, content=content, content_type="image/png", metadata=meta
    )


async def test_write_returns_public_url_encodes_the_key_and_writes_metadata() -> None:
    b = FakeBucket()
    assert (
        await _put(b, f"{OSS_ROOT}/generated-images/a b.png", meta={"x-oss-meta-uploader": "u-1"})
        == f"https://cdn.test/{OSS_ROOT}/generated-images/a%20b.png"
    )
    assert b.write_headers == [{"Content-Type": "image/png", "x-oss-meta-uploader": "u-1"}]


async def test_existing_key_is_reused_not_rewritten() -> None:
    existing = FakeBucket(existing={KEY})
    assert await _put(existing) == f"https://cdn.test/{KEY}" and existing.writes == []


@pytest.mark.parametrize(
    "bad_key",
    [
        pytest.param("", id="empty"),
        pytest.param("   ", id="blank"),
        pytest.param("/", id="slash"),
        pytest.param(f"{OSS_ROOT}/a//b", id="double-slash"),
        pytest.param(f"{OSS_ROOT}/../x.png", id="parent-segment"),
        pytest.param(f"{OSS_ROOT}/a/./b.png", id="dot-segment"),
        pytest.param("iclip/other/a.png", id="outside-namespace"),
    ],
)
async def test_keys_that_could_escape_the_prefix_are_rejected(bad_key: str) -> None:
    with pytest.raises(ValueError):
        await _put(key=bad_key)


async def test_empty_content_is_rejected() -> None:
    with pytest.raises(ValueError, match="不能为空"):
        await _put(content=b"")


@pytest.mark.parametrize(
    "err",
    [pytest.param(_timeout(), id="network-blip"), pytest.param(_srv_err(503), id="server-5xx")],
)
async def test_a_transient_failure_is_retried_and_the_write_still_lands(err: Exception) -> None:
    rb = FakeBucket(failures=[err])
    await _put(rb)
    assert len(rb.writes) == 1


async def test_sdk_failure_becomes_one_known_error_once_the_attempts_run_out() -> None:
    exhausted = FakeBucket(failures=[_timeout() for _ in range(RETRY_ATTEMPTS + 1)])
    with pytest.raises(ObjectStoreUnavailable, match=f"试了 {RETRY_ATTEMPTS} 次"):
        await _put(exhausted)
    assert len(exhausted.failures) == 1


async def test_client_side_rejections_are_not_retried() -> None:
    refused = FakeBucket(failures=[_srv_err(403), _srv_err(403)])
    with pytest.raises(ObjectStoreUnavailable) as e403:
        await _put(refused)
    assert "试了" not in str(e403.value) and len(refused.failures) == 1


async def test_find_object_survives_a_network_blip_and_reports_what_the_bucket_says() -> None:
    head = FakeHead(
        "image/png",
        7,
        "0" * 32,
        "Normal",
        headers={"Content-Type": "image/png", "X-Oss-Meta-Task": "t-1"},
    )
    found = await _store(FakeBucket(failures=[_timeout()], listed=[KEY], head=head)).find_object(
        prefix=f"{OSS_ROOT}/generated-images/a."
    )
    assert found is not None and (found.object_key, found.size_bytes, found.object_type) == (
        KEY,
        7,
        "Normal",
    )
    assert found.metadata == {"x-oss-meta-task": "t-1"}


async def test_find_object_returns_none_when_nothing_was_uploaded() -> None:
    assert await _store().find_object(prefix=f"{OSS_ROOT}/uploads/x.") is None


async def test_find_object_refuses_an_ambiguous_prefix() -> None:
    with pytest.raises(ObjectStoreUnavailable):
        await _store(
            FakeBucket(
                listed=[f"{OSS_ROOT}/uploads/x.png", f"{OSS_ROOT}/uploads/x.mp4"],
                head=FakeHead("image/png", 1),
            )
        ).find_object(prefix=f"{OSS_ROOT}/uploads/x.")


async def test_delete_survives_a_network_blip() -> None:
    del_ok = FakeBucket(existing={KEY}, failures=[_timeout()])
    await _store(del_ok).delete_object(KEY)
    assert del_ok.deleted == [KEY]


async def test_a_refused_delete_becomes_the_known_error_without_retrying() -> None:
    del_403 = FakeBucket(existing={KEY}, failures=[_srv_err(403), _srv_err(403)])
    with pytest.raises(ObjectStoreUnavailable, match="删除"):
        await _store(del_403).delete_object(KEY)
    assert len(del_403.failures) == 1


async def test_delete_refuses_keys_outside_the_namespace() -> None:
    with pytest.raises(ValueError, match=OSS_ROOT):
        await _store().delete_object("uploads/a.mp4")


@pytest.mark.parametrize(
    "bad",
    [
        pytest.param("", id="empty"),
        pytest.param("cdn.test", id="no-scheme"),
        pytest.param("ftp://cdn.test", id="not-http"),
    ],
)
def test_public_url_base_must_be_http(bad: str) -> None:
    with pytest.raises(ValueError, match=r"object_store\.public_url_base"):
        validate_public_url_base(bad)


@pytest.mark.parametrize(
    "bad",
    [
        pytest.param("oss.aliyuncs.com", id="no-scheme"),
        pytest.param("ftp://oss.test", id="not-http"),
        pytest.param("https://", id="no-host"),
        pytest.param("https://oss.test/iclip", id="with-path"),
        pytest.param("https://oss.test?x=1", id="with-query"),
    ],
)
def test_an_internal_endpoint_must_be_a_bare_http_origin(bad: str) -> None:
    with pytest.raises(ValueError, match=r"object_store\.internal_endpoint"):
        validate_internal_endpoint(bad)


def test_own_bucket_addresses_are_rewritten_to_the_internal_host() -> None:
    assert (
        oss_fetch_url(INTERNAL)(f"https://cdn.test/{KEY}?x-oss-process=image/info")
        == f"https://iclip.oss-cn-shenzhen-internal.aliyuncs.com/{KEY}?x-oss-process=image/info"
    )


def test_without_an_internal_endpoint_nothing_is_rewritten() -> None:
    assert oss_fetch_url(SETTINGS)(f"https://cdn.test/{KEY}") == f"https://cdn.test/{KEY}"


@pytest.mark.parametrize(
    "other",
    [
        pytest.param("https://vendor.test/a.mp4", id="other-host"),
        pytest.param("https://cdn.test.evil/iclip/agent/a.png", id="lookalike-host"),
        pytest.param("https://cdn.test", id="bare-base"),
        pytest.param("http://cdn.test/iclip/agent/a.png", id="other-scheme"),
    ],
)
def test_other_addresses_are_left_alone_and_not_own_bucket(other: str) -> None:
    assert oss_fetch_url(INTERNAL)(other) == other and not oss_owns_url(INTERNAL)(other)


def test_own_bucket_addresses_are_recognised_with_or_without_an_internal_endpoint() -> None:
    assert oss_owns_url(SETTINGS)(f"https://cdn.test/{KEY}") and oss_owns_url(INTERNAL)(
        f"https://cdn.test/{KEY}"
    )


async def test_reads_writes_and_deletes_go_to_the_data_bucket_and_signing_to_the_other() -> None:
    dual, data, signing = _dual()
    await dual.put_public_object(object_key=KEY, content=b"X", content_type="image/png")
    await dual.delete_object(KEY)
    wanted = {"Content-Type": "image/png", "x-oss-meta-uploader": "3c1e"}
    assert dual.sign_put(object_key=KEY, headers=wanted).endswith("?signed")
    assert (data.signed, signing.writes) == ([], []) and signing.signed[0][3:] == (wanted, True)


@pytest.mark.parametrize(("bad_key", "ctype"), BAD_SIGN_INPUTS)
def test_signed_put_refuses_keys_outside_the_namespace_and_a_blank_type(
    bad_key: str, ctype: str
) -> None:
    dual, _, _ = _dual()
    with pytest.raises(ValueError):
        dual.sign_put(object_key=bad_key, headers={"Content-Type": ctype})


@pytest.mark.parametrize(("bad_key", "ctype"), BAD_SIGN_INPUTS)
def test_a_server_upload_refuses_keys_outside_the_namespace_and_a_blank_type(
    bad_key: str, ctype: str
) -> None:
    dual, _, _ = _dual()
    with pytest.raises(ValueError):
        dual.sign_server_upload(object_key=bad_key, content_type=ctype, expires_seconds=60)


@pytest.mark.usefixtures("frozen_clock")
def test_signed_put_uses_the_public_endpoint_even_with_an_internal_one() -> None:
    real = OssObjectStore(PUB_INT)
    assert (
        urlsplit(real.sign_put(object_key=KEY, headers={"Content-Type": "image/png"})).netloc
        == "iclip.oss-cn-shenzhen.aliyuncs.com"
    )


@pytest.mark.usefixtures("frozen_clock")
def test_a_server_upload_goes_to_the_internal_host_and_binds_only_the_type() -> None:
    signed = OssObjectStore(PUB_INT).sign_server_upload(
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


@pytest.mark.usefixtures("frozen_clock")
def test_a_server_upload_without_an_internal_endpoint_uses_the_public_one() -> None:
    assert (
        urlsplit(
            OssObjectStore(SETTINGS)
            .sign_server_upload(object_key=FILM_KEY, content_type="video/mp4", expires_seconds=3600)
            .url
        ).netloc
        == "iclip.oss.test"
    )
