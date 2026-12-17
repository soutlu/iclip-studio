from __future__ import annotations

import json
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

from iclip_video.shot_prompt import ShotCut, ShotScript, format_shot_prompt
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from iclip.domains.generation.models import STATUS_COMPLETED, STATUS_FAILED, STATUS_SUBMITTED
from iclip.domains.generation.render import PROVIDER_NAME as RENDER_PROVIDER
from iclip.domains.generation.schemas import (
    KIND_VIDEO,
    KIND_WHOLE_FILM,
    OPERATION_COMPOSE,
    OPERATION_GENERATE,
    OPERATION_RENDER,
    request_to_payload,
)
from iclip.domains.library.models import Scope, VideoCursor, WholeFilmScope
from iclip.domains.library.reports_pg import PgLibraryReports
from iclip.domains.library.repository import ExportFilmCardRow
from iclip.domains.library.schemas import ShotGroupOut
from tests.helpers.generation import whole_film_request

BASE = datetime(2026, 9, 20, 10, 0, tzinfo=UTC)
NORA = "Nora.Ho"
LENA = "Lena.Song"
SARA = "Sara.Hong"

SHOT_ONE: dict[str, Any] = {
    "global_settings": "浅灰地面与白墙，干净留白。",
    "timeline": [
        {"timestamps": [0, 3], "prompt": "空地面停一拍。", "image_indexes": []},
        {"timestamps": [3, 7], "prompt": "踩入 @Image1 夹趾凉鞋。", "image_indexes": [1]},
    ],
}
SHOT_ONE_PROMPT = format_shot_prompt(
    ShotScript(
        global_settings=SHOT_ONE["global_settings"],
        timeline=tuple(
            ShotCut(
                timestamps=(cut["timestamps"][0], cut["timestamps"][1]),
                prompt=cut["prompt"],
                image_indexes=tuple(cut["image_indexes"]),
            )
            for cut in SHOT_ONE["timeline"]
        ),
    )
)
SHOT_ONE_CUTS = ["空地面停一拍。", "踩入 @Image1 夹趾凉鞋。"]
MARKER_PROMPT = (
    "浅灰地面与白墙。\n\n[0–4秒｜镜头1] 换成编织凉鞋 @Image1。\n[4–8秒｜镜头2] 向前迈一步。\n"
    "不要生成字幕，不要生成背景音乐。"
)


def at(minutes: float) -> datetime:
    return BASE + timedelta(minutes=minutes)


def url(name: str) -> str:
    return f"https://oss.example.test/{name}.mp4"


def shape(groups: Sequence[ShotGroupOut]) -> list[tuple[int | None, list[uuid.UUID]]]:
    return [(group.shot_index, [version.job_id for version in group.versions]) for group in groups]


async def ids(reports: PgLibraryReports, scope: Scope) -> list[uuid.UUID]:
    return [row.video.id for row in await reports.videos(scope, limit=20, after=None)]


async def export_films(
    reports: PgLibraryReports,
    scope: WholeFilmScope,
    *,
    limit: int = 20,
    after: VideoCursor | None = None,
) -> list[ExportFilmCardRow]:
    """只有导出卡时的成片列表；混进交付卡算失败。"""

    rows = await reports.whole_films(scope, limit=limit, after=after)
    exported = [row for row in rows if isinstance(row, ExportFilmCardRow)]
    assert len(exported) == len(rows)
    return exported


async def film_cards(
    reports: PgLibraryReports, scope: WholeFilmScope, *, limit: int = 20
) -> list[uuid.UUID]:
    return [row.card.id for row in await export_films(reports, scope, limit=limit)]


