from __future__ import annotations

import asyncio
import json
import uuid
from collections import Counter
from collections.abc import AsyncGenerator
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.conversations.infra_sql import SqlConversationRepository
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import STATUS_COMPLETED, STATUS_FAILED
from iclip.domains.generation.schemas import (
    KIND_AUDIO,
    KIND_SUBTITLE,
    KIND_VIDEO,
    OPERATION_COMPOSE,
    OPERATION_ENHANCE,
    OPERATION_GENERATE,
    OPERATION_TRIAL,
    VideoEnhanceRequest,
    request_to_payload,
)
from iclip.domains.library.models import Scope, VideoCursor, WholeFilmScope
from iclip.domains.library.reports_pg import PgLibraryReports
from iclip.platform.db.engine import build_engine
from tests.helpers.fork_lineage import three_level_fork
from tests.helpers.library import (
    LENA,
    MARKER_PROMPT,
    NORA,
    SARA,
    SHOT_ONE_CUTS,
    Films,
    Seed,
    at,
    film_cards,
    ids,
    plant_composite,
    plant_conversation,
    plant_video,
    plant_whole_film,
    shape,
    url,
)
from tests.helpers.pg import connected, reset_database


@pytest.fixture
async def seed(engine: AsyncEngine) -> Seed:
    planted = Seed()
    await planted.plant(engine)
    return planted


@pytest.fixture
async def films(engine: AsyncEngine, seed: Seed) -> Films:
    planted = Films()
    await planted.plant(engine, seed)
    return planted


@pytest.fixture
def reports(engine: AsyncEngine) -> PgLibraryReports:
    return PgLibraryReports(engine)


