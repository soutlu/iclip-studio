from __future__ import annotations

import json
import uuid

import httpx
from iclip_video.shot_prompt import format_shot_prompt
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.generation.models import STATUS_COMPLETED
from iclip.domains.generation.render import PROVIDER_NAME as RENDER_PROVIDER
from iclip.domains.generation.schemas import (
    KIND_VIDEO,
    KIND_WHOLE_FILM,
    OPERATION_GENERATE,
    OPERATION_RENDER,
    VideoGenerationIn,
    VideoShotIn,
    request_to_payload,
)
from tests.helpers.auth import register_and_login, set_roles_in_db
from tests.helpers.generation import whole_film_request

VIDEOS = "/library/videos"
AUTHORS = "/library/authors"
WHOLE_FILMS = "/library/whole-films"
WHOLE_FILM_AUTHORS = "/library/whole-films/authors"
PASSWORD = "password-123"

SHOT = VideoShotIn.model_validate(
    {
        "global_settings": "海边木栈道，午后逆光。",
        "timeline": [{"timestamps": [0, 3], "prompt": "模特走向镜头。", "image_indexes": []}],
    }
)


async def login_as(client: httpx.AsyncClient, pg_url: str, username: str, role: str) -> uuid.UUID:
    email = f"{username}@example.com"
    user_id = await register_and_login(client, username=username, email=email, password=PASSWORD)
    await set_roles_in_db(pg_url, email, [role])
    return uuid.UUID(user_id)


async def login_again(client: httpx.AsyncClient, username: str) -> None:
    logged_in = await client.post("/auth/login", data={"username": username, "password": PASSWORD})
    assert logged_in.status_code == 204, logged_in.text


async def plant_video(
    engine: AsyncEngine, *, owner: uuid.UUID, user_name: str
) -> tuple[uuid.UUID, uuid.UUID]:
    conversation_id, video_id = uuid.uuid4(), uuid.uuid4()
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO iclip.conversations (id, owner_user_id, agent_id, title, created_at,"
                " updated_at) VALUES (:id, :owner, 'storyboard', '凉鞋合集', now(), now())"
            ),
            {"id": conversation_id, "owner": owner},
        )
        await conn.execute(
            text("INSERT INTO agent_runtime.sessions (id, app_id) VALUES (:id, 'video')"),
            {"id": conversation_id},
        )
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
                "id": video_id,
                "owner": owner,
                "conversation_id": conversation_id,
                "kind": KIND_VIDEO,
                "operation": OPERATION_GENERATE,
                "request": json.dumps(
                    request_to_payload(VideoGenerationIn(model="m", shot=SHOT, user_name=user_name))
                ),
                "status": STATUS_COMPLETED,
            },
        )
    return conversation_id, video_id


async def mark_deleted(engine: AsyncEngine, conversation_id: uuid.UUID) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE iclip.conversations SET deleted_at = now() WHERE id = :id"),
            {"id": conversation_id},
        )


async def detach(engine: AsyncEngine, video_id: uuid.UUID) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE iclip.generation_jobs SET conversation_id = NULL WHERE id = :id"),
            {"id": video_id},
        )


async def plant_file(
    engine: AsyncEngine, owner: uuid.UUID, conversation_id: uuid.UUID, path: str
) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO agent_runtime.workspace_files"
                " (namespace, path, content, version, created_at, updated_at)"
                " VALUES (:ns, :path, 'x', 1, now(), now())"
            ),
            {"ns": f"{owner}/{conversation_id}", "path": path},
        )


async def plant_whole_film(
    engine: AsyncEngine, *, owner: uuid.UUID, conversation_id: uuid.UUID, sources: list[uuid.UUID]
) -> uuid.UUID:
    film = uuid.uuid4()
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, kind,"
                " operation, provider, request, status, output, created_at, finished_at)"
                " VALUES (:id, :owner, :conversation_id, :kind, :operation, :provider,"
                " CAST(:request AS jsonb), :status,"
                " jsonb_build_object('url', CAST(:output_url AS text)), now(), now())"
            ),
            {
                "id": film,
                "owner": owner,
                "conversation_id": conversation_id,
                "kind": KIND_WHOLE_FILM,
                "operation": OPERATION_RENDER,
                "provider": RENDER_PROVIDER,
                "request": json.dumps(request_to_payload(whole_film_request(*sources))),
                "status": STATUS_COMPLETED,
                "output_url": f"https://oss.example.test/{film}.mp4",
            },
        )
    return film


