from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import NoReturn

import httpx
import pytest
from agent_runtime.harness.step_store_pg import PgStepStore
from fastapi import FastAPI
from procrastinate.testing import InMemoryConnector
from pydantic_ai.messages import ModelRequest, ModelResponse, TextPart, UserPromptPart
from pydantic_ai_harness.step_persistence import RunRecord, StepEvent
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.app.conversation_same_style import SAME_STYLE
from iclip.common.errors import Conflict, NotFound
from iclip.domains.conversations.infra_sql import (
    SqlAgentPreviewStore,
    SqlConversationRepository,
)
from iclip.domains.conversations.repository import MISSING_COLLECTION
from iclip.domains.conversations.service import ConversationService
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import GenerationJob, GenerationOutput
from iclip.domains.identity.public import Principal
from iclip.platform.media.codec import SOFTWARE
from tests.helpers.agents import AgentSeed, seed_agents
from tests.helpers.app import make_client, settled
from tests.helpers.auth import register_and_login, set_roles_in_db
from tests.helpers.film import UnusedFilmPage
from tests.helpers.generation import (
    MEDIA_ENVS,
    MemoryObjectStore,
    config_with_media,
    make_job,
    video_request,
)
from tests.helpers.model_groups import assign_video_models
from tests.helpers.model_providers import GOOD_KEY, KeyCheckingProbe
from tests.helpers.runtime_backed import build_backed_app, config_services_of

URL = "/conversations"
AGENT_ID = "storyboard"
BASE = datetime(2026, 9, 1, tzinfo=UTC)


@pytest.fixture
def agent_seeds() -> tuple[AgentSeed, ...]:
    return (AgentSeed(AGENT_ID), AgentSeed("assistant"))


async def login_as(
    client: httpx.AsyncClient, pg_url: str, *, username: str, role: str = "editor"
) -> str:
    email = f"{username}@example.com"
    user_id = await register_and_login(client, username=username, email=email)
    await set_roles_in_db(pg_url, email, [role])
    return user_id


async def open_conversation(client: httpx.AsyncClient, **body: object) -> str:
    opened = await client.post(URL, json={"agentId": AGENT_ID, **body})
    assert opened.status_code == 201, opened.text
    return str(opened.json()["conversation"]["id"])


async def seed_turns(engine: AsyncEngine, conversation_id: str, prompts: list[str]) -> list[str]:
    store = PgStepStore(engine)
    run_ids: list[str] = []
    messages: list[ModelRequest | ModelResponse] = []
    for index, prompt in enumerate(prompts):
        run_id = f"{AGENT_ID}-{uuid.uuid4().hex[:8]}"
        run_ids.append(run_id)
        at = BASE + timedelta(minutes=index)
        await store.register_run(RunRecord(run_id=run_id, conversation_id=conversation_id))
        await store.append_event(
            StepEvent(
                run_id=run_id,
                conversation_id=conversation_id,
                kind="run_completed",
                step_index=1,
            )
        )
        messages.append(ModelRequest(parts=[UserPromptPart(prompt, timestamp=at)], run_id=run_id))
        messages.append(
            ModelResponse(parts=[TextPart(f"收到：{prompt}")], timestamp=at, run_id=run_id)
        )
    assert await store.save_conversation_head(conversation_id, messages, revision=0)
    return run_ids


async def seed_side_data(engine: AsyncEngine, namespace: str) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO agent_runtime.workspace_files"
                " (namespace, path, content, version, created_at, updated_at)"
                " VALUES (:ns, 'video_shot.json', :content, 3, now(), now())"
            ),
            {"ns": namespace, "content": '{"shots": []}'},
        )


async def side_data(engine: AsyncEngine, namespace: str) -> list[str]:
    async with engine.connect() as conn:
        return list(
            (
                await conn.execute(
                    text(
                        "SELECT path FROM agent_runtime.workspace_files"
                        " WHERE namespace = :ns ORDER BY path"
                    ),
                    {"ns": namespace},
                )
            ).scalars()
        )


