from __future__ import annotations

import uuid
from datetime import UTC, datetime

import httpx

from iclip.domains.audit.executions import ExecutionCursor, encode_execution_cursor
from tests.helpers.auth import register_and_login, set_roles_in_db

OVERVIEW = "/audit/overview"
PEOPLE = "/audit/people"
EXECUTIONS = "/audit/executions"
WEEK = {"since": "2026-09-01T00:00:00+08:00", "until": "2026-09-08T00:00:00+08:00"}


async def login_as(client: httpx.AsyncClient, pg_url: str, role: str) -> None:
    email = f"{role}@example.com"
    await register_and_login(client, username=role, email=email)
    await set_roles_in_db(pg_url, email, [role])


async def test_audit_api_permissions_empty_responses_and_parameter_validation(
    client: httpx.AsyncClient, pg_url: str
) -> None:
    for url in (OVERVIEW, PEOPLE, EXECUTIONS):
        assert (await client.get(url, params=WEEK)).status_code == 401

    await login_as(client, pg_url, "editor")
    for url in (OVERVIEW, PEOPLE, EXECUTIONS):
        assert (await client.get(url, params=WEEK)).status_code == 403

    await login_as(client, pg_url, "root")

    # Empty overview, people, and executions
    overview_res = await client.get(OVERVIEW, params=WEEK)
    assert overview_res.status_code == 200, overview_res.text
    body = overview_res.json()
    assert (body["window"]["bucket"], body["window"]["since"]) == ("day", "2026-08-31T16:00:00Z")
    assert "timezone" not in body["window"]
    assert body["window"]["previousUntil"] == body["window"]["since"]
    assert body["current"]["activeDays"] == 0 and body["current"]["metrics"]["runs"] == 0
    assert body["previous"]["metrics"]["activeCycleSeconds"] is None
    assert len(body["series"]) == 7 and all(point["inactive"] for point in body["series"])
    ma7 = body["series"][-1]["ma7"]
    assert ma7["deliveries"]["value"] is None and ma7["tokensPerDelivery"]["value"] is None
    assert body["attemptDistribution"] == [] and body["topShots"] == []

    people = await client.get(PEOPLE, params=WEEK)
    assert people.status_code == 200 and people.json() == {"bucket": "day", "items": []}

    executions = await client.get(
        EXECUTIONS, params={**WEEK, "until": "2999-01-01T00:00:00Z", "sort": "cycle"}
    )
    assert executions.status_code == 200 and executions.json() == {
        "items": [],
        "nextCursor": None,
        "total": 0,
        "flagged": 0,
        "thresholds": {
            "retryAtLeast": 3,
            "stuckHours": 1,
            "spendTimes": 3,
            "taskConversations": 3,
            "spendTokens": None,
        },
    }

    # Window validation on overview & people
    for url in (OVERVIEW, PEOPLE):
        assert (await client.get(url)).status_code == 422
        inv = await client.get(url, params={"since": WEEK["until"], "until": WEEK["since"]})
        assert inv.status_code == 422 and "since" in inv.json()["detail"]
        long_ = await client.get(
            url, params={"since": "2025-01-01T00:00:00Z", "until": "2026-01-03T00:00:00Z"}
        )
        assert long_.status_code == 422 and "366" in long_.json()["detail"]

    # Time points without a timezone are rejected
    for url in (OVERVIEW, PEOPLE, EXECUTIONS):
        for naive in ({"since": "2026-09-01T00:00:00"}, {**WEEK, "until": "2026-09-08T00:00:00"}):
            assert (await client.get(url, params=naive)).status_code == 422, (url, naive)

    # Executions parameter & cursor validation
    tokens_cursor = encode_execution_cursor(
        ExecutionCursor(sort="tokens", order="desc", value=10, conversation_id=uuid.uuid4())
    )
    start_cursor = encode_execution_cursor(
        ExecutionCursor(
            sort="start",
            order="desc",
            value=datetime(2026, 9, 2, tzinfo=UTC),
            conversation_id=uuid.uuid4(),
        )
    )
    assert (await client.get(EXECUTIONS)).status_code == 422
    inv_exec = await client.get(EXECUTIONS, params={"since": WEEK["until"], "until": WEEK["since"]})
    assert inv_exec.status_code == 422 and "since" in inv_exec.json()["detail"]
    assert (await client.get(EXECUTIONS, params={**WEEK, "sort": "sideways"})).status_code == 422
    assert (await client.get(EXECUTIONS, params={**WEEK, "limit": 0})).status_code == 422
    for params in (
        {**WEEK, "cursor": "not-a-cursor"},
        {**WEEK, "sort": "start", "cursor": tokens_cursor},
        {**WEEK, "order": "asc", "cursor": start_cursor},
    ):
        res = await client.get(EXECUTIONS, params=params)
        assert res.status_code == 422 and "cursor" in res.json()["detail"]
    assert (
        await client.get(EXECUTIONS, params={**WEEK, "cursor": start_cursor})
    ).status_code == 200
