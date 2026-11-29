from __future__ import annotations

from typing import Any

import pytest
from fastapi import FastAPI
from starlette.testclient import TestClient

from tests.helpers.agents import AgentSeed
from tests.helpers.ws import (
    AGENT_ID,
    open_conversation,
    settled,
    sign_in,
    sign_in_as,
    subscribe,
    until,
)


@pytest.fixture
def agent_seeds() -> tuple[AgentSeed, ...]:
    return (AgentSeed(AGENT_ID),)


def _send(tc: TestClient, conversation_id: str, prompt_id: str, **kwargs: Any) -> None:
    sent = tc.post(
        f"/conversations/{conversation_id}/prompts",
        json={"prompt_id": prompt_id, "content": [{"type": "text", "text": "走"}]},
        **kwargs,
    )
    assert sent.status_code == 200, sent.text


def _next_transcript_frame(ws: Any, *, tries: int = 40) -> dict[str, Any]:
    for _ in range(tries):
        frame: dict[str, Any] = ws.receive_json()
        if frame.get("type", "").startswith("transcript."):
            return frame
    raise AssertionError("没收到 transcript 帧")


def test_watermark_resume_and_epoch_mismatch_reset(ws_agent_app: FastAPI, pg_url: str) -> None:
    with TestClient(ws_agent_app) as tc:
        sign_in(tc, pg_url)
        conversation_id = open_conversation(tc)
        _send(tc, conversation_id, "prm_base_1")
        settled(tc, conversation_id)

        page = tc.get(f"/conversations/{conversation_id}/transcript").json()
        seq, stream_epoch = page["seq"], page["stream_epoch"]
        assert seq > 0

        with tc.websocket_connect("/ws") as ws:
            assert ws.receive_json()["type"] == "server_hello"
            subscribe(ws, conversation_id, since=seq, frame_id="s1")
            bare = _next_transcript_frame(ws)
            assert bare["type"] == "transcript.reset"
            assert bare["stream_epoch"] == stream_epoch
            assert bare["payload"]["seq"] == seq

            subscribe(ws, conversation_id, since=seq, epoch="另一条流", frame_id="s2")
            foreign = _next_transcript_frame(ws)
            assert foreign["type"] == "transcript.reset"
            assert foreign["stream_epoch"] == stream_epoch

        with tc.websocket_connect("/ws") as ws:
            assert ws.receive_json()["type"] == "server_hello"
            subscribe(ws, conversation_id, since=seq, epoch=stream_epoch)
            _send(tc, conversation_id, "prm_base_2")

            first = _next_transcript_frame(ws)
            assert first["type"] == "transcript.ops"
            assert first["payload"]["seq"] == seq + 1
            assert first["stream_epoch"] == stream_epoch
            settled(tc, conversation_id)


def test_session_lifecycle_events_for_owner_idempotent_create_fork_and_governor(
    ws_agent_app: FastAPI, pg_url: str
) -> None:
    with TestClient(ws_agent_app) as tc:
        owner = sign_in_as(tc, pg_url, username="logan", roles=("editor",))
        governor = sign_in_as(tc, pg_url, username="gov", roles=("root",))
        owner_id = tc.get("/users/me", headers=owner).json()["user"]["id"]

        with (
            tc.websocket_connect("/ws", headers=owner) as ws,
            tc.websocket_connect("/ws", headers=governor) as gov_ws,
        ):
            assert ws.receive_json()["type"] == "server_hello"
            assert gov_ws.receive_json()["type"] == "server_hello"

            conversation_id = open_conversation(tc, headers=owner)
            created = until(ws, "event.session.created")
            assert (created["session_id"], created["owner_user_id"]) == (conversation_id, owner_id)
            assert created["payload"]["id"] == conversation_id
            assert created["payload"]["ownerUserId"] == owner_id
            assert set(created) == {"type", "session_id", "owner_user_id", "timestamp", "payload"}

            gov_created = until(gov_ws, "event.session.created")
            assert (gov_created["session_id"], gov_created["owner_user_id"]) == (
                conversation_id,
                owner_id,
            )

            replay = tc.post(
                "/conversations", json={"agentId": AGENT_ID, "id": conversation_id}, headers=owner
            )
            assert replay.status_code == 200, replay.text
            other = open_conversation(tc, headers=owner)
            assert until(ws, "event.session.created")["session_id"] == other

            _send(tc, conversation_id, "prm_life", headers=owner)
            busy = until(ws, "event.session.work_changed")
            began = until(ws, "event.session.updated")
            until(ws, "event.session.work_changed")
            assert busy["owner_user_id"] == owner_id
            assert began["payload"]["lastRunId"] is not None
            assert began["payload"]["completedAt"] is None
            settled(tc, conversation_id, headers=owner)

            forked = tc.post(
                f"/conversations/{conversation_id}:fork", json={"turn": 1}, headers=owner
            )
            assert forked.status_code == 201, forked.text
            fork_created = until(ws, "event.session.created")
            assert fork_created["session_id"] == forked.json()["conversation"]["id"]
            assert fork_created["payload"]["forkedFrom"] == conversation_id

            renamed = tc.patch(
                f"/conversations/{conversation_id}", json={"title": "改过的"}, headers=owner
            )
            assert renamed.status_code == 200, renamed.text
            title = until(ws, "session.meta.updated")
            updated = until(ws, "event.session.updated")
            assert title["owner_user_id"] == owner_id
            assert (title["session_id"], title["payload"]) == (conversation_id, {"title": "改过的"})
            assert updated["payload"]["title"] == "改过的"

            unlinked = tc.put(
                f"/conversations/{conversation_id}/task", json={"taskId": None}, headers=owner
            )
            assert unlinked.status_code == 200, unlinked.text
            assert until(ws, "event.session.updated")["payload"]["taskId"] is None

            moved = tc.put(
                f"/conversations/{conversation_id}/collection",
                json={"collectionId": None},
                headers=owner,
            )
            assert moved.status_code == 200, moved.text
            assert until(ws, "event.session.updated")["payload"]["collectionId"] is None

            assert tc.delete(f"/conversations/{conversation_id}", headers=owner).status_code == 204
            deleted = until(ws, "event.session.deleted")
            assert set(deleted) == {"type", "session_id", "owner_user_id", "timestamp"}
            assert deleted["session_id"] == conversation_id
            assert deleted["owner_user_id"] == owner_id
            assert until(gov_ws, "event.session.deleted")["owner_user_id"] == owner_id
