from __future__ import annotations

import json
import uuid

import httpx
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.generation.models import STATUS_COMPLETED
from iclip.domains.generation.schemas import KIND_VIDEO, OPERATION_GENERATE, request_to_payload
from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.generation import video_request

URL = "/conversations"
AGENT_ID = "director"

EVERYTHING = {
    "treatment.md": "# 方案",
    "film.icml": "<film/>",
    "film.icrun": "<run/>",
    "video_shot.json": '{"shots": []}',
    "brief.md": "# 需求",
    "references/a.md": "参考",
    "frames/1.md": "帧",
}


async def open_conversation(client: httpx.AsyncClient) -> str:
    opened = await client.post(URL, json={"agentId": AGENT_ID})
    assert opened.status_code == 201, opened.text
    return str(opened.json()["conversation"]["id"])


async def plant_master(engine: AsyncEngine, owner: str, conversation_id: str | None) -> str:
    job_id = str(uuid.uuid4())
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, kind,"
                " operation, provider, request, status, shot_index, output, created_at,"
                " finished_at)"
                " VALUES (:id, :owner, :conversation_id, :kind, :operation, 'test',"
                " CAST(:request AS jsonb), :status, 1,"
                " jsonb_build_object('url', 'https://oss.example.test/v.mp4'), now(), now())"
            ),
            {
                "id": job_id,
                "owner": owner,
                "conversation_id": conversation_id,
                "kind": KIND_VIDEO,
                "operation": OPERATION_GENERATE,
                "request": json.dumps(request_to_payload(video_request())),
                "status": STATUS_COMPLETED,
            },
        )
    return job_id


async def open_source(client: httpx.AsyncClient, engine: AsyncEngine, owner: str) -> str:
    source = await open_conversation(client)
    await plant_master(engine, owner, source)
    return source


async def make_same(
    client: httpx.AsyncClient, source: str, *, conversation_id: str | None = None
) -> httpx.Response:
    body: dict[str, object] = {"agentId": AGENT_ID, "sameAs": source}
    if conversation_id is not None:
        body["id"] = conversation_id
    return await client.post(URL, json=body)


async def plant(engine: AsyncEngine, namespace: str, files: dict[str, str]) -> None:
    async with engine.begin() as conn:
        for path, content in files.items():
            await conn.execute(
                text(
                    "INSERT INTO agent_runtime.workspace_files"
                    " (namespace, path, content, version, created_at, updated_at)"
                    " VALUES (:ns, :path, :content, 4, now(), now())"
                ),
                {"ns": namespace, "path": path, "content": content},
            )


async def files_of(engine: AsyncEngine, namespace: str) -> dict[str, str]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT path, content FROM agent_runtime.workspace_files"
                " WHERE namespace = :ns ORDER BY path"
            ),
            {"ns": namespace},
        )
        return {row.path: row.content for row in rows}


async def same_as_of(engine: AsyncEngine, conversation_id: str) -> str | None:
    async with engine.connect() as conn:
        found = await conn.execute(
            text("SELECT CAST(same_as AS text) FROM iclip.conversations WHERE id = :id"),
            {"id": conversation_id},
        )
        return found.scalar_one()


async def assert_nothing_left(engine: AsyncEngine, owner: str, target: str) -> None:
    async with engine.connect() as conn:
        exists = (
            await conn.execute(
                text("SELECT 1 FROM iclip.conversations WHERE id = :id"), {"id": target}
            )
        ).first()
    assert exists is None
    assert await files_of(engine, f"{owner}/{target}") == {}


