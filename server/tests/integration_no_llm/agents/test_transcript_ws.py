from __future__ import annotations

import asyncio
import logging
import uuid
from typing import Any

import pytest
from agent_runtime.harness.transcript.live import LiveConversations
from fastapi import FastAPI
from sqlalchemy import text
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from tests.helpers.agents import AgentSeed
from tests.helpers.pg import connected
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


async def _seed_file(pg_url: str, namespace: str, path: str, content: str) -> None:
    async with connected(pg_url) as conn:
        await conn.execute(
            text(
                "INSERT INTO agent_runtime.workspace_files "
                "(namespace, path, content, version, created_at, updated_at) "
                "VALUES (:ns, :path, :content, 1, now(), now())"
            ),
            {"ns": namespace, "path": path, "content": content},
        )


def _put(tc: TestClient, conversation_id: str, path: str, body: str) -> None:
    written = tc.put(
        f"/conversations/{conversation_id}/workspace/file",
        json={"path": path, "content": body, "expectedVersion": 1},
    )
    assert written.status_code == 200, written.text


def _ack(ws: Any, frame_id: str) -> dict[str, Any]:
    for _ in range(200):
        frame: dict[str, Any] = ws.receive_json()
        if frame["type"] == "ack" and frame["id"] == frame_id:
            return frame
    raise AssertionError(f"没等到 {frame_id} 的回执")


