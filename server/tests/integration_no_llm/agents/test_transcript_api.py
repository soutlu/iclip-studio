from __future__ import annotations

import hashlib
import uuid
from datetime import datetime

import pytest
from fastapi import FastAPI
from sqlalchemy import text

from tests.helpers.agents import AgentSeed
from tests.helpers.app import make_client, new_conversation, settled
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.pg import connected

AGENT_ID = "storyboard"


@pytest.fixture
def agent_seeds() -> tuple[AgentSeed, ...]:
    return (AgentSeed(AGENT_ID),)


async def _run_of(pg_url: str, prompt_id: str) -> str:
    async with connected(pg_url) as conn:
        return str(
            (
                await conn.execute(
                    text("SELECT run_id FROM agent_runtime.agent_job_runs WHERE prompt_id = :p"),
                    {"p": prompt_id},
                )
            ).scalar_one()
        )


PNG = b"\x89PNG\r\n\x1a\n tool picture"


async def _stored_image(pg_url: str) -> str:
    media_id = hashlib.sha256(PNG).hexdigest()
    async with connected(pg_url) as conn:
        await conn.execute(
            text(
                "INSERT INTO agent_runtime.media (sha256, media_type, bytes, size_bytes)"
                " VALUES (:sha256, 'image/png', :data, :size)"
            ),
            {"sha256": media_id, "data": PNG, "size": len(PNG)},
        )
    return media_id


async def test_a_reader_gets_a_tool_image_with_its_headers_and_a_missing_one_is_404(
    app: FastAPI, pg_url: str
) -> None:
    media_id = await _stored_image(pg_url)

    async with make_client(app) as reader:
        await register_and_login(reader)
        await set_roles_in_db(pg_url, "logan@example.com", ["viewer"])
        found = await reader.get(f"/media/{media_id}")
        missing = await reader.get(f"/media/{hashlib.sha256(b'never stored').hexdigest()}")

    assert found.status_code == 200
    assert found.content == PNG
    assert found.headers["content-type"] == "image/png"
    assert found.headers["cache-control"] == "private, max-age=31536000, immutable"
    assert found.headers["x-content-type-options"] == "nosniff"
    assert found.headers["content-security-policy"] == "sandbox"
    assert missing.status_code == 404


async def test_a_tool_image_is_refused_without_agent_read(app: FastAPI, pg_url: str) -> None:
    media_id = await _stored_image(pg_url)

    async with make_client(app) as anonymous:
        unsigned = await anonymous.get(f"/media/{media_id}")
    async with make_client(app) as outsider:
        await register_and_login(outsider)
        await set_roles_in_db(pg_url, "logan@example.com", [])
        refused = await outsider.get(f"/media/{media_id}")

    assert unsigned.status_code == 401
    assert refused.status_code == 403


async def test_prompt_auth_id_validation_and_attachment_guards(app: FastAPI, pg_url: str) -> None:
    async with make_client(app) as anon:
        assert (
            await anon.post(
                "/conversations/00000000-0000-0000-0000-000000000000/prompts",
                json={"prompt_id": "prm_anon", "content": [{"type": "text", "text": "走"}]},
            )
        ).status_code == 401

    async with make_client(app) as client:
        await login_as_editor(client, pg_url)
        assert (
            await client.post(
                "/conversations/00000000-0000-0000-0000-000000000000/prompts",
                json={"prompt_id": "prm_other", "content": [{"type": "text", "text": "走"}]},
            )
        ).status_code == 404
        assert (await client.get("/conversations/not-a-uuid/status")).status_code == 422

        conversation_id = await new_conversation(client, AGENT_ID)
        for bad_url in ("file:///etc/passwd", "https:///a.png"):
            sent = await client.post(
                f"/conversations/{conversation_id}/prompts",
                json={
                    "prompt_id": "prm_bad",
                    "content": [{"type": "image", "source": {"kind": "url", "url": bad_url}}],
                },
            )
            assert sent.status_code == 422