class TestReadOnlyLibrary:
    """只读卡片与成片查询共用一份类级 Seed + Films，避免重复清空重灌。"""

    @pytest.fixture(scope="class")
    @classmethod
    def shared(cls, migrated_pg: str) -> tuple[Seed, Films]:
        planted = Seed()
        planted_films = Films()

        async def _setup() -> None:
            async with connected(migrated_pg) as conn:
                await reset_database(conn)
            eng = build_engine(migrated_pg)
            try:
                await planted.plant(eng)
                await planted_films.plant(eng, planted)
            finally:
                await eng.dispose()

        asyncio.run(_setup())
        return planted, planted_films

    @pytest.fixture
    async def ro_reports(
        self, migrated_pg: str, shared: tuple[Seed, Films]
    ) -> AsyncGenerator[PgLibraryReports]:
        eng = build_engine(migrated_pg)
        try:
            yield PgLibraryReports(eng)
        finally:
            await eng.dispose()

    async def test_one_card_per_conversation_ordered_by_the_face_finish_time(
        self, ro_reports: PgLibraryReports, shared: tuple[Seed, Films]
    ) -> None:
        seed, _ = shared
        rows = await ro_reports.videos(Scope(), limit=20, after=None)

        assert [
            (
                row.video.id,
                row.video.face.job_id,
                row.video.face.kind,
                row.video.group_count,
                row.video.version_count,
            )
            for row in rows
        ] == [
            (seed.c2, seed.e, "take", 1, 1),
            (seed.c4, seed.g, "take", 4, 7),
            (seed.c1, seed.m, "composite", 4, 8),
            (seed.h, seed.hc, "composite", 1, 2),
            (seed.k, seed.k, "take", 1, 1),
        ]
        assert [row.video.face.finished_at for row in rows] == [
            at(130),
            at(120),
            at(92),
            at(42),
            at(16),
        ]
        assert await ro_reports.count(Scope()) == 5
        assert [(author.user_name, author.count) for author in await ro_reports.authors()] == [
            (LENA, 3),
            (NORA, 2),
        ]

    async def test_a_fork_card_holds_what_it_inherits_and_leaves_source_untouched(
        self, ro_reports: PgLibraryReports, shared: tuple[Seed, Films]
    ) -> None:
        seed, _ = shared
        groups = await ro_reports.groups_of(seed.c4)
        assert shape(groups) == [
            (1, [seed.a, seed.y, seed.g]),
            (2, [seed.d2, seed.d]),
            (None, [seed.p]),
            (None, [seed.q]),
        ]
        composite = groups[0].versions[1]
        assert composite.kind == "composite" and composite.take.id == seed.a
        assert composite.take.script is not None
        assert [cut.prompt for cut in composite.take.script.timeline] == SHOT_ONE_CUTS
        assert composite.user_name == LENA
        assert composite.duration_ms == 6500 and composite.watermark_output_url is None
        inherited = groups[0].versions[0]
        assert inherited.kind == "take" and inherited.user_name == NORA
        assert inherited.watermark_output_url == url("a-wm") and inherited.duration_ms is None

        fork_row = await ro_reports.card_of(seed.c4)
        assert fork_row is not None
        assert (fork_row.video.id, fork_row.video.title, fork_row.video.user_name) == (
            seed.c4,
            "凉鞋合集（分叉）",
            LENA,
        )
        assert (fork_row.video.group_count, fork_row.video.version_count) == (4, 7)
        assert fork_row.conversation_owner == seed.lena and not fork_row.conversation_deleted

        source_groups = await ro_reports.groups_of(seed.c1)
        assert shape(source_groups) == [
            (1, [seed.a, seed.b, seed.m]),
            (2, [seed.d2, seed.d]),
            (None, [seed.p, seed.pc]),
            (None, [seed.q]),
        ]
        parsed = source_groups[0].versions[1].take.script
        assert parsed is not None and parsed.global_settings == "浅灰地面与白墙。"
        assert [(cut.start, cut.end, cut.image_indexes) for cut in parsed.timeline] == [
            (0, 4, [1]),
            (4, 8, []),
        ]
        assert source_groups[0].versions[1].take.prompt == MARKER_PROMPT
        source_row = await ro_reports.card_of(seed.c1)
        assert source_row is not None
        assert source_row.video.face.kind == "composite" and source_row.video.face.job_id == seed.m
        assert source_row.video.face.output_url == url("m")
        assert (
            source_row.video.face.duration_ms == 7040 and source_row.video.agent_id == "storyboard"
        )

        assert await ro_reports.card_of(seed.c5) is None
        assert await ro_reports.groups_of(seed.c5) == []
        for outside in (seed.a, seed.c, seed.m, seed.e_edit, uuid.uuid4()):
            assert await ro_reports.card_of(outside) is None
            assert await ro_reports.groups_of(outside) == []

    async def test_a_take_without_a_conversation_is_a_card_with_its_composites(
        self, ro_reports: PgLibraryReports, shared: tuple[Seed, Films]
    ) -> None:
        seed, _ = shared
        row = await ro_reports.card_of(seed.h)

        assert row is not None
        video = row.video
        assert (video.id, video.conversation_id, video.title) == (seed.h, None, None)
        assert row.conversation_owner is None and not row.conversation_deleted
        assert video.face.job_id == seed.hc and video.take.id == seed.h
        assert video.take.script is None and video.take.aspect_ratio == "16:9"
        assert video.user_name == NORA
        groups = await ro_reports.groups_of(seed.h)
        assert shape(groups) == [(None, [seed.h, seed.hc])]
        assert [version.user_name for version in groups[0].versions] == [NORA, NORA]
        assert shape(await ro_reports.groups_of(seed.k)) == [(None, [seed.k])]

    async def test_filters_and_keyset_pages_follow_the_face(
        self, ro_reports: PgLibraryReports, shared: tuple[Seed, Films]
    ) -> None:
        seed, _ = shared
        assert await ids(ro_reports, Scope(user_name=LENA)) == [seed.c2, seed.c4, seed.k]
        assert await ids(ro_reports, Scope(user_name=NORA)) == [seed.c1, seed.h]
        assert await ids(ro_reports, Scope(user_name=SARA)) == []
        assert await ids(ro_reports, Scope(orientation="landscape")) == [seed.h]
        assert seed.h not in await ids(ro_reports, Scope(orientation="portrait"))
        assert await ids(ro_reports, Scope(since=at(91), until=at(93))) == [seed.c1]
        assert await ids(ro_reports, Scope(q="凉鞋合集")) == [seed.c4, seed.c1]
        assert await ids(ro_reports, Scope(q="夹趾")) == [seed.c1]
        assert await ids(ro_reports, Scope(q="100%")) == [seed.c2]
        assert await ids(ro_reports, Scope(q="100_")) == []
        assert await ro_reports.count(Scope(user_name=NORA)) == 2

        first = await ro_reports.videos(Scope(), limit=2, after=None)
        last = first[-1].video
        second = await ro_reports.videos(
            Scope(), limit=10, after=VideoCursor(at=last.face.finished_at, video_id=last.id)
        )
        assert [row.video.id for row in first] == [seed.c2, seed.c4]
        assert [row.video.id for row in second] == [seed.c1, seed.h, seed.k]

    async def test_whole_film_cards_filters_and_pages_follow_the_face(
        self, ro_reports: PgLibraryReports, shared: tuple[Seed, Films]
    ) -> None:
        seed, films = shared
        rows = await ro_reports.whole_films(WholeFilmScope(), limit=20, after=None)
        assert [
            (row.card.conversation_id, [version.job_id for version in row.card.versions])
            for row in rows
        ] == [
            (seed.c1, [films.w0, films.w1, films.w2]),
            (seed.c4, [films.w4]),
            (seed.c2, [films.w5]),
        ]
        assert await ro_reports.count_whole_films(WholeFilmScope()) == 3
        c1 = rows[0]
        assert c1.card.face == c1.card.versions[-1]
        assert (c1.card.title, c1.card.user_name) == ("春夏凉鞋合集", NORA)
        assert [v.user_name for v in c1.card.versions] == [NORA, NORA, LENA]
        assert [v.finished_at for v in c1.card.versions] == [at(45), at(200), at(300)]
        assert c1.card.face.output_url == url(f"film-{films.w2}")
        assert (c1.conversation_owner, c1.conversation_deleted) == (seed.nora, False)

        assert await film_cards(ro_reports, WholeFilmScope(user_name=LENA)) == [seed.c4, seed.c2]
        assert await film_cards(ro_reports, WholeFilmScope(user_name=NORA)) == [seed.c1]
        assert await film_cards(ro_reports, WholeFilmScope(since=at(100), until=at(210))) == [
            seed.c2
        ]
        assert await film_cards(ro_reports, WholeFilmScope(since=at(250))) == [seed.c1, seed.c4]
        assert await film_cards(ro_reports, WholeFilmScope(until=at(250))) == [seed.c2]
        assert await film_cards(ro_reports, WholeFilmScope(q="凉鞋合集")) == [seed.c1, seed.c4]
        assert await film_cards(ro_reports, WholeFilmScope(q="滑板")) == [seed.c2]
        assert await ro_reports.count_whole_films(WholeFilmScope(user_name=LENA)) == 2

        first = await ro_reports.whole_films(WholeFilmScope(), limit=2, after=None)
        last = first[-1].card
        second = await ro_reports.whole_films(
            WholeFilmScope(),
            limit=10,
            after=VideoCursor(at=last.face.finished_at, video_id=last.conversation_id),
        )
        assert [row.card.conversation_id for row in first] == [seed.c1, seed.c4]
        assert [row.card.conversation_id for row in second] == [seed.c2]