class Seed:
    def __init__(self) -> None:
        self.nora, self.lena = uuid.uuid4(), uuid.uuid4()
        self.c1, self.c2, self.c4, self.c5 = (uuid.uuid4() for _ in range(4))
        self.a, self.b, self.m, self.c, self.d, self.d2 = (uuid.uuid4() for _ in range(6))
        self.p, self.pc, self.q, self.e, self.e_edit = (uuid.uuid4() for _ in range(5))
        self.y, self.g, self.h, self.hc, self.k = (uuid.uuid4() for _ in range(5))

    async def plant(self, engine: AsyncEngine) -> None:
        async with engine.begin() as conn:
            for user_id, name in ((self.nora, NORA), (self.lena, LENA)):
                await conn.execute(
                    text(
                        "INSERT INTO iclip.users (id, username, email, hashed_password, is_active,"
                        " is_superuser, is_verified, display_name, avatar_url, roles,"
                        " direct_permissions, city, job_title, departments)"
                        " VALUES (:id, :name, :email, 'x', true, false, true, :name, '',"
                        " '[\"editor\"]'::jsonb, '[]'::jsonb, '', '', '[]'::jsonb)"
                    ),
                    {"id": user_id, "name": name, "email": f"{name}@example.test"},
                )
            await plant_conversation(
                conn, self.c1, owner=self.nora, title="春夏凉鞋合集", created=-60
            )
            await plant_conversation(conn, self.c2, owner=self.lena, title="滑板街拍", created=-60)
            await plant_conversation(
                conn,
                self.c4,
                owner=self.lena,
                title="凉鞋合集（分叉）",
                created=50,
                forked_from=self.c1,
            )
            await plant_conversation(
                conn, self.c5, owner=self.lena, title="空分叉", created=70, forked_from=self.c1
            )

            nora_c1: dict[str, Any] = {"owner": self.nora, "user_name": NORA}
            await plant_video(
                conn,
                self.a,
                self.c1,
                **nora_c1,
                shot=1,
                created=0,
                finished=5,
                url_name="a",
                request={"shot": SHOT_ONE, "prompt": SHOT_ONE_PROMPT},
            )
            await plant_video(
                conn,
                self.b,
                self.c1,
                **nora_c1,
                shot=1,
                created=60,
                finished=65,
                url_name="b",
                request={"prompt": MARKER_PROMPT},
            )
            await plant_composite(
                conn,
                self.m,
                self.c1,
                **nora_c1,
                base=self.a,
                created=90,
                finished=92,
                url_name="m",
                duration_ms=7040,
            )
            await plant_video(
                conn,
                self.c,
                self.c1,
                **nora_c1,
                shot=2,
                created=20,
                finished=None,
                url_name="c",
                status=STATUS_FAILED,
            )
            await plant_video(conn, self.d, self.c1, **nora_c1, shot=2, created=30, finished=50)
            await plant_video(conn, self.d2, self.c1, **nora_c1, shot=2, created=40, finished=45)
            await plant_video(conn, self.p, self.c1, **nora_c1, shot=None, created=10, finished=12)
            await plant_composite(
                conn, self.pc, self.c1, **nora_c1, base=self.p, created=79, finished=80
            )
            await plant_video(conn, self.q, self.c1, **nora_c1, shot=None, created=11, finished=13)

            await plant_video(
                conn,
                self.e,
                self.c2,
                owner=self.lena,
                user_name=LENA,
                shot=1,
                created=40,
                finished=130,
                request={"prompt": "滑板 100% 落地。"},
            )
            await plant_edit(
                conn, self.e_edit, self.c2, owner=self.lena, base=self.e, created=131, finished=132
            )

            await plant_composite(
                conn,
                self.y,
                self.c4,
                owner=self.lena,
                user_name=SARA,
                base=self.a,
                created=100,
                finished=101,
                url_name="y",
                duration_ms=6500,
            )
            await plant_video(
                conn,
                self.g,
                self.c4,
                owner=self.lena,
                user_name=LENA,
                shot=1,
                created=110,
                finished=120,
            )

            await plant_video(
                conn,
                self.h,
                None,
                owner=self.nora,
                user_name=SARA,
                shot=None,
                created=10,
                finished=14,
                request={"prompt": "一条横版的纯文本描述。", "aspect_ratio": "16:9"},
            )
            await plant_composite(
                conn,
                self.hc,
                None,
                owner=self.nora,
                user_name=SARA,
                base=self.h,
                created=40,
                finished=42,
            )
            await plant_video(
                conn,
                self.k,
                None,
                owner=self.lena,
                user_name=LENA,
                shot=None,
                created=15,
                finished=16,
            )