async def fork(client: httpx.AsyncClient, conversation_id: str, **body: object) -> httpx.Response:
    return await client.post(f"{URL}/{conversation_id}:fork", json={"turn": 1, **body})


async def say(client: httpx.AsyncClient, conversation_id: str, said: str) -> None:
    sent = await client.post(
        f"{URL}/{conversation_id}/prompts",
        json={
            "prompt_id": f"prm_{uuid.uuid4().hex[:16]}",
            "content": [{"type": "text", "text": said}],
        },
    )
    assert sent.status_code == 200, sent.text
    await settled(client, conversation_id)


async def prompt_rows(engine: AsyncEngine, conversation_id: str) -> int:
    async with engine.connect() as conn:
        return int(
            (
                await conn.execute(
                    text(
                        "SELECT count(*) FROM agent_runtime.agent_jobs WHERE conversation_id = :cid"
                    ),
                    {"cid": conversation_id},
                )
            ).scalar_one()
        )


def _untouched(*_: object, **__: object) -> NoReturn:
    raise AssertionError("分叉用不到这个端口")


class StartMovedUnderUs:
    def __init__(self) -> None:
        self.targets: list[uuid.UUID] = []

    async def abort(self, session_id: uuid.UUID) -> None:
        _untouched()

    async def open(self, session_id: uuid.UUID, *, agent_id: str) -> None:
        _untouched()

    async def open_preview(
        self, session_id: uuid.UUID, *, agent_id: str, version_id: uuid.UUID | None
    ) -> None:
        _untouched()

    async def fork(
        self,
        *,
        source_id: uuid.UUID,
        source_user: uuid.UUID,
        target_id: uuid.UUID,
        target_user: uuid.UUID,
        turn: int,
        agent_id: str | None,
    ) -> None:
        self.targets.append(target_id)
        raise Conflict("这段对话刚刚又跑了一轮，重新挑一个分叉点")

    async def copy_files(
        self,
        *,
        source_id: uuid.UUID,
        source_user: uuid.UUID,
        target_id: uuid.UUID,
        target_user: uuid.UUID,
        files: Sequence[tuple[str, str]],
        require_any: frozenset[str],
    ) -> bool:
        _untouched()