async def test_library_sees_what_the_generation_repository_sees(
    engine: AsyncEngine, reports: PgLibraryReports
) -> None:
    chain = await three_level_fork(engine)
    repo = SqlGenerationRepository(engine)
    inheritance = await SqlConversationRepository(engine).ancestry(chain.child.id)
    listed = await repo.list_for_owner(
        owner=None, limit=50, conversation_id=chain.child.id, inherited=inheritance
    )
    masters = {
        job.id for job in listed if job.operation == OPERATION_COMPOSE or job.source_job_id is None
    }

    child = {v.job_id for g in await reports.groups_of(chain.child.id) for v in g.versions}
    parent = {v.job_id for g in await reports.groups_of(chain.parent.id) for v in g.versions}

    assert child == masters == {chain.own.id, chain.from_parent.id, chain.from_grand.id}
    assert parent == {
        chain.from_parent.id,
        chain.in_flight.id,
        chain.parent_after_child.id,
        chain.from_grand.id,
    }
    card = await reports.card_of(chain.child.id)
    assert (
        card is not None
        and card.video.version_count == 3
        and card.video.face.job_id == chain.own.id
    )


async def test_deleting_a_conversation_keeps_its_video_and_whole_film_cards(
    engine: AsyncEngine, reports: PgLibraryReports, seed: Seed, films: Films
) -> None:
    before = shape(await reports.groups_of(seed.c4))
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE iclip.conversations SET deleted_at = :at WHERE id = :id"),
            {"at": at(500), "id": seed.c1},
        )

    assert await ids(reports, Scope()) == [seed.c2, seed.c4, seed.c1, seed.h, seed.k]
    assert shape(await reports.groups_of(seed.c4)) == before
    source = await reports.card_of(seed.c1)
    fork = await reports.card_of(seed.c4)
    assert (
        source is not None and source.conversation_deleted and source.video.title == "春夏凉鞋合集"
    )
    assert fork is not None and not fork.conversation_deleted

    film_rows = await reports.whole_films(WholeFilmScope(), limit=20, after=None)
    assert [row.card.conversation_id for row in film_rows] == [seed.c1, seed.c4, seed.c2]
    assert film_rows[0].conversation_deleted and len(film_rows[0].card.versions) == 3


