from __future__ import annotations

import json
import uuid
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.common.errors import NotFound
from iclip.domains.conversations.infra_sql import SqlConversationRepository
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import GenerationKind
from tests.helpers.fork_lineage import (
    complete,
    finished,
    make_user,
    open_conversation,
    three_level_fork,
)
from tests.helpers.generation import (
    compose_request,
    edit_request,
    image_request,
    make_job,
)


async def test_a_record_is_found_by_its_address_within_the_conversation_and_what_it_inherits(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    conversations = SqlConversationRepository(engine)
    author, forker, stranger = [await make_user(engine) for _ in range(3)]
    source = await open_conversation(conversations, author)
    early = await finished(repo, author, source.id, "early", image_request())
    copy = await open_conversation(conversations, forker, forked_from=source.id)
    late = await finished(repo, author, source.id, "late", image_request())
    own = await finished(repo, forker, copy.id, "own", image_request())
    twin = await finished(repo, forker, copy.id, "twin", image_request())
    elsewhere = await finished(repo, forker, uuid.uuid4(), "elsewhere", image_request())
    take = await finished(repo, forker, copy.id, "take")
    loose = await complete(
        repo,
        await repo.create(make_job(image_request(), owner_user_id=forker)),
        "https://example.test/loose.png",
    )
    watermarked = await finished(repo, forker, copy.id, "watermarked", image_request())
    broken = await repo.create(
        make_job(image_request(), owner_user_id=forker, conversation_id=copy.id)
    )
    await repo.mark_failed(broken.id, error_code="UPSTREAM_FAILED", error_message="上游拒了")
    set_output = text(
        "UPDATE iclip.generation_jobs SET output = CAST(:output AS jsonb) WHERE id = :id"
    )
    async with engine.begin() as conn:
        await conn.execute(
            set_output,
            {"output": json.dumps({"url": "https://example.test/broken.png"}), "id": broken.id},
        )
        await conn.execute(
            set_output, {"output": json.dumps({"url": own.output.url}), "id": twin.id}
        )
        await conn.execute(
            set_output,
            {
                "output": json.dumps(
                    {"url": watermarked.output.url, "watermark_url": "https://example.test/wm.png"}
                ),
                "id": watermarked.id,
            },
        )
    inheritance = await conversations.ancestry(copy.id)

    async def find(
        job_url: str | None,
        *,
        owner: uuid.UUID | None = forker,
        conversation_id: uuid.UUID | None = copy.id,
        kind: GenerationKind = "image",
    ) -> uuid.UUID | None:
        assert job_url is not None
        found = await repo.find_by_output(
            job_url,
            kind=kind,
            owner=owner,
            conversation_id=conversation_id,
            inherited=inheritance if conversation_id == copy.id else (),
        )
        return None if found is None else found.id

    assert await find(own.output.url) == own.id, "同一地址两条，取最早建立的"
    assert await find(early.output.url) == early.id, "边界之内继承来的"
    assert await find(late.output.url) is None, "分叉之后才完成的不继承"
    assert await find(elsewhere.output.url) is None
    assert await find(take.output.url) is None, "视频不是图片"
    assert await find("https://example.test/broken.png") is None, "没完成的不算"
    assert await find("https://example.test/wm.png") is None, "水印版地址不算产物地址"
    assert await find(watermarked.output.url) == watermarked.id
    assert await find(own.output.url, owner=stranger) is None, "别人的按属主筛掉"
    assert await find(own.output.url, owner=None) == own.id, "不限属主就读得到"
    assert await find(loose.output.url) is None, "没有对话的行不在这段对话里"
    assert await find(loose.output.url, conversation_id=None) == loose.id
    assert await find(take.output.url, kind="video") == take.id, "按种类找，视频也找得到"


async def test_each_hop_has_its_own_boundary_and_only_finished_takes_are_inherited(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    conversations = SqlConversationRepository(engine)
    chain = await three_level_fork(engine)
    grand, parent, child = chain.grand, chain.parent, chain.child

    inheritance = await conversations.ancestry(child.id)
    assert inheritance == ((parent.id, child.created_at), (grand.id, parent.created_at)), (
        "近的祖先在前，边界是这条链上它的下一级对话的建立时刻"
    )
    listed = await repo.list_for_owner(
        owner=chain.forker, limit=20, conversation_id=child.id, inherited=inheritance
    )
    assert {job.id for job in listed} == {
        chain.own.id,
        chain.from_parent.id,
        chain.parent_edit.id,
        chain.from_grand.id,
    }
    assert {
        job.id
        for job in await repo.list_for_owner(owner=chain.forker, limit=20, conversation_id=child.id)
    } == {chain.own.id}, "不给边界对就只按属主"
    assert await conversations.ancestry(grand.id) == (), "不是分叉来的没有祖先"


async def test_ancestry_walks_through_a_deleted_source(engine: AsyncEngine) -> None:
    conversations = SqlConversationRepository(engine)
    author = await make_user(engine)
    source = await open_conversation(conversations, author)
    copy = await open_conversation(conversations, author, forked_from=source.id)
    await conversations.delete(source.id, owner=author)

    assert await conversations.ancestry(copy.id) == ((source.id, copy.created_at),)


async def test_inherited_records_keep_their_facts_and_obey_the_other_filters(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    conversations = SqlConversationRepository(engine)
    author, forker = await make_user(engine), await make_user(engine)
    source = await open_conversation(conversations, author)
    root = await finished(repo, author, source.id, "root", metadata={"shot": 1})
    await finished(repo, author, source.id, "other-shot", metadata={"shot": 2})
    frame = await finished(repo, author, source.id, "frame", image_request(), metadata={"shot": 1})
    edited = await finished(
        repo,
        author,
        source.id,
        "edited",
        edit_request(),
        source_job_id=root.id,
        root_job_id=root.id,
    )
    master = await finished(
        repo,
        author,
        source.id,
        "master",
        compose_request(),
        provider="ffmpeg",
        source_job_id=edited.id,
        root_job_id=root.id,
    )
    copy = await open_conversation(conversations, forker, forked_from=source.id)
    own_master = await finished(
        repo,
        forker,
        copy.id,
        "own-master",
        compose_request(),
        provider="ffmpeg",
        source_job_id=edited.id,
        root_job_id=root.id,
    )
    inheritance = await conversations.ancestry(copy.id)

    async def listed(**filters: Any) -> set[uuid.UUID]:
        found = await repo.list_for_owner(
            owner=forker, limit=20, conversation_id=copy.id, inherited=inheritance, **filters
        )
        return {job.id for job in found}

    assert await listed(root_job_id=root.id) == {edited.id, master.id, own_master.id}
    assert await listed(source_job_id=edited.id) == {master.id, own_master.id}
    assert await listed(operation="compose") == {master.id, own_master.id}
    assert await listed(kind="video", metadata={"shot": 1}) == {root.id}
    assert await listed(kind="image") == {frame.id}
    inherited_root = await repo.get(root.id, owner=forker, inherited=inheritance)
    assert (inherited_root.conversation_id, inherited_root.owner_user_id) == (source.id, author)


async def test_pages_turn_on_an_inherited_anchor_and_reads_stop_at_the_boundary(
    engine: AsyncEngine,
) -> None:
    repo = SqlGenerationRepository(engine)
    conversations = SqlConversationRepository(engine)
    author, forker = await make_user(engine), await make_user(engine)
    source = await open_conversation(conversations, author)
    older = await finished(repo, author, source.id, "older")
    newer = await finished(repo, author, source.id, "newer")
    copy = await open_conversation(conversations, forker, forked_from=source.id)
    too_late = await finished(repo, author, source.id, "too-late")
    own = await finished(repo, forker, copy.id, "own")
    inheritance = await conversations.ancestry(copy.id)

    pages: list[uuid.UUID] = []
    before: uuid.UUID | None = None
    while page := await repo.list_for_owner(
        owner=forker, limit=1, conversation_id=copy.id, before=before, inherited=inheritance
    ):
        pages.append(page[0].id)
        before = page[0].id
    assert pages == [own.id, newer.id, older.id]

    with pytest.raises(NotFound):
        await repo.get(newer.id, owner=forker)
    with pytest.raises(NotFound):
        await repo.get(too_late.id, owner=forker, inherited=inheritance)
