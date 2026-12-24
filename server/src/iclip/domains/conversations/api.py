from __future__ import annotations

import uuid
from collections.abc import Generator, Mapping, Sequence
from contextlib import contextmanager
from typing import Annotated, Final

from fastapi import APIRouter, HTTPException, Path, Query, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse

from iclip.common.time import UtcDatetime
from iclip.domains.conversations.final_cut_project import (
    FINAL_CUT_PREVIEW_PREFIX,
    FinalCutProject,
    PreviewRedirect,
)
from iclip.domains.conversations.final_cut_translation import FinalCutTranslationFailed
from iclip.domains.conversations.models import Conversation, ConversationActivity
from iclip.domains.conversations.schemas import (
    MAX_AGENT_ID_CHARS,
    AgentPreviewIn,
    AgentPreviewOut,
    ConversationAgentOut,
    ConversationAgentsOut,
    ConversationCollectionIn,
    ConversationCompletionIn,
    ConversationEnvelope,
    ConversationFileContentOut,
    ConversationFileEnvelope,
    ConversationFileOut,
    ConversationFilesOut,
    ConversationFileWriteIn,
    ConversationForkIn,
    ConversationIn,
    ConversationOut,
    ConversationPageOut,
    ConversationRename,
    ConversationsAuditOut,
    ConversationsPageOut,
    ConversationTaskIn,
    ConversationVideoProgressOut,
    FilmAspectRatioIn,
    FilmImageChoiceIn,
    FilmImageGenerationIn,
    FilmJobOut,
    FilmTextEditsIn,
    FilmVideoGenerationIn,
    FilmViewEnvelope,
    SidebarCollectionOut,
    SidebarOut,
    agent_preview_out,
    audit_item_out,
    conversation_out,
    film_image_prompt,
    film_text_edits,
    film_view_out,
)
from iclip.domains.conversations.service import (
    ConversationPage,
    ConversationService,
    DeletedFilter,
    FinalCutRenderUnavailable,
    ListAgents,
    ListState,
    ProgramTook,
)
from iclip.domains.conversations.whole_film_schemas import (
    FinalCutFileCreatedOut,
    FinalCutFileIn,
    FinalCutPreviewHostOut,
    FinalCutPreviewOut,
    FinalCutTranslationErrorOut,
    FinalCutTranslationsIn,
    FinalCutTranslationsOut,
    WholeFilmExportIn,
    WholeFilmExportLatestOut,
    WholeFilmExportStartedOut,
    final_cut_translations_out,
    whole_film_export_out,
)
from iclip.domains.identity.public import (
    AGENT_MANAGE_PERMISSION,
    MANAGE_PERMISSION,
    ActAs,
    Principal,
    require_permission,
    sent_by_program,
)
from iclip.platform.paging import DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT


@contextmanager
def _render_unavailable_as_502() -> Generator[None]:
    try:
        yield
    except FinalCutRenderUnavailable as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