async def test_dashless_send_catchup_run_recording_and_regenerate(
    app: FastAPI, pg_url: str
) -> None:
    dashless = uuid.uuid4().hex
    async with make_client(app) as client:
        await login_as_editor(client, pg_url)
        created = await client.post("/conversations", json={"id": dashless, "agentId": AGENT_ID})
        assert created.status_code == 201, created.text
        opened = created.json()["conversation"]
        assert opened["id"] == str(uuid.UUID(dashless))

        sent = await client.post(
            f"/conversations/{dashless}/prompts",
            json={"prompt_id": "prm_dashless", "content": [{"type": "text", "text": "第一问"}]},
        )
        assert sent.status_code == 200, sent.text
        await settled(client, dashless)

        page = (await client.get(f"/conversations/{dashless}/transcript")).json()
        assert [turn["turnId"] for turn in page["items"]] == ["t1"]
        assert page["items"][0]["content"] == [{"type": "text", "text": "第一问"}]

        # Run recorded on conversation
        (after,) = (await client.get("/conversations/search")).json()["items"]
        assert after["lastRunId"] == await _run_of(pg_url, "prm_dashless")
        assert datetime.fromisoformat(after["updatedAt"]) > datetime.fromisoformat(
            opened["updatedAt"]
        )

        # Catchup complete vs stale
        caught = (
            await client.get(f"/conversations/{dashless}/transcript/ops", params={"since_seq": 0})
        ).json()
        stale = (
            await client.get(
                f"/conversations/{dashless}/transcript/ops", params={"since_seq": 99999}
            )
        ).json()
        assert caught["complete"] is True and stale["complete"] is False
        assert [b["seq"] for b in caught["batches"]] == list(range(1, len(caught["batches"]) + 1))

        # Regenerate replays & blocks other users
        edited = await client.post(
            f"/conversations/{dashless}/turns/t1:regenerate",
            json={"content": [{"type": "text", "text": "改口再问"}]},
        )
        assert edited.status_code == 200 and edited.json()["promptId"] != "prm_dashless"
        assert edited.json()["content"] == [{"type": "text", "text": "改口再问"}]
        await settled(client, dashless)
        after_regen = (await client.get(f"/conversations/{dashless}/transcript")).json()
        assert [t["content"] for t in after_regen["items"]] == [
            [{"type": "text", "text": "改口再问"}]
        ]

        async with make_client(app) as other:
            await register_and_login(other, username="max", email="max@example.com")
            await set_roles_in_db(pg_url, "max@example.com", ["editor"])
            assert (
                await other.post(f"/conversations/{dashless}/turns/t1:regenerate")
            ).status_code == 404


async def test_a_demoted_viewer_reads_own_transcript_but_cannot_send_or_read_others(
    app: FastAPI, pg_url: str
) -> None:
    async with make_client(app) as other:
        await login_as_editor(other, pg_url, username="max")
        others_id = await new_conversation(other, AGENT_ID)

    async with make_client(app) as client:
        await login_as_editor(client, pg_url)
        conversation_id = await new_conversation(client, AGENT_ID)
        sent = await client.post(
            f"/conversations/{conversation_id}/prompts",
            json={
                "prompt_id": "prm_before_demote",
                "content": [{"type": "text", "text": "早先一问"}],
            },
        )
        assert sent.status_code == 200, sent.text
        await settled(client, conversation_id)

        await set_roles_in_db(pg_url, "logan@example.com", ["viewer"])
        page = await client.get(f"/conversations/{conversation_id}/transcript")
        assert page.status_code == 200, page.text
        assert page.json()["items"][0]["content"] == [{"type": "text", "text": "早先一问"}]
        ops = await client.get(
            f"/conversations/{conversation_id}/transcript/ops", params={"since_seq": 0}
        )
        assert ops.status_code == 200, ops.text

        refused = await client.post(
            f"/conversations/{conversation_id}/prompts",
            json={"prompt_id": "prm_after_demote", "content": [{"type": "text", "text": "再问"}]},
        )
        assert refused.status_code == 403
        assert (await client.get(f"/conversations/{others_id}/transcript")).status_code == 404
        assert (
            await client.get(f"/conversations/{others_id}/transcript/ops", params={"since_seq": 0})
        ).status_code == 404


async def test_api_key_prompt_requires_user_name_and_status_checks_permission(
    app: FastAPI, pg_url: str
) -> None:
    async with make_client(app) as owner:
        await register_and_login(owner)
        await set_roles_in_db(pg_url, "logan@example.com", ["root"])
        conversation_id = await new_conversation(owner, AGENT_ID)
        relay = await owner.post(
            "/api-keys", json={"name": "relay", "permissions": ["agent:run", "agent:read"]}
        )
        blind = await owner.post(
            "/api-keys", json={"name": "blind", "permissions": ["collections:read"]}
        )
        assert relay.status_code == blind.status_code == 201

    relay_token = relay.json()["apiKey"]["token"]
    blind_token = blind.json()["apiKey"]["token"]
    async with make_client(app) as machine:
        machine.headers["Authorization"] = f"Bearer {relay_token}"
        nameless = await machine.post(
            f"/conversations/{conversation_id}/prompts",
            json={"prompt_id": "prm_key_nameless", "content": [{"type": "text", "text": "走"}]},
        )
        assert nameless.status_code == 422 and "user_name" in nameless.json()["detail"]

        named = await machine.post(
            f"/conversations/{conversation_id}/prompts",
            json={
                "prompt_id": "prm_key_named",
                "content": [{"type": "text", "text": "走"}],
                "user_name": "designer-zhang",
            },
        )
        assert named.status_code == 200, named.text
        await settled(machine, conversation_id)

        got = await machine.get(f"/conversations/{conversation_id}/status")
        assert got.status_code == 200 and got.json() == {"status": "completed"}

    async with make_client(app) as blind_machine:
        assert (
            await blind_machine.get(
                f"/conversations/{conversation_id}/status",
                headers={"Authorization": f"Bearer {blind_token}"},
            )
        ).status_code == 403