async def test_non_card_kinds_and_trials_are_excluded_from_cards_and_versions(
    engine: AsyncEngine, reports: PgLibraryReports, seed: Seed, films: Films
) -> None:
    before = await ids(reports, Scope())
    before_c1 = shape(await reports.groups_of(seed.c1))
    before_films = [
        (row.card.conversation_id, [version.job_id for version in row.card.versions])
        for row in await reports.whole_films(WholeFilmScope(), limit=20, after=None)
    ]
    trial_loose, only_trials = uuid.uuid4(), uuid.uuid4()
    subtitles = [uuid.uuid4(), uuid.uuid4()]
    audio_id, film_in_c5 = uuid.uuid4(), uuid.uuid4()

    async with engine.begin() as conn:
        await plant_conversation(
            conn, only_trials, owner=seed.nora, title="只试生成过", created=150
        )
        for job_id, conv, owner, name in (
            (trial_loose, None, seed.nora, NORA),
            (uuid.uuid4(), seed.c2, seed.lena, LENA),
            (uuid.uuid4(), only_trials, seed.nora, NORA),
        ):
            await plant_video(
                conn,
                job_id,
                conv,
                owner=owner,
                user_name=name,
                shot=1 if conv else None,
                created=190,
                finished=200,
                operation=OPERATION_TRIAL,
            )
        for subtitle, status, sentences in zip(
            subtitles, (STATUS_COMPLETED, STATUS_FAILED), ('{"sentences": []}', None), strict=True
        ):
            await conn.execute(
                text(
                    "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, kind,"
                    " operation, provider, request, status, source_job_id, output,"
                    " created_at, finished_at)"
                    " VALUES (:id, :owner, :conversation, :kind, :operation, 'qwen_asr',"
                    " CAST(:request AS jsonb), :status, :source, CAST(:sentences AS jsonb),"
                    " :at, :at)"
                ),
                {
                    "id": subtitle,
                    "owner": seed.nora,
                    "conversation": seed.c1,
                    "kind": KIND_SUBTITLE,
                    "operation": OPERATION_GENERATE,
                    "request": json.dumps({"model": "m", "videoUrl": url("a")}),
                    "status": status,
                    "source": seed.a,
                    "sentences": sentences,
                    "at": at(500),
                },
            )
        await conn.execute(
            text(
                "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, kind,"
                " operation, provider, request, status, output, created_at, finished_at)"
                " VALUES (:id, :owner, :conversation, :kind, :operation, 'qwen_music',"
                " CAST(:request AS jsonb), :status, CAST(:output AS jsonb), :at, :at)"
            ),
            {
                "id": audio_id,
                "owner": seed.nora,
                "conversation": seed.c1,
                "kind": KIND_AUDIO,
                "operation": OPERATION_GENERATE,
                "request": json.dumps({"model": "m", "prompt": "轻快"}),
                "status": STATUS_COMPLETED,
                "output": json.dumps(
                    {"url": f"https://example.test/{audio_id}.m4a", "duration_ms": 30_000}
                ),
                "at": at(500),
            },
        )
        await plant_whole_film(
            conn, film_in_c5, seed.c5, owner=seed.nora, finished=500, sources=[seed.a]
        )
        for source in (seed.a, seed.m, films.w2):
            request = VideoEnhanceRequest(
                model="video-enhance",
                resolution="1080p",
                fps=30,
                video_url=url(f"source-{source}"),
                user_name=NORA,
            )
            await conn.execute(
                text(
                    "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, kind,"
                    " operation, provider, request, status, output, source_job_id,"
                    " created_at, finished_at)"
                    " VALUES (:id, :owner, NULL, :kind, :operation, 'video_api',"
                    " CAST(:request AS jsonb), :status, CAST(:output AS jsonb), :source,"
                    " :created_at, :at)"
                ),
                {
                    "id": uuid.uuid4(),
                    "owner": seed.lena,
                    "kind": KIND_VIDEO,
                    "operation": OPERATION_ENHANCE,
                    "request": json.dumps(request_to_payload(request)),
                    "status": STATUS_COMPLETED,
                    "output": json.dumps(
                        {"url": url(f"hd-{source}"), "watermark_url": url(f"hd-wm-{source}")}
                    ),
                    "source": source,
                    "created_at": at(899),
                    "at": at(900),
                },
            )

    assert await ids(reports, Scope()) == before
    assert shape(await reports.groups_of(seed.c1)) == before_c1
    assert await reports.card_of(trial_loose) is None
    assert await reports.card_of(only_trials) is None
    assert await reports.card_of(audio_id) is None
    assert await reports.card_of(seed.c5) is None
    for sub in subtitles:
        assert await reports.card_of(sub) is None
    c2_card = await reports.card_of(seed.c2)
    assert c2_card is not None and c2_card.video.face.job_id == seed.e
    assert [
        (row.card.conversation_id, [v.job_id for v in row.card.versions])
        for row in await reports.whole_films(WholeFilmScope(), limit=20, after=None)
    ] == [(seed.c5, [film_in_c5]), *before_films]