async def test_same_as_copy_renaming_partial_running_deleted_and_idempotency(
    client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    owner = await login_as_editor(client, pg_url)
    plain = await open_conversation(client)
    assert await same_as_of(engine, plain) is None

    # Full copy renames film.icml & video_shot.json, skips extra files, keeps source & empty history
    source = await open_source(client, engine, owner)
    await plant(engine, f"{owner}/{source}", EVERYTHING)
    made = await make_same(client, source)
    assert made.status_code == 201, made.text
    copy = made.json()["conversation"]
    assert (copy["forkedFrom"], copy["forkTurn"], copy["ownerUserId"]) == (None, None, owner)
    assert "sameAs" not in copy
    assert await same_as_of(engine, copy["id"]) == source
    assert await files_of(engine, f"{owner}/{copy['id']}") == {
        "treatment.md": "# 方案",
        "old_film.icml": "<film/>",
        "film.icrun": "<run/>",
        "old_video_shot.json": '{"shots": []}',
    }
    assert (await client.get(f"{URL}/{copy['id']}/transcript")).json()["items"] == []
    assert await files_of(engine, f"{owner}/{source}") == EVERYTHING

    # Partial sources skip missing files
    for present, copied in (
        ({"video_shot.json": "{}", "brief.md": "x"}, {"old_video_shot.json": "{}"}),
        (
            {"film.icml": "<film/>", "treatment.md": "t"},
            {"old_film.icml": "<film/>", "treatment.md": "t"},
        ),
    ):
        partial_src = await open_source(client, engine, owner)
        await plant(engine, f"{owner}/{partial_src}", present)
        res = await make_same(client, partial_src)
        assert res.status_code == 201, res.text
        assert await files_of(engine, f"{owner}/{res.json()['conversation']['id']}") == copied

    # Running source & deleted source are both copied anyway
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO agent_runtime.agent_jobs"
                " (prompt_id, conversation_id, agent_id, owner_user_id, user_name,"
                "  content, status, created_at)"
                " VALUES (:pid, :cid, :agent, :owner, 'logan', '[]', 'queued', now())"
            ),
            {
                "pid": f"prm_{uuid.uuid4().hex[:16]}",
                "cid": source,
                "agent": AGENT_ID,
                "owner": owner,
            },
        )
    assert (await make_same(client, source)).status_code == 201
    assert (await client.delete(f"{URL}/{source}")).status_code == 204
    deleted_copy = await make_same(client, source)
    assert deleted_copy.status_code == 201
    assert "old_film.icml" in await files_of(
        engine, f"{owner}/{deleted_copy.json()['conversation']['id']}"
    )

    # Retry with same conversation id is idempotent and does not re-copy
    target = str(uuid.uuid4())
    assert (await make_same(client, source, conversation_id=target)).status_code == 201
    edited = await client.put(
        f"{URL}/{target}/workspace/file",
        json={"path": "old_film.icml", "content": "<film edited/>", "expectedVersion": 1},
    )
    assert edited.status_code == 200
    retried = await make_same(client, source, conversation_id=target)
    assert (retried.status_code, retried.json()["conversation"]["id"]) == (200, target)
    assert (await files_of(engine, f"{owner}/{target}"))["old_film.icml"] == "<film edited/>"


async def test_same_as_colleague_access_permissions_and_failure_cleanup(
    app: FastAPI, client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    owner = await register_and_login(client, username="gov", email="gov@example.com")
    await set_roles_in_db(pg_url, "gov@example.com", ["root"])
    card_source = await open_source(client, engine, owner)
    await plant(engine, f"{owner}/{card_source}", {"film.icml": "<film/>", "treatment.md": "t"})
    non_card = await open_conversation(client)
    await plant(engine, f"{owner}/{non_card}", {"film.icml": "<film/>"})
    no_script = await open_source(client, engine, owner)
    await plant(engine, f"{owner}/{no_script}", {"treatment.md": "t", "film.icrun": "<run/>"})

    # Colleague can make same-style from library card without being able to open the source
    async with make_client(app) as colleague:
        other = await login_as_editor(colleague, pg_url, username="mallory")
        made = await make_same(colleague, card_source)
        assert made.status_code == 201, made.text
        copy = made.json()["conversation"]
        assert copy["ownerUserId"] == other
        assert await files_of(engine, f"{other}/{copy['id']}") == {
            "old_film.icml": "<film/>",
            "treatment.md": "t",
        }
        assert (await colleague.get(f"{URL}/{card_source}")).status_code == 404

        # Non-card, orphan master, missing id -> 404 leaving nothing; missing film/shot -> 422 leaving nothing
        own_non_card = await open_conversation(colleague)
        await plant(engine, f"{other}/{own_non_card}", {"film.icml": "<film/>"})
        orphan = await plant_master(engine, other, None)
        for bad_source in (own_non_card, non_card, orphan, str(uuid.uuid4())):
            target = str(uuid.uuid4())
            assert (
                await make_same(colleague, bad_source, conversation_id=target)
            ).status_code == 404
            await assert_nothing_left(engine, other, target)
        bad_script_target = str(uuid.uuid4())
        assert (
            await make_same(colleague, no_script, conversation_id=bad_script_target)
        ).status_code == 422
        await assert_nothing_left(engine, other, bad_script_target)

    # Caller without generation:read gets 404 leaving nothing; same root in browser succeeds
    issued = await client.post(
        "/api-keys", json={"name": "partner-app", "permissions": ["agent:run"]}
    )
    assert issued.status_code == 201, issued.text
    machine_target = str(uuid.uuid4())
    async with make_client(app) as machine:
        machine.headers["Authorization"] = f"Bearer {issued.json()['apiKey']['token']}"
        assert (
            await make_same(machine, card_source, conversation_id=machine_target)
        ).status_code == 404
    await assert_nothing_left(engine, owner, machine_target)
    assert (await make_same(client, card_source)).status_code == 201
