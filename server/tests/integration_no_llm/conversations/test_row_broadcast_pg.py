from __future__ import annotations

import asyncio
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal, NoReturn, cast

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.common.errors import Conflict, NotFound
from iclip.domains.conversations.infra_sql import SqlConversationRepository
from iclip.domains.conversations.models import ConversationActivity
from iclip.domains.conversations.repository import AgentPreviewStore
from iclip.domains.conversations.service import (
    ActivitiesOf,
    ConversationService,
    GenerateTitle,
    SameStyleFiles,
    TaskAttachVerdict,
)
from iclip.domains.identity.public import Principal
from tests.helpers.film import UnusedFilmPage
from tests.helpers.fork_lineage import make_user
from tests.helpers.tasks import insert_task


@dataclass
class _Announced:
    rows: list[tuple[str, uuid.UUID, uuid.UUID, Mapping[str, Any]]] = field(default_factory=list)
    deleted: list[tuple[uuid.UUID, uuid.UUID]] = field(default_factory=list)
    titles: list[tuple[uuid.UUID, uuid.UUID, str]] = field(default_factory=list)

    def row(
        self,
        kind: Literal["created", "updated"],
        owner: uuid.UUID,
        conversation_id: uuid.UUID,
        row: Mapping[str, Any],
    ) -> None:
        self.rows.append((kind, owner, conversation_id, row))

    def gone(self, owner: uuid.UUID, conversation_id: uuid.UUID) -> None:
        self.deleted.append((owner, conversation_id))

    def title(self, owner: uuid.UUID, conversation_id: uuid.UUID, title: str) -> None:
        self.titles.append((owner, conversation_id, title))


@dataclass
class _Verdicts:
    answers: dict[uuid.UUID, Literal["ok", "missing", "forbidden", "closed"]]
    asked: list[tuple[uuid.UUID, uuid.UUID]] = field(default_factory=list)

    async def __call__(
        self, user_id: uuid.UUID, task_id: uuid.UUID
    ) -> Literal["ok", "missing", "forbidden", "closed"]:
        self.asked.append((user_id, task_id))
        return self.answers[task_id]


def _untouched(*_: object, **__: object) -> NoReturn:
    raise AssertionError("这里用不到这个端口")


class _OpensSessions:
    async def abort(self, session_id: uuid.UUID) -> None:
        raise AssertionError("这里不中断会话")

    async def open(self, session_id: uuid.UUID, *, agent_id: str) -> None:
        return None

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
        _untouched()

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


async def _idle(ids: Sequence[uuid.UUID]) -> Mapping[uuid.UUID, ConversationActivity]:
    return {}


async def _exists(_: uuid.UUID) -> bool:
    return True


async def _default_group(_user_id: uuid.UUID) -> str | None:
    return None


def _owner(user_id: uuid.UUID) -> Principal:
    return Principal(
        kind="user", user_id=user_id, permissions=frozenset({"agent:run"}), audit_label="logan"
    )


def _build(
    engine: AsyncEngine,
    announced: _Announced,
    *,
    task_attach_verdict: TaskAttachVerdict = _untouched,
    activities_of: ActivitiesOf = _idle,
    generate_title: GenerateTitle = _untouched,
) -> ConversationService:
    return ConversationService(
        SqlConversationRepository(engine),
        previews=cast("AgentPreviewStore", object()),
        runtime=_OpensSessions(),
        list_collections=_untouched,
        task_attach_verdict=task_attach_verdict,
        collection_exists=_exists,
        list_derived_files=_untouched,
        read_derived_file=_untouched,
        write_derived_file=_untouched,
        document_validators={},
        film=UnusedFilmPage(),
        exports=None,
        generate_title=generate_title,
        model_group_of=_default_group,
        announce_title=announced.title,
        activities_of=activities_of,
        busy_conversation_ids=_untouched,
        latest_master_urls=_untouched,
        video_progress_of=_untouched,
        same_style_files=SameStyleFiles(files=(), require_any=frozenset()),
        same_style_source=_untouched,
        announce_row=announced.row,
        announce_deleted=announced.gone,
    )


