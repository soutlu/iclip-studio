from __future__ import annotations

import base64
from pathlib import Path

import httpx
import pytest

from iclip.domains.publishing.buffer import (
    BUFFER_UPLOAD_URL,
    UNAVAILABLE,
    BufferClient,
    BufferFailure,
    BufferNoAnswer,
    BufferRejected,
    BufferUnavailable,
)
from tests.helpers.buffer import (
    BUFFER_API_KEY,
    BUFFER_ORGANIZATION_ID,
    FakeBuffer,
    buffer_post,
)


def client_of(fake: FakeBuffer) -> BufferClient:
    return BufferClient(BUFFER_API_KEY, transport=httpx.MockTransport(fake))


@pytest.mark.parametrize(
    ("failure", "error", "status"),
    [
        pytest.param("timeout", "ReadTimeout", None, id="timeout"),
        pytest.param("status", "HTTPStatus", 502, id="status"),
        pytest.param("body", "InvalidBody", 200, id="not-json"),
        pytest.param("graphql", "GraphQLError", 200, id="graphql-errors"),
    ],
)
async def test_every_read_failure_becomes_one_exception_without_the_answer(
    failure: str, error: str, status: int | None
) -> None:
    fake = FakeBuffer(failures={"post-1": failure})
    with pytest.raises(BufferUnavailable) as raised:
        await client_of(fake).post("post-1")
    assert (str(raised.value), raised.value.error, raised.value.status) == (
        UNAVAILABLE,
        error,
        status,
    )


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({"data": {"post": None}}, id="null-post"),
        pytest.param({"data": None}, id="null-data"),
        pytest.param(
            {"data": {"post": {"status": "sent", "sentAt": None, "metrics": []}}},
            id="missing-fields",
        ),
    ],
)
async def test_an_unexpected_answer_is_a_failure(body: dict[str, object]) -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=body)

    client = BufferClient(BUFFER_API_KEY, transport=httpx.MockTransport(answer))
    with pytest.raises(BufferUnavailable) as raised:
        await client.post("post-1")
    assert raised.value.error == "InvalidBody"


async def test_a_video_is_streamed_from_the_file_in_one_request_with_its_length(
    tmp_path: Path,
) -> None:
    video = tmp_path / "cut.mp4"
    content = b"fake-video-bytes" * 100_000
    video.write_bytes(content)
    fake = FakeBuffer()

    asset_id = await client_of(fake).upload_video(
        video, file_name="20261216_成片_V1.mp4", organization_id=BUFFER_ORGANIZATION_ID
    )

    assert asset_id == "asset-fake-1"
    (request,) = fake.uploads
    assert str(request.url) == BUFFER_UPLOAD_URL
    headers = request.headers
    assert headers["Authorization"] == f"Bearer {BUFFER_API_KEY}"
    assert headers["Tus-Resumable"] == "1.0.0"
    assert headers["Content-Type"] == "application/offset+octet-stream"
    assert headers["Content-Length"] == headers["Upload-Length"] == str(len(content))
    assert "Transfer-Encoding" not in headers
    name = base64.b64encode("20261216_成片_V1.mp4".encode()).decode()
    org = base64.b64encode(BUFFER_ORGANIZATION_ID.encode()).decode()
    assert headers["Upload-Metadata"] == f"filename {name},organizationId {org}"
    assert fake.uploaded == [content]


@pytest.mark.parametrize(
    ("failure", "raised_type", "error"),
    [
        pytest.param("connect", BufferUnavailable, "ConnectError", id="not-sent"),
        pytest.param("timeout", BufferNoAnswer, "ReadTimeout", id="sent-no-answer"),
        pytest.param("status", BufferNoAnswer, "HTTPStatus", id="server-error"),
        pytest.param("rejected", BufferRejected, "InvalidInputError", id="rejected"),
    ],
)
async def test_creating_a_post_tells_not_sent_from_unknown_and_never_retries(
    failure: str, raised_type: type[BufferFailure], error: str
) -> None:
    fake = FakeBuffer(create_failure=failure)
    with pytest.raises(raised_type) as raised:
        await client_of(fake).create_post(
            channel_id="chan-1", text="", asset_id="asset-1", ai_generated=True, due_at=None
        )
    assert raised.value.error == error
    assert len(fake.creates) == 1
    if isinstance(raised.value, BufferRejected):
        assert raised.value.reason == "Video is too long for this channel"


async def test_a_4xx_on_a_write_is_a_rejection() -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, text="unauthorized")

    client = BufferClient(BUFFER_API_KEY, transport=httpx.MockTransport(answer))
    with pytest.raises(BufferRejected) as raised:
        await client.delete_post("post-1")
    assert (raised.value.reason, raised.value.status) == ("HTTP 401", 401)


async def test_deleting_without_an_answer_is_not_a_success() -> None:
    fake = FakeBuffer(
        posts={"post-1": buffer_post(None, None, {}, status="scheduled")}, delete_failure="timeout"
    )
    with pytest.raises(BufferNoAnswer):
        await client_of(fake).delete_post("post-1")
    with pytest.raises(BufferRejected):
        await client_of(FakeBuffer(delete_failure="rejected")).delete_post("post-1")