def create_conversations_router(
    service: ConversationService, *, agents: ListAgents, act_as: ActAs, program_took: ProgramTook
) -> APIRouter:
    router = APIRouter(prefix="/conversations", tags=["conversations"])

    async def _out(conversation: Conversation) -> ConversationOut:
        activities = await service.activities([conversation.id])
        return conversation_out(conversation, activities[conversation.id])

    async def _outs(items: Sequence[Conversation]) -> list[ConversationOut]:
        activities = await service.activities([item.id for item in items])
        return [conversation_out(item, activities[item.id]) for item in items]

    def _page_out_with(
        page: ConversationPage, activities: Mapping[uuid.UUID, ConversationActivity]
    ) -> ConversationPageOut:
        return ConversationPageOut(
            items=[conversation_out(item, activities[item.id]) for item in page.items],
            next_cursor=page.next_cursor,
        )

    async def _page_out(page: ConversationPage) -> ConversationPageOut:
        return _page_out_with(page, await service.activities([item.id for item in page.items]))

    @router.get("/agents", response_model=ConversationAgentsOut)
    async def list_agents(
        _: Annotated[Principal, require_permission("agent:run")],
    ) -> ConversationAgentsOut:
        """首页能选的顶层 Agent：分类与本后端在运行时的应用配置相同（不填即默认类）、已上架、在用、发布过，
        按配置里的先后；第一个是默认项。"""

        directory = await agents()
        return ConversationAgentsOut(
            items=[ConversationAgentOut(id=entry.id, name=entry.name) for entry in directory.items],
            default=directory.default,
        )

    @router.post("", response_model=ConversationEnvelope, status_code=201)
    async def create_conversation(
        body: ConversationIn,
        principal: Annotated[Principal, require_permission("agent:run")],
        response: Response,
    ) -> ConversationEnvelope:
        """开一段对话。带 ``id`` 重发时不新建，答复已有那一段并把状态码降为 200。

        带 ``sameAs`` 是做同款：调用者没有 ``generation:read``、或 ``sameAs`` 不是挂着对话的
        资料库卡是 404，源没有工程文件或分镜文件是 422。

        新对话固定在 agent 此刻的当前版本上：没有这个 agent 或它没上架是 422，已归档或还没发布过
        是 409。
        """

        principal = await act_as(principal, body.user_name)
        conversation, created = await service.create(
            principal,
            agent_id=body.agent_id,
            conversation_id=body.id,
            title=body.title,
            task_id=body.task_id,
            collection_id=body.collection_id,
            same_as=body.same_as,
        )
        if not created:
            response.status_code = 200
        return ConversationEnvelope(conversation=await _out(conversation))

    @router.post("/{conversation_id}:fork", response_model=ConversationEnvelope, status_code=201)
    async def fork_conversation(
        conversation_id: uuid.UUID,
        body: ConversationForkIn,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> ConversationEnvelope:
        """从看得见的某段对话的第 ``turn`` 轮分叉出一段自己的对话，源对话不变。

        源看不见是 404，正在跑是 409，轮号越界是 422。副本的 id 由服务端铸。副本沿用源对话固定的
        agent 版本；换了 ``agentId`` 时按开新对话的规矩固定那个 agent 的当前版本。
        """

        conversation = await service.fork(
            principal,
            conversation_id,
            turn=body.turn,
            title=body.title,
            agent_id=body.agent_id,
            collection_id=body.collection_id,
        )
        return ConversationEnvelope(conversation=await _out(conversation))

    @router.get("", response_model=SidebarOut)
    async def read_sidebar(
        principal: Annotated[Principal, require_permission("agent:read")],
        state: ListState = "all",
    ) -> SidebarOut:
        """侧栏拓扑：我的合集（各带最近几段对话）加上没归类的对话。

        一次返回而不是「先列合集再按合集列对话」：侧栏是一屏里的一个整体，分两次查
        会让两半在不同时刻的库状态上拼出来。

        ``state`` 四值：``open`` / ``done`` 看属主标没标收尾，``running`` 是此刻在跑，
        ``all`` 不筛；两个数字按同一个筛选算。
        """

        view = await service.sidebar(principal, state=state)
        return SidebarOut(
            collections=[
                SidebarCollectionOut(
                    id=group.collection.id,
                    name=group.collection.name,
                    updated_at=group.collection.updated_at,
                    conversation_count=group.total,
                    page=_page_out_with(group.page, view.activities),
                )
                for group in view.groups
            ],
            ungrouped_count=view.ungrouped_total,
            ungrouped=_page_out_with(view.ungrouped, view.activities),
        )

    @router.get("/ungrouped", response_model=ConversationPageOut)
    async def list_ungrouped(
        principal: Annotated[Principal, require_permission("agent:read")],
        cursor: str | None = None,
        state: ListState = "all",
    ) -> ConversationPageOut:
        """侧栏「任务」区往下滑：接着上一页给。``cursor`` 原样回传响应里的 ``nextCursor``。"""

        return await _page_out(await service.ungrouped(principal, cursor=cursor, state=state))

    @router.get("/by-collection/{collection_id}", response_model=ConversationPageOut)
    async def list_collection_conversations(
        collection_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("agent:read")],
        cursor: str | None = None,
        state: ListState = "all",
    ) -> ConversationPageOut:
        """某个合集里的对话，翻页口径同上。

        不存在的合集、别人的合集，都给一页空的——与「这个合集是空的」同一个结果。
        """

        return await _page_out(
            await service.in_collection(principal, collection_id, cursor=cursor, state=state)
        )

    @router.get("/search", response_model=ConversationsPageOut)
    async def search_conversations(
        principal: Annotated[Principal, require_permission("agent:read")],
        limit: Annotated[int, Query(ge=1, le=MAX_LIST_LIMIT)] = DEFAULT_LIST_LIMIT,
        q: Annotated[str | None, Query(max_length=200)] = None,
    ) -> ConversationsPageOut:
        """按标题搜自己的对话，最近建的排前面。筛选在库里做，搜得到全部历史。"""

        found = await service.search(principal, limit=limit, title_query=q)
        return ConversationsPageOut(items=await _outs(found))

    @router.get("/audit", response_model=ConversationsAuditOut)
    async def audit_conversations(
        _: Annotated[Principal, require_permission("agent:read", MANAGE_PERMISSION)],
        owner_user_id: Annotated[uuid.UUID | None, Query(alias="ownerUserId")] = None,
        task_id: Annotated[uuid.UUID | None, Query(alias="taskId")] = None,
        since: UtcDatetime | None = None,
        until: UtcDatetime | None = None,
        state: ListState = "all",
        deleted: DeletedFilter = "live",
        limit: Annotated[int, Query(ge=1, le=MAX_LIST_LIMIT)] = DEFAULT_LIST_LIMIT,
        cursor: str | None = None,
    ) -> ConversationsAuditOut:
        """治理者查全平台的对话：按人、按单、按时间段、按状态、按删没删筛，最近建的排前面。

        时间窗 ``[since, until)`` 左闭右开，作用在建立时刻上，与排序同一列——
        同页报表按各指标自己的事件时刻分期，两边不是同一批对话；
        ``state`` 的四值与侧栏同一口径；``deleted`` 缺省只看活着的，``deleted`` 只看属主删掉的，
        ``all`` 都看。``total`` 与 ``runningTotal`` 是真总数，不随翻页变。
        """

        page = await service.audit(
            owner_user_id=owner_user_id,
            task_id=task_id,
            since=since,
            until=until,
            state=state,
            deleted=deleted,
            limit=limit,
            cursor=cursor,
        )
        activities = await service.activities([item.id for item in page.items])
        return ConversationsAuditOut(
            items=[
                audit_item_out(item, activities[item.id], page.latest_master_urls.get(item.id))
                for item in page.items
            ],
            next_cursor=page.next_cursor,
            total=page.total,
            running_total=page.running_total,
        )

    @router.get("/video-progress", response_model=ConversationVideoProgressOut)
    async def read_video_progress(
        principal: Annotated[Principal, require_permission("agent:read")],
    ) -> ConversationVideoProgressOut:
        """还有视频记录没跑完的对话各到哪一步；没列出的就是没有。

        出片、编辑段与合成都算，至少一条已离开排队就是 ``running``；字幕、音频、成片与超分记录不算。
        范围按记录的属主：普通用户只看自己的，治理者与替人办事的钥匙看全平台。收到本对话的视频帧
        就重拉这一份。"""

        return ConversationVideoProgressOut(
            conversations=dict(await service.video_progress(principal))
        )

    @router.get("/by-task/{task_id}", response_model=ConversationsPageOut)
    async def list_task_attempts(
        task_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("agent:read")],
    ) -> ConversationsPageOut:
        """列出自己在这张需求单下的尝试，最后一次排在最前。

        路径写成 ``/conversations/by-task/{id}`` 而不是 ``/tasks/{id}/conversations``：
        这是对话这一侧的查询，只看得到自己的那几段——挂在需求单下面会让人以为看到的是
        全部。查别人的走 ``/conversations/audit?taskId=``。
        """

        found = await service.list_for_task(principal, task_id)
        return ConversationsPageOut(items=await _outs(found))

    @router.get("/{conversation_id}/workspace/files", response_model=ConversationFilesOut)
    async def list_conversation_files(
        conversation_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("agent:read")],
    ) -> ConversationFilesOut:
        found = await service.files(principal, conversation_id)
        return ConversationFilesOut(
            files=[
                ConversationFileOut(
                    path=entry.path,
                    size_bytes=entry.size_bytes,
                    version=entry.version,
                    updated_at=entry.updated_at,
                )
                for entry in found
            ]
        )

    @router.get("/{conversation_id}/workspace/file", response_model=ConversationFileEnvelope)
    async def read_conversation_file(
        conversation_id: uuid.UUID,
        path: Annotated[str, Query(min_length=1)],
        principal: Annotated[Principal, require_permission("agent:read")],
    ) -> ConversationFileEnvelope:
        """路径放在查询串里而不是路径段里：文件路径自己就带 ``/``。"""

        found = await service.file(principal, conversation_id, path=path)
        return ConversationFileEnvelope(
            file=ConversationFileContentOut(
                path=found.path, content=found.content, version=found.version
            )
        )

    @router.put("/{conversation_id}/workspace/file", response_model=ConversationFileEnvelope)
    async def write_conversation_file(
        conversation_id: uuid.UUID,
        body: ConversationFileWriteIn,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> ConversationFileEnvelope:
        """整份覆盖一个工作区文件。路径在体里，与读那一侧的查询串是同一个字符串。

        版本对不上 409，文件本身不合它那条路径的规矩 422（消息原样给出来），不是属主 403。
        """

        principal = await act_as(principal, body.user_name)
        written = await service.write_file(
            principal,
            conversation_id,
            path=body.path,
            content=body.content,
            expected_version=body.expected_version,
        )
        return ConversationFileEnvelope(
            file=ConversationFileContentOut(
                path=written.path, content=written.content, version=written.version
            )
        )

    @router.get("/{conversation_id}/film", response_model=FilmViewEnvelope)
    async def read_conversation_film(
        conversation_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("agent:read")],
    ) -> FilmViewEnvelope:
        """AI 导演的工程读成制作页：按视频请求分组，带图、全局设定与镜头。没有工程文件 404。"""

        return film_view_out(await service.film(principal, conversation_id))

    @router.patch("/{conversation_id}/film/text", response_model=FilmViewEnvelope)
    async def edit_conversation_film_text(
        conversation_id: uuid.UUID,
        body: FilmTextEditsIn,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> FilmViewEnvelope:
        """改几段字，答复改完的制作页。版本对不上 409，改完分镜不合规矩 422。"""

        view = await service.edit_film_text(
            principal, conversation_id, film_text_edits(body), film_version=body.film_version
        )
        return film_view_out(view)

    @router.put("/{conversation_id}/film/image", response_model=FilmViewEnvelope)
    async def choose_conversation_film_image(
        conversation_id: uuid.UUID,
        body: FilmImageChoiceIn,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> FilmViewEnvelope:
        """给一张图换地址，答复换完的制作页。地址不是这段对话的图、也不是自己上传的 422。"""

        view = await service.choose_film_image(
            principal,
            conversation_id,
            node=body.node,
            url=body.url,
            film_version=body.film_version,
            run_version=body.run_version,
        )
        return film_view_out(view)

    @router.put("/{conversation_id}/film/aspect-ratio", response_model=FilmViewEnvelope)
    async def set_conversation_film_aspect_ratio(
        conversation_id: uuid.UUID,
        body: FilmAspectRatioIn,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> FilmViewEnvelope:
        """改整份工程的画幅（所有视频与机位图），答复改完的制作页；本来就是它时不写文件。
        版本对不上 409，画幅不在视频的档位里 422。"""

        view = await service.set_film_aspect_ratio(
            principal,
            conversation_id,
            aspect_ratio=body.aspect_ratio,
            film_version=body.film_version,
        )
        return film_view_out(view)

    @router.post(
        "/{conversation_id}/film/image-generations", response_model=FilmJobOut, status_code=202
    )
    async def generate_conversation_film_image(
        conversation_id: uuid.UUID,
        body: FilmImageGenerationIn,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> FilmJobOut:
        """按描述给一张图出一张新的。新的出来只多一个版本，不自动用上，要人选用。"""

        job_id = await service.generate_film_image(
            principal,
            conversation_id,
            node=body.node,
            prompt=film_image_prompt(body),
            film_version=body.film_version,
            run_version=body.run_version,
        )
        return FilmJobOut(job_id=job_id)

    @router.post(
        "/{conversation_id}/film/video-generations", response_model=FilmJobOut, status_code=202
    )
    async def generate_conversation_film_video(
        conversation_id: uuid.UUID,
        body: FilmVideoGenerationIn,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> FilmJobOut:
        """为指定镜头组发起出片：按工程文件拼装镜头组与参考图，镜号取自组号。``draft`` 为 ``true`` 时生成样片，
        完成后可通过 ``POST /generations/video-draft-completions`` 转为 1080p。"""

        job_id = await service.generate_film_video(
            principal,
            conversation_id,
            video=body.video,
            model=body.model,
            resolution=body.resolution,
            generate_audio=body.generate_audio,
            draft=body.draft,
            film_version=body.film_version,
            run_version=body.run_version,
        )
        return FilmJobOut(job_id=job_id)

    @router.post(
        "/{conversation_id}/whole-film/exports",
        response_model=WholeFilmExportStartedOut,
        status_code=202,
    )
    async def export_whole_film(
        conversation_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("agent:run")],
        body: WholeFilmExportIn | None = None,
    ) -> WholeFilmExportStartedOut:
        """按 final-cut 工程发起成片导出：创建成片生成记录并入队，返回导出 ID。仅对话属主可操作；
        缺少主文件 ``final-cut/index.html``、目标语言缺少值表 ``final-cut/locales/<语言>.json`` 或成片导出未启用时，
        均返回 422。省略请求体或 ``locale`` 为 ``null`` 时导出原文版本；``resolution`` 指定导出分辨率档位，
        省略或为 ``null`` 时按画面尺寸导出，原样记录并转发给渲染服务，由渲染服务校验当前画面是否支持该档位。
        主文件中的素材按地址匹配来源并记入导出记录，未命中项跳过且不拒绝：``<video>`` 匹配生成记录；
        ``<audio>`` 依次匹配本对话（含分叉继承）的生成记录、本对话（含分叉继承）的上传记录及参考音频库。
        实际渲染以提交至渲染服务时刻的工作区工程为准。"""

        export_id = await service.export_whole_film(
            principal,
            conversation_id,
            locale=None if body is None else body.locale,
            resolution=None if body is None else body.resolution,
        )
        return WholeFilmExportStartedOut(export_id=export_id)

    @router.get(
        "/{conversation_id}/whole-film/exports/latest", response_model=WholeFilmExportLatestOut
    )
    async def latest_whole_film_export(
        conversation_id: uuid.UUID,
        request: Request,
        principal: Annotated[Principal, require_permission("agent:read")],
    ) -> WholeFilmExportLatestOut:
        """这段对话最新的一次导出走到哪一步，``done`` 时带成片的地址；还没导出过 ``export`` 为
        null。只有属主能看。"""

        found = await service.latest_whole_film_export(principal, conversation_id)
        if (
            found is not None
            and found.download_url is not None
            and sent_by_program(request.headers)
        ):
            await program_took(principal, [found.id])
        return WholeFilmExportLatestOut(
            export=None if found is None else whole_film_export_out(found)
        )

    @router.delete("/{conversation_id}/whole-film/exports/{export_id}", status_code=204)
    async def cancel_whole_film_export(
        conversation_id: uuid.UUID,
        export_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> Response:
        """取消排队中或渲染中的导出；已结束的也答 204、不改状态。只有属主能取消；不是这段对话的
        导出 404；正在交给渲染服务 409，稍后再取消；渲染服务不可用 502。"""

        with _render_unavailable_as_502():
            await service.cancel_whole_film_export(principal, conversation_id, export_id)
        return Response(status_code=204)

    @router.patch("/{conversation_id}", response_model=ConversationEnvelope)
    async def rename_conversation(
        conversation_id: uuid.UUID,
        body: ConversationRename,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> ConversationEnvelope:
        conversation = await service.rename(principal, conversation_id, title=body.title)
        return ConversationEnvelope(conversation=await _out(conversation))

    @router.put("/{conversation_id}/collection", response_model=ConversationEnvelope)
    async def set_conversation_collection(
        conversation_id: uuid.UUID,
        body: ConversationCollectionIn,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> ConversationEnvelope:
        conversation = await service.set_collection(
            principal, conversation_id, collection_id=body.collection_id
        )
        return ConversationEnvelope(conversation=await _out(conversation))

    @router.put("/{conversation_id}/task", response_model=ConversationEnvelope)
    async def set_conversation_task(
        conversation_id: uuid.UUID,
        body: ConversationTaskIn,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> ConversationEnvelope:
        conversation = await service.set_task(principal, conversation_id, task_id=body.task_id)
        return ConversationEnvelope(conversation=await _out(conversation))

    @router.put("/{conversation_id}/completion", response_model=ConversationEnvelope)
    async def set_conversation_completion(
        conversation_id: uuid.UUID,
        body: ConversationCompletionIn,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> ConversationEnvelope:
        """属主标记这段对话收尾了，或取消标记。机器不会自己标。"""

        conversation = await service.set_completed(
            principal, conversation_id, completed=body.completed
        )
        return ConversationEnvelope(conversation=await _out(conversation))

    @router.delete("/{conversation_id}", status_code=204)
    async def delete_conversation(
        conversation_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> Response:
        await service.delete(principal, conversation_id)
        return Response(status_code=204)

    @router.get("/{conversation_id}", response_model=ConversationEnvelope)
    async def read_conversation(
        conversation_id: uuid.UUID,
        principal: Annotated[Principal, require_permission("agent:read")],
    ) -> ConversationEnvelope:
        """读一段对话的整行，给列表在轮次状态变化后单独刷新这一行（照 Kimi 按 id 取会话）。

        可见范围同其他读路径：治理者读得到所有人的对话，含属主删掉的墓碑；其余人只见自己活着的，
        看不见与不存在一样是 404。"""

        conversation = await service.get(principal, conversation_id)
        return ConversationEnvelope(conversation=await _out(conversation))

    return router


PreviewAgentId = Annotated[str, Path(min_length=1, max_length=MAX_AGENT_ID_CHARS)]


def create_previews_router(service: ConversationService) -> APIRouter:
    router = APIRouter(prefix="/agents/{agent_id}/previews", tags=["agents"])

    @router.post("", response_model=AgentPreviewOut, status_code=201)
    async def open_preview(
        agent_id: PreviewAgentId,
        principal: Annotated[Principal, require_permission(AGENT_MANAGE_PERMISSION)],
        body: AgentPreviewIn | None = None,
    ) -> AgentPreviewOut:
        """给调用者开一段新的测试预览，换掉他在这个 agent 上的当前预览：不给 ``versionId`` 试这个 agent 当下的
        草稿（每次发消息都按那一刻的草稿装配），给了试它的那一版。不看上没上架、在不在用、发没发布过。

        没有这个 agent 是 404，版本不是它的是 422，这时当前那段不动。换掉之前先中断当前那段，中断不成就返回错误、
        不换；换掉的那段 id 在哪个端点上都是 404。"""

        preview = await service.open_preview(
            principal, agent_id, version_id=None if body is None else body.version_id
        )
        return agent_preview_out(preview)

    return router


_PREVIEW_CONTENT_TYPES: Final = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".txt": "text/plain; charset=utf-8",
}

_OCTET_STREAM: Final = "application/octet-stream"

_PREVIEW_FILE_HEADERS: Final = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
}


def _preview_content_type(path: str) -> str:
    name = path.rsplit("/", 1)[-1]
    _, dot, extension = name.rpartition(".")
    if not dot:
        return _OCTET_STREAM
    return _PREVIEW_CONTENT_TYPES.get(f".{extension.lower()}", _OCTET_STREAM)


def create_final_cut_project_router(project: FinalCutProject) -> APIRouter:
    """应用域名上的三个接口：发 final-cut 预览令牌、在 final-cut 工程里新建文件、翻译 final-cut 里的字。"""

    router = APIRouter(prefix="/conversations", tags=["conversations"])

    @router.post("/{conversation_id}/final-cut/preview", response_model=FinalCutPreviewOut)
    async def open_final_cut_preview(
        conversation_id: uuid.UUID,
        request: Request,
        principal: Annotated[Principal, require_permission("agent:read")],
    ) -> FinalCutPreviewOut:
        """给能读这段对话的人发一张 1 小时的 final-cut 预览令牌；可见范围同读工作区文件。

        令牌里签进对话的属主、对话、失效时刻与这次请求的 ``Origin``。看不见这段对话 404；
        没配置预览域名、请求没带合规的 ``Origin`` 都是 422。"""

        ticket = await project.open_preview(
            principal, conversation_id, app_origin=request.headers.get("origin")
        )
        return FinalCutPreviewOut(
            origin=ticket.origin, token=ticket.token, expires_at=ticket.expires_at
        )

    @router.post(
        "/{conversation_id}/final-cut/files",
        response_model=FinalCutFileCreatedOut,
        status_code=201,
    )
    async def create_final_cut_file(
        conversation_id: uuid.UUID,
        body: FinalCutFileIn,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> FinalCutFileCreatedOut:
        """在 final-cut 工程里新建一个文件，写进工作区的 ``final-cut/<path>``。只有属主能建：看不见这段
        对话 404，看得见但不是属主、或看得见已删除的对话（治理者）403；路径不合规 422；文件已存在
        409，不覆盖。"""

        created = await project.create_file(
            principal, conversation_id, path=body.path, content=body.content
        )
        return FinalCutFileCreatedOut(path=body.path, version=created.version)

    @router.post(
        "/{conversation_id}/final-cut/translations",
        response_model=FinalCutTranslationsOut,
        responses={
            409: {
                "model": FinalCutTranslationErrorOut,
                "description": "code 为 model_unavailable：没有启用翻译用的模型",
            },
            502: {
                "model": FinalCutTranslationErrorOut,
                "description": "code 为 model_call_failed（可以再试）或 model_failed（模型拒绝、"
                "超时或回答不对）",
            },
        },
    )
    async def translate_final_cut_texts(
        conversation_id: uuid.UUID,
        body: FinalCutTranslationsIn,
        principal: Annotated[Principal, require_permission("agent:run")],
    ) -> FinalCutTranslationsOut | JSONResponse:
        """把一批原文短句（什么语言都行）翻成一种语言，一次请求一次模型调用，同步答复；不落库、不写工作区。只有属主能翻：
        看不见这段对话 404，看得见但不是属主、或看得见已删除的对话（治理者）403。语言、条数、长度不合规或
        ``id`` 重复 422。模型没启用 409，模型调用失败或回答不对 502，都带 ``code``。"""

        try:
            translated = await project.translate(
                principal, conversation_id, locale=body.target_locale, entries=body.texts()
            )
        except FinalCutTranslationFailed as exc:
            return JSONResponse(
                status_code=502,
                content=FinalCutTranslationErrorOut(detail=str(exc), code=exc.code).model_dump(),
            )
        return final_cut_translations_out(translated)

    return router


def create_final_cut_preview_router(project: FinalCutProject) -> APIRouter:
    """预览域名上的地址：不看登录态，只认地址里的令牌；令牌不对或过期 403。"""

    router = APIRouter(prefix=FINAL_CUT_PREVIEW_PREFIX, tags=["final-cut-preview"])

    @router.get("/{token}/host", response_model=FinalCutPreviewHostOut)
    async def read_final_cut_preview_host(token: str) -> FinalCutPreviewHostOut:
        """发令牌时请求的 ``Origin``，预览页只接受来自这个来源的消息。"""

        return FinalCutPreviewHostOut(app_origin=project.app_origin(token))

    @router.get(
        "/{token}/files/{path:path}",
        response_class=Response,
        responses={
            200: {
                "description": "工程文件的原文，类型按扩展名给出",
                "content": {_OCTET_STREAM: {}},
            },
            307: {"description": "公共库的文件，转到同主机的 /hyperframes/vendor/…"},
        },
    )
    async def read_final_cut_preview_file(token: str, path: str) -> Response:
        """取 final-cut 工程里的一个文件：``vendor/`` 开头的 307 转到同主机的 ``/hyperframes/vendor/…``，
        其余原文给出工作区的 ``final-cut/<path>``。路径带 ``..``、以 ``/`` 开头、带反斜杠或文件不存在
        都是 404。"""

        found = await project.preview_file(token, path)
        if isinstance(found, PreviewRedirect):
            return RedirectResponse(found.location, status_code=307)
        return Response(
            content=found.content.encode(),
            headers={**_PREVIEW_FILE_HEADERS, "Content-Type": _preview_content_type(path)},
        )

    return router


__all__ = [
    "create_conversations_router",
    "create_final_cut_preview_router",
    "create_final_cut_project_router",
    "create_previews_router",
]