async def test_fork_history_workspace_agent_swap_chaining_and_permissions(
    app: FastAPI, client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    owner = await login_as(client, pg_url, username="logan")
    source = await open_conversation(client, title="开场那段")
    await seed_turns(engine, source, ["第一句", "第二句", "第三句"])
    await seed_side_data(engine, f"{owner}/{source}")

    # Fork carries truncated history & version-1 workspace copy without touching source
    forked = await fork(client, source, turn=2)
    assert forked.status_code == 201, forked.text
    copy = forked.json()["conversation"]
    assert (
        copy["forkedFrom"],
        copy["forkTurn"],
        copy["ownerUserId"],
        copy["agentId"],
        copy["title"],
        copy["taskId"],
    ) == (source, 2, owner, AGENT_ID, "开场那段（分叉 · 第 2 轮）", None)

    history = await client.get(f"{URL}/{copy['id']}/transcript")
    assert history.status_code == 200
    assert (history.json()["forked_from"], history.json()["fork_turn"]) == (source, 2)
    turns = history.json()["items"]
    assert [turn["content"] for turn in turns] == [
        [{"type": "text", "text": "第一句"}],
        [{"type": "text", "text": "第二句"}],
    ]
    assert [turn["state"] for turn in turns] == ["completed", "completed"]
    assert await side_data(engine, f"{owner}/{copy['id']}") == ["video_shot.json"]
    copied_file = await client.get(
        f"{URL}/{copy['id']}/workspace/file", params={"path": "video_shot.json"}
    )
    assert copied_file.status_code == 200 and copied_file.json()["file"]["version"] == 1
    assert len((await client.get(f"{URL}/{source}/transcript")).json()["items"]) == 3
    assert await side_data(engine, f"{owner}/{source}") == ["video_shot.json"]

    # Agent swap, fork-of-fork direct parent, and same_as cleared on fork
    swapped = (await fork(client, source, agentId="assistant")).json()["conversation"]
    assert swapped["agentId"] == "assistant"
    grandchild = (await fork(client, copy["id"], turn=1)).json()["conversation"]
    assert (grandchild["forkedFrom"], grandchild["forkTurn"]) == (copy["id"], 1)

    origin = await open_conversation(client)
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE iclip.conversations SET same_as = :origin WHERE id = :id"),
            {"origin": origin, "id": source},
        )
    same_fork = await fork(client, source, turn=1)
    assert same_fork.status_code == 201
    async with engine.connect() as conn:
        assert (
            await conn.execute(
                text("SELECT same_as FROM iclip.conversations WHERE id = :id"),
                {"id": same_fork.json()["conversation"]["id"]},
            )
        ).scalar_one() is None

    # Stranger 404; deleted tombstone forkable by governor only
    async with make_client(app) as other:
        await login_as(other, pg_url, username="maya")
        assert (await fork(other, source)).status_code == 404
        assert (await fork(other, str(uuid.uuid4()))).status_code == 404

    assert (await client.delete(f"{URL}/{source}")).status_code == 204
    assert (await fork(client, source)).status_code == 404
    async with make_client(app) as governor:
        boss = await login_as(governor, pg_url, username="root", role="root")
        gov_fork = await fork(governor, source)
        assert gov_fork.status_code == 201, gov_fork.text
        gov_copy = gov_fork.json()["conversation"]
        assert (gov_copy["ownerUserId"], gov_copy["deletedAt"]) == (boss, None)
        assert await side_data(engine, f"{boss}/{gov_copy['id']}") == ["video_shot.json"]


async def created_with_key(engine: AsyncEngine, conversation_id: str) -> uuid.UUID | None:
    async with engine.connect() as conn:
        found: uuid.UUID | None = (
            await conn.execute(
                text("SELECT api_key_id FROM iclip.conversations WHERE id = :id"),
                {"id": conversation_id},
            )
        ).scalar_one()
    return found