class Films:
    def __init__(self) -> None:
        self.w0, self.w1, self.w2, self.w4, self.w5 = (uuid.uuid4() for _ in range(5))
        self.failed, self.running, self.dangling = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    async def plant(self, engine: AsyncEngine, seed: Seed) -> None:
        async with engine.begin() as conn:
            await plant_whole_film(
                conn, self.w0, seed.c1, owner=seed.nora, finished=45, sources=[seed.a]
            )
            await plant_whole_film(
                conn, self.w1, seed.c1, owner=seed.nora, finished=200, sources=[seed.a, seed.d]
            )
            await plant_whole_film(
                conn,
                self.w2,
                seed.c1,
                owner=seed.lena,
                finished=300,
                sources=[seed.d, seed.a, seed.b],
            )
            await plant_whole_film(
                conn,
                self.failed,
                seed.c1,
                owner=seed.nora,
                finished=400,
                sources=[seed.a],
                status=STATUS_FAILED,
            )
            await plant_whole_film(
                conn,
                self.running,
                seed.c1,
                owner=seed.nora,
                finished=None,
                sources=[seed.a],
                status=STATUS_SUBMITTED,
            )
            await plant_whole_film(
                conn, self.w4, seed.c4, owner=seed.lena, finished=250, sources=[seed.g]
            )
            await plant_whole_film(conn, self.w5, seed.c2, owner=seed.lena, finished=150)
            await plant_whole_film(
                conn, self.dangling, uuid.uuid4(), owner=seed.lena, finished=500, sources=[seed.k]
            )


async def plant_conversation(
    conn: AsyncConnection,
    conversation_id: uuid.UUID,
    *,
    owner: uuid.UUID,
    title: str,
    created: float,
    forked_from: uuid.UUID | None = None,
) -> None:
    await conn.execute(
        text(
            "INSERT INTO iclip.conversations (id, owner_user_id, agent_id, title, created_at,"
            " updated_at, forked_from, fork_turn)"
            " VALUES (:id, :owner, 'storyboard', :title, :at, :at, :forked_from, :fork_turn)"
        ),
        {
            "id": conversation_id,
            "owner": owner,
            "title": title,
            "at": at(created),
            "forked_from": forked_from,
            "fork_turn": 1 if forked_from else None,
        },
    )


async def plant_video(
    conn: AsyncConnection,
    video_id: uuid.UUID,
    conversation_id: uuid.UUID | None,
    *,
    owner: uuid.UUID,
    user_name: str,
    shot: int | None,
    created: float,
    finished: float | None,
    url_name: str | None = None,
    status: str = STATUS_COMPLETED,
    request: dict[str, Any] | None = None,
    operation: str = OPERATION_GENERATE,
) -> None:
    name = url_name or str(video_id)
    body: dict[str, Any] = {
        "model": "vendor-b-seedance-2-5",
        "prompt": "占位正文。",
        "user_name": user_name,
        "aspect_ratio": "9:16",
        "seconds": 10,
        "reference_image_urls": ["https://oss.example.test/frame-1.jpg"],
        **(request or {}),
    }
    await conn.execute(
        text(
            "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, kind,"
            " operation, provider, request, status, shot_index, output, created_at,"
            " finished_at)"
            " VALUES (:id, :owner, :conversation_id, :kind, :operation, 'test',"
            " CAST(:request AS jsonb), :status, :shot, CAST(:output AS jsonb), :created_at,"
            " :finished_at)"
        ),
        {
            "id": video_id,
            "owner": owner,
            "conversation_id": conversation_id,
            "kind": KIND_VIDEO,
            "operation": operation,
            "request": json.dumps(body),
            "status": status,
            "shot": shot,
            "output": json.dumps({"url": url(name), "watermark_url": url(f"{name}-wm")})
            if status == STATUS_COMPLETED
            else None,
            "created_at": at(created),
            "finished_at": None if finished is None else at(finished),
        },
    )