async def test_replayed_create_set_task_and_completion_guards(engine: AsyncEngine) -> None:
    owner = _owner(await make_user(engine))
    requester = await make_user(engine)
    async with engine.begin() as conn:
        first_task, second_task, closed_task = [
            await insert_task(conn, creator=requester, status=status, producer=owner.user_id)
            for status in ("producing", "producing", "delivered")
        ]
    announced = _Announced()
    verdicts = _Verdicts({first_task: "ok", second_task: "ok", closed_task: "closed"})
    service = _build(engine, announced, task_attach_verdict=verdicts)
    conversation_id = uuid.uuid4()

    created, fresh = await service.create(
        owner, agent_id="storyboard", conversation_id=conversation_id, task_id=first_task
    )
    assert (created.task_id, fresh) == (first_task, True)
    assert [(kind, sent_for) for kind, _, sent_for, _ in announced.rows] == [
        ("created", conversation_id)
    ]

    # A replay returns the stored row without re-checking the task or re-broadcasting
    replayed, fresh = await service.create(
        owner, agent_id="storyboard", conversation_id=conversation_id
    )
    assert (replayed.id, replayed.task_id, fresh) == (conversation_id, first_task, False)
    assert verdicts.asked == [(owner.user_id, first_task)]
    assert len(announced.rows) == 1

    await service.set_task(owner, conversation_id, task_id=second_task)
    assert (announced.rows[-1][0], announced.rows[-1][3]["taskId"]) == (
        "updated",
        str(second_task),
    )

    # A refused attachment neither writes nor broadcasts
    with pytest.raises(Conflict):
        await service.set_task(owner, conversation_id, task_id=closed_task)
    assert len(announced.rows) == 2
    assert (await service.set_task(owner, conversation_id, task_id=None)).task_id is None

    # Completion clear & missing-conversation guards
    await service.set_completed(owner, conversation_id, completed=True)
    announced.rows.clear()
    await service.clear_completed(conversation_id, owner.user_id)
    assert [(kind, row["completedAt"]) for kind, _, _, row in announced.rows] == [("updated", None)]
    announced.rows.clear()
    await service.clear_completed(uuid.uuid4(), owner.user_id)
    assert announced.rows == []
    with pytest.raises(NotFound):
        await service.begin_reported_run(
            uuid.uuid4(), run_id="run-1", activity=ConversationActivity()
        )
    assert announced.rows == []


async def test_concurrent_writes_broadcast_their_rows_in_commit_order(engine: AsyncEngine) -> None:
    owner = _owner(await make_user(engine))
    announced = _Announced()
    entered_second = asyncio.Event()
    gate = asyncio.Event()
    reads = 0

    async def first_read_is_slow(
        ids: Sequence[uuid.UUID],
    ) -> Mapping[uuid.UUID, ConversationActivity]:
        nonlocal reads
        reads += 1
        if reads == 2:
            entered_second.set()
            await gate.wait()
        return {}

    service = _build(engine, announced, activities_of=first_read_is_slow)
    conv, _ = await service.create(owner, agent_id="storyboard")
    announced.rows.clear()
    announced.titles.clear()

    first = asyncio.create_task(service.rename(owner, conv.id, title="old-write"))
    await asyncio.wait_for(entered_second.wait(), timeout=5)
    second = asyncio.create_task(service.rename(owner, conv.id, title="new-write"))
    await asyncio.sleep(0.05)
    gate.set()
    await asyncio.gather(first, second)

    assert [row["title"] for _, _, _, row in announced.rows] == ["old-write", "new-write"]
    assert [title for _, _, title in announced.titles] == ["old-write", "new-write"]
    stored = await SqlConversationRepository(engine).get(conv.id, owner=owner.user_id)
    assert stored.title == "new-write"


async def test_generating_a_title_does_not_hold_up_a_rename_and_none_keeps_default(
    engine: AsyncEngine,
) -> None:
    owner = _owner(await make_user(engine))
    announced = _Announced()
    title_started = asyncio.Event()
    gate = asyncio.Event()

    async def slow_title(_text: str, _group: str | None) -> str | None:
        title_started.set()
        await gate.wait()
        return "模型起的名字"

    service = _build(engine, announced, generate_title=slow_title)
    conv, _ = await service.create(owner, agent_id="storyboard")
    announced.titles.clear()

    naming = asyncio.create_task(service.name_at_turn_start(conv.id, "做一条春季新款视频"))
    await asyncio.wait_for(title_started.wait(), timeout=5)
    assert not naming.done()

    await asyncio.wait_for(service.rename(owner, conv.id, title="用户起的名字"), timeout=5)
    gate.set()
    await naming

    repo = SqlConversationRepository(engine)
    stored = await repo.get(conv.id, owner=owner.user_id)
    assert (stored.title, stored.title_kind) == ("用户起的名字", "custom")
    assert announced.titles == [(owner.user_id, conv.id, "用户起的名字")]

    async def nothing(_text: str, _group: str | None) -> str | None:
        return None

    other_announced = _Announced()
    other_service = _build(engine, other_announced, generate_title=nothing)
    other, _ = await other_service.create(owner, agent_id="storyboard")
    await other_service.name_at_turn_start(other.id, "做一条春季新款视频")
    kept = await repo.get(other.id, owner=owner.user_id)
    assert kept.title_kind == "default"
    assert other_announced.titles == []