async def test_unattached_and_dangling_masters_make_one_card_per_take(
    engine: AsyncEngine, reports: PgLibraryReports, seed: Seed
) -> None:
    t, tc, u, uc, ac, ghost = (uuid.uuid4() for _ in range(6))
    before_c1 = shape(await reports.groups_of(seed.c1))
    nora: dict[str, Any] = {"owner": seed.nora, "user_name": NORA}
    async with engine.begin() as conn:
        await plant_video(
            conn, t, None, owner=seed.lena, user_name=LENA, shot=None, created=200, finished=210
        )
        await plant_composite(conn, tc, ghost, **nora, base=t, created=230, finished=240)
        await plant_video(conn, u, ghost, **nora, shot=3, created=200, finished=205)
        await plant_composite(conn, uc, ghost, **nora, base=u, created=220, finished=221)
        await plant_composite(
            conn, ac, None, owner=seed.lena, user_name=LENA, base=seed.a, created=250, finished=251
        )

    rows = await reports.videos(Scope(), limit=20, after=None)
    assert [
        (row.video.id, row.video.conversation_id, row.video.face.job_id, row.video.user_name)
        for row in rows[:3]
    ] == [(seed.a, None, ac, NORA), (t, None, tc, LENA), (u, None, uc, NORA)]
    assert [row.video.version_count for row in rows[:3]] == [1, 2, 2]
    assert [row.video.id for row in rows[3:]] == [seed.c2, seed.c4, seed.c1, seed.h, seed.k]
    assert shape(await reports.groups_of(t)) == [(None, [t, tc])]
    assert shape(await reports.groups_of(u)) == [(3, [u, uc])]
    assert shape(await reports.groups_of(seed.a)) == [(1, [ac])]
    assert shape(await reports.groups_of(seed.c1)) == before_c1
    for outside in (tc, uc, ac, ghost):
        assert await reports.card_of(outside) is None
    assert await ids(reports, Scope(user_name=LENA)) == [t, seed.c2, seed.c4, seed.k]

    # 列表作者统计与逐页遍历对账（包含游离对话的视频）
    listed = Counter(
        row.video.user_name for row in await reports.videos(Scope(), limit=50, after=None)
    )
    assert dict((author.user_name, author.count) for author in await reports.authors()) == listed
    for scope in (
        Scope(),
        Scope(user_name=LENA),
        Scope(user_name=NORA),
        Scope(since=at(15), until=at(125)),
        Scope(orientation="portrait"),
        Scope(orientation="landscape", user_name=NORA),
        Scope(q="凉鞋"),
        Scope(q="凉鞋", since=at(100)),
    ):
        expected = await ids(reports, scope)
        walked: list[uuid.UUID] = []
        after: VideoCursor | None = None
        while page := await reports.videos(scope, limit=1, after=after):
            video = page[0].video
            walked.append(video.id)
            after = VideoCursor(at=video.face.finished_at, video_id=video.id)
        assert expected and walked == expected and await reports.count(scope) == len(expected)
