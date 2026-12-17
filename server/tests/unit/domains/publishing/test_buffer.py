from __future__ import annotations

from datetime import UTC, datetime

import httpx
import pytest

from iclip.domains.publishing.buffer import (
    BUFFER_API_URL,
    READ_FAILED,
    BufferClient,
    BufferUnavailable,
    snapshot_metrics,
)
from tests.helpers.buffer import BUFFER_API_KEY, FakeBuffer, buffer_post

SENT = datetime(2026, 12, 16, 9, 27, 32, 368000, tzinfo=UTC)
UPDATED = datetime(2026, 12, 17, 7, 5, 25, 943000, tzinfo=UTC)


def client_of(fake: FakeBuffer) -> BufferClient:
    return BufferClient(BUFFER_API_KEY, transport=httpx.MockTransport(fake))


async def test_a_post_is_read_by_id_with_the_key_and_its_metrics_by_type() -> None:
    fake = FakeBuffer(
        posts={'post-"quoted"': buffer_post(SENT, UPDATED, {"views": 62, "engagementRate": 4.84})}
    )
    found = await client_of(fake).post('post-"quoted"')

    (request,) = fake.requests
    assert (str(request.url).rstrip("/"), request.method) == (BUFFER_API_URL, "POST")
    assert request.headers["Authorization"] == f"Bearer {BUFFER_API_KEY}"
    assert request.headers["Content-Type"] == "application/json"
    assert fake.asked == ['post-"quoted"']
    assert (found.status, found.sent_at, found.metrics_updated_at) == ("sent", SENT, UPDATED)
    assert found.metrics == {"views": 62, "engagementRate": 4.84}


@pytest.mark.parametrize(
    ("failure", "error", "status"),
    [
        pytest.param("timeout", "ReadTimeout", None, id="timeout"),
        pytest.param("status", "HTTPStatus", 502, id="status"),
        pytest.param("body", "InvalidBody", 200, id="not-json"),
        pytest.param("graphql", "GraphQLError", 200, id="graphql-errors"),
    ],
)
async def test_every_failure_becomes_one_exception_without_the_answer(
    failure: str, error: str, status: int | None
) -> None:
    fake = FakeBuffer(failures={"post-1": failure})
    with pytest.raises(BufferUnavailable) as raised:
        await client_of(fake).post("post-1")
    assert (str(raised.value), raised.value.error, raised.value.status) == (
        READ_FAILED,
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
            id="missing-metrics-updated-at",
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


def test_only_known_metrics_are_kept_and_a_zero_reach_beside_views_is_dropped() -> None:
    assert snapshot_metrics({"views": 62, "reach": 0, "saves": 3, "comments": 1}) == {
        "views": 62,
        "comments": 1,
    }
    assert snapshot_metrics({"views": 62, "reach": 40}) == {"views": 62, "reach": 40}
    assert snapshot_metrics({"views": 0, "reach": 0}) == {"views": 0, "reach": 0}