async def test_conversations_and_forks_record_the_api_key_that_created_them(
    app: FastAPI, client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    await login_as(client, pg_url, username="logan", role="root")
    issued = await client.post(
        "/api-keys", json={"name": "relay", "permissions": ["agent:run", "agent:read"]}
    )
    assert issued.status_code == 201, issued.text
    key_id = uuid.UUID(issued.json()["apiKey"]["id"])

    by_web = await open_conversation(client)
    await seed_turns(engine, by_web, ["第一句"])
    async with make_client(app) as machine:
        machine.headers["Authorization"] = f"Bearer {issued.json()['apiKey']['token']}"
        by_key = await open_conversation(machine)
        await seed_turns(engine, by_key, ["第一句"])
        key_fork = await fork(machine, by_web)
        assert key_fork.status_code == 201, key_fork.text
    web_fork = await fork(client, by_key)
    assert web_fork.status_code == 201, web_fork.text

    assert [
        await created_with_key(engine, conversation_id)
        for conversation_id in (
            by_web,
            by_key,
            key_fork.json()["conversation"]["id"],
            web_fork.json()["conversation"]["id"],
        )
    ] == [None, key_id, key_id, None]
    assert "apiKeyId" not in key_fork.json()["conversation"]


async def test_fork_validation_busy_conflict_and_rollback_on_race(
    client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    owner = await login_as(client, pg_url, username="logan")
    never_ran = await open_conversation(client)
    assert (await fork(client, never_ran)).status_code == 422

    source = await open_conversation(client)
    await seed_turns(engine, source, ["第一句", "第二句"])
    for bad_turn in (0, -1, 3):
        assert (await fork(client, source, turn=bad_turn)).status_code == 422

    async with engine.connect() as conn:
        before_sessions = (
            await conn.execute(text("SELECT count(*) FROM agent_runtime.sessions"))
        ).scalar_one()
    bad_collection = await fork(client, source, turn=1, collectionId=str(uuid.uuid4()))
    assert (bad_collection.status_code, bad_collection.json()["detail"]) == (
        422,
        MISSING_COLLECTION,
    )
    async with engine.connect() as conn:
        after_sessions = (
            await conn.execute(text("SELECT count(*) FROM agent_runtime.sessions"))
        ).scalar_one()
    assert after_sessions == before_sessions, "缺少分组时不能提前在运行时分叉"
    assert (await fork(client, source, turn=2)).status_code == 201

    # Unfinished prompt on source -> 409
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
    assert (await fork(client, source)).status_code == 409

    # Runtime conflict during fork voids the newly created conversation row
    start = StartMovedUnderUs()
    repo = SqlConversationRepository(engine)
    service = ConversationService(
        repo,
        previews=SqlAgentPreviewStore(engine),
        runtime=start,
        list_collections=_untouched,
        task_attach_verdict=_untouched,
        collection_exists=_untouched,
        list_derived_files=_untouched,
        read_derived_file=_untouched,
        write_derived_file=_untouched,
        document_validators={},
        film=UnusedFilmPage(),
        exports=None,
        generate_title=_untouched,
        model_group_of=_untouched,
        announce_title=_untouched,
        activities_of=_untouched,
        busy_conversation_ids=_untouched,
        latest_master_urls=_untouched,
        video_progress_of=_untouched,
        same_style_files=SAME_STYLE,
        same_style_source=_untouched,
        announce_row=_untouched,
        announce_deleted=_untouched,
    )
    principal = Principal(
        kind="user", user_id=uuid.UUID(owner), permissions=frozenset(), audit_label="logan"
    )
    with pytest.raises(Conflict):
        await service.fork(principal, uuid.UUID(source), turn=1)
    [target] = start.targets
    with pytest.raises(NotFound):
        await repo.get(target, owner=None, include_deleted=True)


async def test_inherited_turns_cannot_be_regenerated(
    client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    await login_as(client, pg_url, username="logan")
    source = await open_conversation(client)
    await say(client, source, "第一句")

    copy = (await fork(client, source)).json()["conversation"]["id"]
    retried = await client.post(f"{URL}/{copy}/turns/t1:regenerate", json={})
    assert retried.status_code == 404 and retried.json()["detail"]
    assert await prompt_rows(engine, copy) == 0, "副本名下不能冒出一条抄源对话的消息"
    history = await client.get(f"{URL}/{copy}/transcript")
    assert [turn["content"] for turn in history.json()["items"]] == [
        [{"type": "text", "text": "第一句"}]
    ]

    await say(client, copy, "接着说")
    replayed = await client.post(f"{URL}/{copy}/turns/t2:regenerate", json={})
    assert replayed.status_code == 200, replayed.text
    await settled(client, copy)
    assert [
        turn["turnId"] for turn in (await client.get(f"{URL}/{copy}/transcript")).json()["items"]
    ] == ["t1", "t2"]
    assert await prompt_rows(engine, copy) == 2


@pytest.fixture
async def media_app(
    base_env: None, engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> FastAPI:
    for name, value in MEDIA_ENVS.items():
        monkeypatch.setenv(name, value)
    built = build_backed_app(
        config_with_media(("vendor-a-seedance-2-5",)),
        engine=engine,
        object_store=MemoryObjectStore(),
        queue_connector=InMemoryConnector(),
        media_codec=SOFTWARE,
        credential_probe=KeyCheckingProbe({GOOD_KEY}),
    )
    await seed_agents(config_services_of(built), engine, (AgentSeed(AGENT_ID),))
    await assign_video_models(engine, ["vendor-a-seedance-2-5"])
    return built


async def complete(repo: SqlGenerationRepository, job: GenerationJob, name: str) -> GenerationJob:
    await repo.mark_submitting(job.id)
    done = await repo.mark_completed(
        job.id,
        output=GenerationOutput(url=f"https://example.test/{name}.mp4", duration_ms=4000),
        provider_status="succeeded",
    )
    assert done is not None
    return done


async def listed_ids(client: httpx.AsyncClient, conversation_id: str) -> set[str]:
    listed = await client.get("/generations", params={"conversationId": conversation_id})
    assert listed.status_code == 200, listed.text
    return {item["id"] for item in listed.json()["items"]}


async def test_fork_inherits_finished_takes_without_copying_and_audit_keeps_own_latest_master(
    media_app: FastAPI, engine: AsyncEngine, pg_url: str
) -> None:
    repo = SqlGenerationRepository(engine)
    async with make_client(media_app) as client:
        owner = uuid.UUID(await login_as(client, pg_url, username="logan"))
        source = await open_conversation(client)
        await seed_turns(engine, source, ["第一句"])
        take = await complete(
            repo,
            await repo.create(
                make_job(video_request(), owner_user_id=owner, conversation_id=uuid.UUID(source))
            ),
            "take",
        )
        in_flight = await repo.create(
            make_job(video_request(), owner_user_id=owner, conversation_id=uuid.UUID(source))
        )
        async with engine.connect() as conn:
            written = int(
                (
                    await conn.execute(text("SELECT count(*) FROM iclip.generation_jobs"))
                ).scalar_one()
            )

        forked = await fork(client, source)
        assert forked.status_code == 201, forked.text
        copy = forked.json()["conversation"]["id"]
        async with engine.connect() as conn:
            assert (
                int(
                    (
                        await conn.execute(text("SELECT count(*) FROM iclip.generation_jobs"))
                    ).scalar_one()
                )
                == written
            ), "分叉不拷出片记录"

        # Audit list reports only each conversation's own latest master before copy creates anything
        async with make_client(media_app) as governor:
            await login_as(governor, pg_url, username="gov", role="root")
            audit_list = await governor.get(f"{URL}/audit")
            assert audit_list.status_code == 200
            latest = {item["id"]: item["latestMasterUrl"] for item in audit_list.json()["items"]}
            for naive in ({"since": "2026-01-10T00:00:00"}, {"until": "2026-01-10T00:00:00"}):
                assert (await governor.get(f"{URL}/audit", params=naive)).status_code == 422
        assert latest == {source: take.output.url, copy: None}

        await complete(repo, in_flight, "in-flight")
        after = await complete(
            repo,
            await repo.create(
                make_job(video_request(), owner_user_id=owner, conversation_id=uuid.UUID(source))
            ),
            "after",
        )
        assert await listed_ids(client, copy) == {str(take.id)}

        async def edit_on(base: uuid.UUID) -> httpx.Response:
            return await client.post(
                "/generations/video-edits",
                json={
                    "mode": "edit",
                    "source_job_id": str(base),
                    "range_start_ms": 0,
                    "range_end_ms": 4000,
                    "model": "vendor-a-seedance-2-5",
                    "prompt": "换一双鞋",
                    "conversation_id": copy,
                },
            )

        accepted = await edit_on(take.id)
        assert accepted.status_code == 202, accepted.text
        edit = accepted.json()["generation"]
        assert (edit["sourceJobId"], edit["rootJobId"]) == (str(take.id), str(take.id))
        for outside in (after.id, in_flight.id):
            assert (await edit_on(outside)).status_code == 422
        assert await listed_ids(client, copy) == {str(take.id), edit["id"]}
        assert edit["id"] not in await listed_ids(client, source)

    async with make_client(media_app) as other:
        await login_as(other, pg_url, username="maya")
        assert await listed_ids(other, copy) == set()