async def plant_edit(
    conn: AsyncConnection,
    edit_id: uuid.UUID,
    conversation_id: uuid.UUID | None,
    *,
    owner: uuid.UUID,
    base: uuid.UUID,
    created: float,
    finished: float,
) -> None:
    await conn.execute(
        text(
            "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, kind,"
            " operation, provider, request, status, shot_index, source_job_id, root_job_id,"
            " output, created_at, finished_at)"
            " SELECT :id, :owner, CAST(:conversation_id AS uuid), :kind, :operation, 'test',"
            " CAST(:request AS jsonb), :status, shot_index, id, COALESCE(root_job_id, id),"
            " CAST(:output AS jsonb), :created_at, :finished_at"
            " FROM iclip.generation_jobs WHERE id = :base"
        ),
        {
            "id": edit_id,
            "owner": owner,
            "conversation_id": conversation_id,
            "kind": KIND_VIDEO,
            "operation": OPERATION_GENERATE,
            "request": json.dumps(
                {
                    "model": "vendor-b-seedance-2-5",
                    "prompt": "改一段。",
                    "range_start_ms": 1000,
                    "range_end_ms": 4000,
                }
            ),
            "status": STATUS_COMPLETED,
            "base": base,
            "output": json.dumps({"url": url(f"{edit_id}-edit")}),
            "created_at": at(created),
            "finished_at": at(finished),
        },
    )


async def plant_composite(
    conn: AsyncConnection,
    composite_id: uuid.UUID,
    conversation_id: uuid.UUID | None,
    *,
    owner: uuid.UUID,
    user_name: str,
    base: uuid.UUID,
    created: float,
    finished: float,
    url_name: str | None = None,
    duration_ms: int | None = None,
) -> None:
    edit_id = uuid.uuid4()
    await plant_edit(
        conn,
        edit_id,
        conversation_id,
        owner=owner,
        base=base,
        created=created - 2,
        finished=created - 1,
    )
    await conn.execute(
        text(
            "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, kind,"
            " operation, provider, request, status, shot_index, source_job_id, root_job_id,"
            " output, created_at, finished_at)"
            " SELECT :id, :owner, CAST(:conversation_id AS uuid), :kind, :operation, 'local',"
            " CAST(:request AS jsonb), :status, shot_index, id, COALESCE(root_job_id, id),"
            " CAST(:output AS jsonb), :created_at, :finished_at"
            " FROM iclip.generation_jobs WHERE id = :base"
        ),
        {
            "id": composite_id,
            "owner": owner,
            "conversation_id": conversation_id,
            "kind": KIND_VIDEO,
            "operation": OPERATION_COMPOSE,
            "request": json.dumps(
                {
                    "segments": [
                        {
                            "sourceJobId": str(edit_id),
                            "url": url(f"{edit_id}-edit"),
                            "start": 0,
                            "end": 3,
                        }
                    ],
                    "userName": user_name,
                }
            ),
            "status": STATUS_COMPLETED,
            "base": base,
            "output": json.dumps(
                {"url": url(url_name or str(composite_id))}
                | ({} if duration_ms is None else {"duration_ms": duration_ms})
            ),
            "created_at": at(created),
            "finished_at": at(finished),
        },
    )


async def plant_whole_film(
    conn: AsyncConnection,
    film_id: uuid.UUID,
    conversation_id: uuid.UUID,
    *,
    owner: uuid.UUID,
    finished: float | None,
    sources: Sequence[uuid.UUID] = (),
    status: str = STATUS_COMPLETED,
) -> None:
    completed = status == STATUS_COMPLETED
    await conn.execute(
        text(
            "INSERT INTO iclip.generation_jobs (id, owner_user_id, conversation_id, kind,"
            " operation, provider, request, status, output, created_at, finished_at)"
            " VALUES (:id, :owner, :conversation, :kind, :operation, :provider,"
            " CAST(:request AS jsonb), :status, CAST(:output AS jsonb), :created_at, :at)"
        ),
        {
            "id": film_id,
            "owner": owner,
            "conversation": conversation_id,
            "kind": KIND_WHOLE_FILM,
            "operation": OPERATION_RENDER,
            "provider": RENDER_PROVIDER,
            "request": json.dumps(request_to_payload(whole_film_request(*sources))),
            "status": status,
            "output": json.dumps({"url": url(f"film-{film_id}")}) if completed else None,
            "created_at": at((finished or 600) - 1),
            "at": None if finished is None else at(finished),
        },
    )


__all__ = [
    "BASE",
    "LENA",
    "MARKER_PROMPT",
    "NORA",
    "SARA",
    "SHOT_ONE",
    "SHOT_ONE_CUTS",
    "SHOT_ONE_PROMPT",
    "Films",
    "Seed",
    "at",
    "export_films",
    "film_cards",
    "ids",
    "plant_composite",
    "plant_conversation",
    "plant_edit",
    "plant_video",
    "plant_whole_film",
    "shape",
    "url",
]
