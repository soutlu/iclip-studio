from __future__ import annotations

import base64
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest

from iclip.domains.publishing.buffer import (
    BUFFER_API_URL,
    BUFFER_UPLOAD_URL,
    UNAVAILABLE,
    BufferClient,
    BufferFailure,
    BufferNoAnswer,
    BufferPostMissing,
    BufferRejected,
    BufferUnavailable,
    snapshot_metrics,
)
from tests.helpers.buffer import (
    BUFFER_API_KEY,
    BUFFER_ORGANIZATION_ID,
    FakeBuffer,
    buffer_channel,
    buffer_post,
    query_of,
)

SENT = datetime(2026, 12, 16, 9, 27, 32, 368000, tzinfo=UTC)
UPDATED = datetime(2026, 12, 17, 7, 5, 25, 943000, tzinfo=UTC)
DUE = datetime(2026, 12, 24, 10, 40, 18, tzinfo=UTC)


def client_of(fake: FakeBuffer) -> BufferClient:
    return BufferClient(BUFFER_API_KEY, transport=httpx.MockTransport(fake))


async def test_a_post_is_read_by_id_with_the_key_and_its_metrics_by_type() -> None:
    fake = FakeBuffer(
        posts={
            'post-"quoted"': buffer_post(
                SENT,
                UPDATED,
                {"views": 62, "engagementRate": 4.84},
                external_link="https://www.tiktok.com/@fake/video/1",
            )
        }
    )
    found = await client_of(fake).post('post-"quoted"')

    (request,) = fake.requests
    assert (str(request.url).rstrip("/"), request.method) == (BUFFER_API_URL, "POST")
    assert request.headers["Authorization"] == f"Bearer {BUFFER_API_KEY}"
    assert request.headers["Content-Type"] == "application/json"
    assert fake.asked == ['post-"quoted"']
    assert (found.status, found.sent_at, found.metrics_updated_at) == ("sent", SENT, UPDATED)
    assert found.external_link == "https://www.tiktok.com/@fake/video/1"
    assert found.metrics == {"views": 62, "engagementRate": 4.84}


async def test_a_deleted_post_is_told_apart_from_buffer_being_down() -> None:
    with pytest.raises(BufferPostMissing):
        await client_of(FakeBuffer()).post("post-gone")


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


async def test_channels_are_read_for_the_organization() -> None:
    fake = FakeBuffer(
        channels=[
            buffer_channel("chan-1", name="iris_1017_", display_name="Iris", avatar="https://a/1"),
            buffer_channel("chan-2", name="brand", service="instagram"),
        ]
    )
    found = await client_of(fake).channels(BUFFER_ORGANIZATION_ID)

    assert f'organizationId: "{BUFFER_ORGANIZATION_ID}"' in query_of(fake.requests[0])
    assert [(item.id, item.shown_name, item.service) for item in found] == [
        ("chan-1", "Iris", "tiktok"),
        ("chan-2", "brand", "instagram"),
    ]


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
    ("failure", "error"),
    [
        pytest.param("connect", "ConnectError", id="not-connected"),
        pytest.param("timeout", "ReadTimeout", id="no-answer"),
        pytest.param("status", "HTTPStatus", id="server-error"),
        pytest.param("not_ready", "NotReady", id="asset-not-ready"),
    ],
)
async def test_every_upload_failure_is_safe_to_treat_as_nothing_happened(
    tmp_path: Path, failure: str, error: str
) -> None:
    video = tmp_path / "cut.mp4"
    video.write_bytes(b"x")
    with pytest.raises(BufferUnavailable) as raised:
        await client_of(FakeBuffer(upload_failure=failure)).upload_video(
            video, file_name="cut.mp4", organization_id=BUFFER_ORGANIZATION_ID
        )
    assert raised.value.error == error


async def test_a_post_is_created_now_or_at_its_time_with_the_video_and_ai_label() -> None:
    fake = FakeBuffer()
    client = client_of(fake)

    now = await client.create_post(
        channel_id="chan-1",
        text='Easy on, sharp all day 😀 "loafers"\n#fyp',
        asset_id="asset-1",
        ai_generated=True,
        due_at=None,
    )
    later = await client.create_post(
        channel_id="chan-1",
        text="",
        asset_id="asset-2",
        ai_generated=False,
        due_at=DUE.replace(microsecond=123456),
    )

    assert (now.id, now.status, now.due_at) == ("post-fake-1", "sending", None)
    assert (later.id, later.status, later.due_at) == ("post-fake-2", "scheduled", DUE)
    first, second = fake.creates
    for expected in (
        'text: "Easy on, sharp all day 😀 \\"loafers\\"\\n#fyp"',
        'channelId: "chan-1"',
        "schedulingType: automatic",
        "mode: shareNow",
        "metadata: { tiktok: { isAiGenerated: true } }",
        'assets: [{ video: { id: "asset-1" } }]',
    ):
        assert expected in first, expected
    assert "customScheduled" not in first and "dueAt:" not in first
    assert 'mode: customScheduled, dueAt: "2026-12-24T10:40:18Z"' in second
    assert "isAiGenerated: false" in second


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


async def test_a_post_is_deleted_by_id() -> None:
    fake = FakeBuffer(posts={"post-1": buffer_post(None, None, {}, status="scheduled")})
    await client_of(fake).delete_post("post-1")
    assert fake.posts == {}
    (query,) = fake.deletes
    assert 'deletePost(input: { id: "post-1" })' in query
    with pytest.raises(BufferPostMissing):
        await client_of(fake).delete_post("post-1")


async def test_deleting_without_an_answer_is_not_a_success() -> None:
    fake = FakeBuffer(
        posts={"post-1": buffer_post(None, None, {}, status="scheduled")}, delete_failure="timeout"
    )
    with pytest.raises(BufferNoAnswer):
        await client_of(fake).delete_post("post-1")
    with pytest.raises(BufferRejected):
        await client_of(FakeBuffer(delete_failure="rejected")).delete_post("post-1")


def test_only_known_metrics_are_kept_and_a_zero_reach_beside_views_is_dropped() -> None:
    assert snapshot_metrics({"views": 62, "reach": 0, "saves": 3, "comments": 1}) == {
        "views": 62,
        "comments": 1,
    }
    assert snapshot_metrics({"views": 62, "reach": 40}) == {"views": 62, "reach": 40}
    assert snapshot_metrics({"views": 0, "reach": 0}) == {"views": 0, "reach": 0}