async def test_library_auth_permissions_empty_state_and_bad_parameters(
    client: httpx.AsyncClient, pg_url: str
) -> None:
    for path in (VIDEOS, f"{VIDEOS}/{uuid.uuid4()}", AUTHORS, WHOLE_FILMS, WHOLE_FILM_AUTHORS):
        assert (await client.get(path)).status_code == 401

    await login_as(client, pg_url, "nobody", "viewer")
    await set_roles_in_db(pg_url, "nobody@example.com", [])
    assert (await client.get(WHOLE_FILMS)).status_code == 403
    assert (await client.get(WHOLE_FILM_AUTHORS)).status_code == 403

    await login_as(client, pg_url, "viewer", "viewer")
    assert (await client.get(VIDEOS)).json() == {"items": [], "nextCursor": None, "total": 0}
    assert (await client.get(AUTHORS)).json() == {"items": []}
    assert (await client.get(WHOLE_FILMS)).json() == {"items": [], "nextCursor": None, "total": 0}
    assert (await client.get(WHOLE_FILM_AUTHORS)).json() == {"items": []}
    assert (await client.get(f"{VIDEOS}/{uuid.uuid4()}")).status_code == 404

    inverted = await client.get(
        VIDEOS, params={"since": "2026-09-02T00:00:00Z", "until": "2026-09-01T00:00:00Z"}
    )
    bad_cursor = await client.get(VIDEOS, params={"cursor": "not-a-cursor"})
    bad_orientation = await client.get(VIDEOS, params={"orientation": "square"})
    assert inverted.status_code == 422 and "since" in inverted.json()["detail"]
    assert bad_cursor.status_code == 422 and "cursor" in bad_cursor.json()["detail"]
    assert bad_orientation.status_code == 422

    film_inverted = await client.get(
        WHOLE_FILMS, params={"since": "2026-09-02T00:00:00Z", "until": "2026-09-01T00:00:00Z"}
    )
    film_bad_cursor = await client.get(WHOLE_FILMS, params={"cursor": "not-a-cursor"})
    assert film_inverted.status_code == 422 and "since" in film_inverted.json()["detail"]
    assert film_bad_cursor.status_code == 422 and "cursor" in film_bad_cursor.json()["detail"]