@pytest.mark.parametrize("cors_allow_origins", [("https://allowed.example",)], ids=["allowlisted"])
def test_ws_upgrade_checks_auth_permission_api_key_and_origin(
    ws_agent_app: FastAPI, pg_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    with (
        caplog.at_level(logging.INFO, logger="iclip.domains.agents.transcript_api"),
        TestClient(ws_agent_app) as tc,
    ):
        with pytest.raises(WebSocketDisconnect) as anonymous, tc.websocket_connect("/ws"):
            pass
        assert anonymous.value.code == 1008

        nobody = sign_in_as(tc, pg_url, username="nora", roles=())
        with (
            pytest.raises(WebSocketDisconnect) as forbidden,
            tc.websocket_connect("/ws", headers=nobody),
        ):
            pass
        assert forbidden.value.code == 1008
        assert any(
            record.name == "iclip.domains.agents.transcript_api"
            and isinstance(record.msg, dict)
            and record.msg.get("user_id")
            for record in caplog.records
        )

        viewer = sign_in_as(tc, pg_url, username="vic", roles=("viewer",))
        with tc.websocket_connect("/ws", headers=viewer) as ws:
            assert ws.receive_json()["type"] == "server_hello"

        root = sign_in_as(tc, pg_url, username="logan", roles=("root",))
        with (
            pytest.raises(WebSocketDisconnect) as cross_origin,
            tc.websocket_connect("/ws", headers={**root, "origin": "https://evil.example"}),
        ):
            pass
        assert cross_origin.value.code == 1008
        assert any(
            record.name == "iclip.domains.agents.transcript_api"
            and isinstance(record.msg, dict)
            and record.msg.get("origin") == "https://evil.example"
            for record in caplog.records
        )

        for origin in ("http://testserver", "https://allowed.example"):
            with tc.websocket_connect("/ws", headers={**root, "origin": origin}) as ws:
                assert ws.receive_json()["type"] == "server_hello"

        issued = tc.post(
            "/api-keys", json={"name": "ws", "permissions": ["agent:run"]}, headers=root
        )
        assert issued.status_code == 201, issued.text
        token = issued.json()["apiKey"]["token"]
        with tc.websocket_connect("/ws", headers={"Authorization": f"Bearer {token}"}) as ws:
            assert ws.receive_json()["type"] == "server_hello"


def test_subscription_pins_dashless_ids_file_changes_and_unsubscribed_activity(
    ws_agent_app: FastAPI, pg_url: str
) -> None:
    live: LiveConversations = ws_agent_app.state.live_conversations
    with TestClient(ws_agent_app) as tc:
        sign_in(tc, pg_url)
        first = open_conversation(tc)
        second = open_conversation(tc)
        dashless = uuid.UUID(first).hex
        owner = tc.get("/users/me").json()["user"]["id"]
        asyncio.run(_seed_file(pg_url, f"{owner}/{second}", "storyboard.md", "初稿"))
        asyncio.run(_seed_file(pg_url, f"{owner}/{second}", "frames/grids/a.json", "{}"))
        assert not live.pinned(first)
        assert not live.pinned(second)

        with tc.websocket_connect("/ws") as ws:
            assert ws.receive_json()["type"] == "server_hello"
            sent = tc.post(
                f"/conversations/{first}/prompts",
                json={"prompt_id": "prm_act", "content": [{"type": "text", "text": "走"}]},
            )
            assert sent.status_code == 200, sent.text
            busy = until(ws, "event.session.work_changed")
            assert busy["session_id"] == first
            assert busy["payload"] == {"busy": True, "pending_interaction": "none"}
            idle = until(ws, "event.session.work_changed")
            assert idle["session_id"] == first
            assert idle["payload"] == {
                "busy": False,
                "pending_interaction": "none",
                "last_turn_reason": "completed",
            }
            listed = tc.get("/conversations").json()
            row = next(item for item in listed["ungrouped"]["items"] if item["id"] == first)
            assert row["activity"] == {
                "busy": False,
                "pendingInteraction": "none",
                "lastTurnReason": "completed",
            }

            subscribe(ws, dashless, frame_id="s1")
            assert until(ws, "transcript.reset")["session_id"] == first
            assert _ack(ws, "s1")["payload"]["accepted"] == [first]

            sent_dashless = tc.post(
                f"/conversations/{dashless}/prompts",
                json={"prompt_id": "prm_dashless", "content": [{"type": "text", "text": "走"}]},
            )
            assert sent_dashless.status_code == 200, sent_dashless.text
            assert until(ws, "transcript.ops")["session_id"] == first
            settled(tc, first)

            subscribe(ws, second, frame_id="s2", grade="turn")
            assert until(ws, "transcript.reset")["session_id"] == second
            assert _ack(ws, "s2")["payload"]["accepted"] == [second]
            assert live.pinned(first)
            assert live.pinned(second)

            _put(tc, second, "frames/grids/a.json", '{"v": 2}')
            _put(tc, second, "storyboard.md", "二稿")
            first_fs = until(ws, "event.fs.changed")
            second_fs = until(ws, "event.fs.changed")

        assert not live.pinned(first)
        assert not live.pinned(second)

    assert set(first_fs) == {"type", "session_id", "timestamp", "payload"}
    assert first_fs["session_id"] == second
    assert first_fs["payload"] == {
        "changes": [{"path": "frames/grids/a.json", "change": "modified"}]
    }
    assert second_fs["payload"] == {"changes": [{"path": "storyboard.md", "change": "modified"}]}


def test_governor_and_stranger_visibility_for_live_and_deleted_conversations(
    ws_agent_app: FastAPI, pg_url: str
) -> None:
    with TestClient(ws_agent_app) as tc:
        owner = sign_in_as(tc, pg_url, username="logan", roles=("editor",))
        stranger = sign_in_as(tc, pg_url, username="maya", roles=("editor",))
        governor = sign_in_as(tc, pg_url, username="gov", roles=("root",))
        conversation_id = open_conversation(tc, headers=owner)
        mine = open_conversation(tc, headers=stranger)
        owner_id = tc.get("/users/me", headers=owner).json()["user"]["id"]
        asyncio.run(_seed_file(pg_url, f"{owner_id}/{conversation_id}", "提纲.md", "三幕"))

        with (
            tc.websocket_connect("/ws", headers=governor) as gov_ws,
            tc.websocket_connect("/ws", headers=stranger) as other_ws,
        ):
            assert gov_ws.receive_json()["type"] == "server_hello"
            assert other_ws.receive_json()["type"] == "server_hello"
            subscribe(gov_ws, conversation_id, grade="turn")
            assert until(gov_ws, "transcript.reset")["session_id"] == conversation_id
            subscribe(other_ws, conversation_id, grade="off", frame_id="theirs")
            assert until(other_ws, "ack")["payload"]["not_found"] == [conversation_id]

            sent = tc.post(
                f"/conversations/{conversation_id}/prompts",
                json={"prompt_id": "prm_gov_watch", "content": [{"type": "text", "text": "走"}]},
                headers=owner,
            )
            assert sent.status_code == 200, sent.text
            busy = until(gov_ws, "event.session.work_changed")
            assert (busy["session_id"], busy["payload"]["busy"]) == (conversation_id, True)
            idle = until(gov_ws, "event.session.work_changed")
            assert idle["payload"]["busy"] is False

            renamed = tc.patch(
                f"/conversations/{conversation_id}", json={"title": "改了名"}, headers=owner
            )
            assert renamed.status_code == 200, renamed.text
            title = until(gov_ws, "session.meta.updated")
            assert (title["session_id"], title["payload"]) == (conversation_id, {"title": "改了名"})
            assert title["timestamp"].endswith("Z")

            written = tc.put(
                f"/conversations/{conversation_id}/workspace/file",
                json={"path": "提纲.md", "content": "四幕", "expectedVersion": 1},
                headers=owner,
            )
            assert written.status_code == 200, written.text
            changed = until(gov_ws, "event.fs.changed")
            assert changed["session_id"] == conversation_id

            subscribe(other_ws, mine, grade="off", frame_id="w-mine")
            frame = other_ws.receive_json()
            while frame["type"] == "ping":
                frame = other_ws.receive_json()
            assert (frame["type"], frame["id"]) == ("ack", "w-mine")

        assert tc.delete(f"/conversations/{conversation_id}", headers=owner).status_code == 204
        page = tc.get(f"/conversations/{conversation_id}/transcript", headers=governor)
        assert page.status_code == 200 and page.json()["deleted_at"].endswith("Z")
        with (
            tc.websocket_connect("/ws", headers=governor) as gov_ws,
            tc.websocket_connect("/ws", headers=owner) as owner_ws,
        ):
            assert gov_ws.receive_json()["type"] == "server_hello"
            assert owner_ws.receive_json()["type"] == "server_hello"
            subscribe(gov_ws, conversation_id, grade="turn")
            assert until(gov_ws, "transcript.reset")["session_id"] == conversation_id
            subscribe(owner_ws, conversation_id)
            assert until(owner_ws, "ack")["payload"]["not_found"] == [conversation_id]
