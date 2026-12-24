from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Query, Request

from iclip.common.time import UtcDatetime
from iclip.domains.identity.public import Principal, require_permission, sent_by_program
from iclip.domains.library.models import Orientation
from iclip.domains.library.schemas import (
    HitCasesOut,
    LibraryAuthorsOut,
    LibraryVideoDetailOut,
    LibraryVideosOut,
    WholeFilmsOut,
)
from iclip.domains.library.service import LibraryService, ProgramTook
from iclip.platform.paging import DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT


def create_library_router(service: LibraryService, *, program_took: ProgramTook) -> APIRouter:
    router = APIRouter(prefix="/library", tags=["library"])

    @router.get("/videos", response_model=LibraryVideosOut)
    async def videos(
        principal: Annotated[Principal, require_permission("generation:read")],
        user_name: Annotated[str | None, Query(alias="userName", max_length=150)] = None,
        since: UtcDatetime | None = None,
        until: UtcDatetime | None = None,
        orientation: Orientation | None = None,
        q: Annotated[str | None, Query(max_length=100)] = None,
        limit: Annotated[int, Query(ge=1, le=MAX_LIST_LIMIT)] = DEFAULT_LIST_LIMIT,
        cursor: str | None = None,
    ) -> LibraryVideosOut:
        """全站的素材片，一段对话一张卡，卡面素材片完成得晚的排前面。

        ``userName`` 筛卡的作者（对话属主）；时间窗 ``[since, until)`` 作用在卡面素材片的完成时刻上；
        ``q`` 按字面包含匹配卡面素材片对应那条出片的正文与对话标题。``total`` 只在第一页给。
        来源对话人人拿得到，``canOpenConversation`` 说这位读者打不打得开。
        """

        return await service.videos(
            principal,
            user_name=user_name,
            since=since,
            until=until,
            orientation=orientation,
            q=q,
            limit=limit,
            cursor=cursor,
        )

    @router.get("/videos/{video_id}", response_model=LibraryVideoDetailOut)
    async def video(
        request: Request,
        principal: Annotated[Principal, require_permission("generation:read")],
        video_id: uuid.UUID,
    ) -> LibraryVideoDetailOut:
        """一张卡：卡片本身与按镜头组分好的全部版本，含继承来的。

        ``video_id`` 是卡 id（对话 id，不挂对话的卡是出片 id），别的 id 一律 ``404``；
        对话删了照常返回。
        """

        found = await service.video(principal, video_id)
        if sent_by_program(request.headers):
            await program_took(
                principal,
                [version.job_id for group in found.groups for version in group.versions],
            )
        return found

    @router.get("/authors", response_model=LibraryAuthorsOut)
    async def authors(
        _: Annotated[Principal, require_permission("generation:read")],
    ) -> LibraryAuthorsOut:
        """素材卡的作者与各自的卡数，多的排前面、同数按名字，不受筛选影响；给按人筛选用。"""

        return await service.authors()

    @router.get("/whole-films/authors", response_model=LibraryAuthorsOut)
    async def whole_film_authors(
        _: Annotated[Principal, require_permission("generation:read")],
    ) -> LibraryAuthorsOut:
        """成片的交付人与各自的条数，多的排前面、同数按名字，不受筛选影响；给按人筛选用。"""

        return await service.whole_film_authors()

    @router.get("/whole-films", response_model=WholeFilmsOut)
    async def whole_films(
        _: Annotated[Principal, require_permission("generation:read")],
        user_name: Annotated[str | None, Query(alias="userName", max_length=150)] = None,
        since: UtcDatetime | None = None,
        until: UtcDatetime | None = None,
        q: Annotated[str | None, Query(max_length=100)] = None,
        limit: Annotated[int, Query(ge=1, le=MAX_LIST_LIMIT)] = DEFAULT_LIST_LIMIT,
        cursor: str | None = None,
    ) -> WholeFilmsOut:
        """全站的成片，交付得晚的排前面。

        一张需求单一条，取最后验收通过且带视频的那一版，不看需求单当前状态；没有这样的版本就没有这一条。
        ``userName`` 筛交付人；时间窗 ``[since, until)`` 作用在交付时刻上；``q`` 按字面包含匹配需求单标题与
        文件名。``total`` 只在第一页给。
        """

        return await service.whole_films(
            user_name=user_name,
            since=since,
            until=until,
            q=q,
            limit=limit,
            cursor=cursor,
        )

    @router.get("/hit-cases", response_model=HitCasesOut)
    async def hit_cases(
        _: Annotated[Principal, require_permission("generation:read")],
        user_name: Annotated[str | None, Query(alias="userName", max_length=150)] = None,
        since: UtcDatetime | None = None,
        until: UtcDatetime | None = None,
        q: Annotated[str | None, Query(max_length=100)] = None,
    ) -> HitCasesOut:
        """爆款素材：播放数据达标的成片，按当前数据自动收录，一次全部返回。

        播放达到账号平时的 5 倍且不低于 1 万即达标；账号此前的视频太少、算不出倍数的，播放要达到 10 万。
        账号平时是同一频道在它之前发布的最近 20 条的播放中位数，满 10 条才算。倍数高的排前面，没有倍数的
        排在后面，再按播放从高到低。筛选条件同成片。
        """

        return await service.hit_cases(user_name=user_name, since=since, until=until, q=q)

    @router.get("/hit-cases/authors", response_model=LibraryAuthorsOut)
    async def hit_case_authors(
        _: Annotated[Principal, require_permission("generation:read")],
    ) -> LibraryAuthorsOut:
        """爆款素材的交付人与各自的条数，多的排前面、同数按名字，不受筛选影响；给按人筛选用。"""

        return await service.hit_case_authors()

    return router


__all__ = ["create_library_router"]