async def test_video_cards_access_rules_and_can_make_same(
    client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    owner = await login_as(client, pg_url, "nora", "editor")
    with_film, video_id = await plant_video(engine, owner=owner, user_name="someone-else")
    with_shots, _ = await plant_video(engine, owner=owner, user_name="nora")
    without, _ = await plant_video(engine, owner=owner, user_name="nora")
    was_in, orphan = await plant_video(engine, owner=owner, user_name="nora")
    await plant_file(engine, owner, with_film, "film.icml")
    await plant_file(engine, owner, with_shots, "video_shot.json")
    for path in ("brief.md", "treatment.md", "film.icrun", "old_film.icml"):
        await plant_file(engine, owner, without, path)
    await plant_file(engine, owner, was_in, "film.icml")
    await detach(engine, orphan)

    card = f"{VIDEOS}/{with_film}"
    as_owner = await client.get(card)
    assert as_owner.status_code == 200, as_owner.text
    detail = as_owner.json()
    video = detail["video"]
    assert video["id"] == video["conversationId"] == str(with_film)
    assert (video["canOpenConversation"], video["userName"], detail["canMakeSame"]) == (
        True,
        "nora",
        True,
    )
    assert [
        (group["shotIndex"], [(v["kind"], v["jobId"], v["userName"]) for v in group["versions"]])
        for group in detail["groups"]
    ] == [(1, [("take", str(video_id), "nora")])]
    assert video["take"]["script"] == {
        "globalSettings": "海边木栈道，午后逆光。",
        "timeline": [{"start": 0, "end": 3, "prompt": "模特走向镜头。", "imageIndexes": []}],
    }
    assert (await client.get(f"{VIDEOS}/{with_shots}")).json()["canMakeSame"] is True
    assert (await client.get(f"{VIDEOS}/{without}")).json()["canMakeSame"] is False
    assert (await client.get(f"{VIDEOS}/{orphan}")).json()["canMakeSame"] is False
    assert (await client.get(f"{VIDEOS}/{video_id}")).status_code == 404

    await login_as(client, pg_url, "lena", "editor")
    colleague_detail = (await client.get(card)).json()
    colleague = colleague_detail["video"]
    assert (colleague["canOpenConversation"], colleague_detail["canMakeSame"]) == (False, True)
    assert colleague["take"]["prompt"] == format_shot_prompt(SHOT)
    assert colleague["take"] == video["take"]
    listed = (await client.get(VIDEOS)).json()
    assert listed["total"] == 4
    assert all(item["canOpenConversation"] is False for item in listed["items"])

    await login_as(client, pg_url, "boss", "root")
    assert (await client.get(card)).json()["video"]["canOpenConversation"] is True
    await mark_deleted(engine, with_film)
    assert (await client.get(card)).json()["video"]["canOpenConversation"] is True
    await login_again(client, "nora")
    after_delete = (await client.get(card)).json()
    assert (after_delete["video"]["canOpenConversation"], after_delete["canMakeSame"]) == (
        False,
        True,
    )


async def test_whole_film_cards_versions_visibility_and_authors(
    client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    nora = await login_as(client, pg_url, "nora", "editor")
    nora_conv, nora_video = await plant_video(engine, owner=nora, user_name="nora")
    await plant_video(engine, owner=nora, user_name="nora")
    first = await plant_whole_film(
        engine, owner=nora, conversation_id=nora_conv, sources=[nora_video]
    )
    second = await plant_whole_film(engine, owner=nora, conversation_id=nora_conv, sources=[])

    as_owner = (await client.get(WHOLE_FILMS)).json()
    assert (as_owner["total"], as_owner["nextCursor"]) == (1, None)
    card = as_owner["items"][0]
    assert set(card) == {
        "source",
        "id",
        "conversationId",
        "canOpenConversation",
        "title",
        "userName",
        "face",
        "versions",
    }
    assert (card["source"], card["id"]) == ("export", str(nora_conv))
    assert (
        card["conversationId"],
        card["title"],
        card["userName"],
        card["canOpenConversation"],
    ) == (
        str(nora_conv),
        "凉鞋合集",
        "nora",
        True,
    )
    assert [v["jobId"] for v in card["versions"]] == [str(first), str(second)]
    assert (
        card["face"]
        == card["versions"][-1]
        == {
            "jobId": str(second),
            "outputUrl": f"https://oss.example.test/{second}.mp4",
            "finishedAt": card["face"]["finishedAt"],
            "userName": "nora",
        }
    )

    lena = await login_as(client, pg_url, "lena", "editor")
    colleague = (await client.get(WHOLE_FILMS)).json()["items"][0]
    assert colleague["canOpenConversation"] is False
    assert {**colleague, "canOpenConversation": True} == card

    for _ in range(2):
        conv, vid = await plant_video(engine, owner=lena, user_name="lena")
        await plant_whole_film(engine, owner=lena, conversation_id=conv, sources=[vid])
    assert (await client.get(WHOLE_FILM_AUTHORS)).json() == {
        "items": [{"userName": "lena", "count": 2}, {"userName": "nora", "count": 1}]
    }
    assert (await client.get(AUTHORS)).json() == {
        "items": [{"userName": "lena", "count": 2}, {"userName": "nora", "count": 2}]
    }
