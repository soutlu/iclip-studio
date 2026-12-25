from __future__ import annotations

import dataclasses
from collections.abc import Sequence
from pathlib import Path
from typing import Annotated, Any, Final

from mcp.server.apps import Apps
from mcp.server.auth.settings import AuthSettings
from mcp.server.mcpserver import MCPServer
from mcp_types import CallToolResult, ToolAnnotations

from iclip.common.colors import color_key
from iclip.common.errors import ValidationFailed
from iclip.domains.mcp_endpoint.app_tools import register_app_tools
from iclip.domains.mcp_endpoint.calls import Caller, answer, success
from iclip.domains.mcp_endpoint.deliveries import TaskVideoDeliveries, VideoUploads
from iclip.domains.mcp_endpoint.reads import FoundDrafts, Profiles, TaskReads
from iclip.domains.mcp_endpoint.resources import (
    DRAFTS_CARD,
    TASK_LIST_CARD,
    TASK_REVIEW_CARD,
    add_card_pages,
)
from iclip.domains.mcp_endpoint.service import AuthorizationServer, PrincipalOf
from iclip.domains.mcp_endpoint.tool_schemas import (
    DEFAULT_LIMIT,
    ChangesParam,
    ChangesRequested,
    Cursor,
    DeleteNumbers,
    DeliveryAccepted,
    DraftNumber,
    DraftsCreated,
    DraftsOut,
    DraftsParam,
    DraftUpdated,
    ExpectedVersion,
    Feedback,
    ListLimit,
    LookupStyleNo,
    QueryNumbers,
    RoleParam,
    SearchTerm,
    StatusParam,
    StyleOut,
    SubmitNumbers,
    TaskDelivered,
    TaskDetail,
    TaskList,
    TaskNumber,
    TasksDeleted,
    TasksSubmitted,
    TasksWithdrawn,
    UploadContentType,
    UploadId,
    UploadOpened,
    UploadSize,
    WithdrawNumbers,
)
from iclip.domains.mcp_endpoint.tool_views import (
    brand_name,
    changes_requested,
    coded,
    ct_code,
    delivery_accepted,
    draft_created,
    draft_fields,
    draft_out,
    draft_updated,
    task_delivered,
    task_detail,
    task_item,
    task_submitted,
    tasks_withdrawn,
    to_draft,
    upload_opened,
)
from iclip.domains.mcp_endpoint.views import style_view
from iclip.domains.tasks.public import (
    BatchProblem,
    TaskBatchRefused,
    TaskDraft,
    TaskService,
)

_NAME: Final = "video-tasks"
_TITLE: Final = "视频需求单"
_DESCRIPTION: Final = "AI 设计中心视频制作部提供的商品视频需求单服务。下单人用它查询款号与颜色、起草和提交需求、查看进度与交付视频、验收或提修改意见；制作人用它查看认领的需求单并交付视频。"
_INSTRUCTIONS: Final = """1. 本服务用于向视频制作部提交和管理商品视频需求单，支持 AI 视频和实拍视频需求；制作人也可用它查看认领的需求单并交付做好的视频。不直接生成视频，也不处理飞书待办。
2. 颜色存在歧义时向用户确认；商品库里没有用户说的颜色时，按用户说的填写。只有用户明确表示不限颜色时才能填写「不限颜色」。
3. 收齐商品款号与颜色、业务线、交付类型、期望交付日和需求描述后创建草稿。缺失信息一次性询问。多款商品合拍使用同一张草稿，独立制作的视频分别创建草稿。
4. 用户核对草稿并明确确认后才能正式提交。撤回或删除需求单须有用户明确的意图，已开始制作的不能撤回或删除。创建或提交结果不明时先查询，不重复操作。
5. 验收和反馈修改意见须针对用户实际查看并确认的交付版本。版本更新时重新展示并等待确认。
6. 交付视频须由用户明确要求，且需求单编号与视频文件都已确定。批量交付时先列出每个视频对应的需求单编号，用户核对后逐张上传并交付，某一张失败不影响其余，最后汇总结果。
7. 认领和放弃认领需求单、撤回交付、上传产品图在网页上操作。
8. 默认简要说明操作结果、需求单编号、商品款号、当前状态及待确认事项。用户主动要求时再展示完整详情。"""

# 出卡工具只给模型调用，卡片刷新走对应的视图工具；Agent 与卡片共用的工具两边都可调用。
_CARD_VISIBILITY: Final = ("model",)
_SHARED: Final[dict[str, Any]] = {"ui": {"visibility": ["model", "app"]}}
_MODEL_ONLY: Final[dict[str, Any]] = {"ui": {"visibility": ["model"]}}

_READ_ONLY: Final = ToolAnnotations(read_only_hint=True, open_world_hint=False)
_DESTRUCTIVE: Final = ToolAnnotations(
    read_only_hint=False, destructive_hint=True, open_world_hint=False
)
_DELIVER: Final = ToolAnnotations(
    read_only_hint=False, destructive_hint=True, idempotent_hint=True, open_world_hint=False
)
_OPEN_UPLOAD: Final = ToolAnnotations(
    read_only_hint=False, destructive_hint=False, open_world_hint=False
)
# 起草与改草稿收参考链接，其中平台视频会经外部服务转存，所以声明会与外部交互
_CREATE_DRAFT: Final = ToolAnnotations(
    read_only_hint=False, destructive_hint=False, open_world_hint=True
)
_EDIT_DRAFT: Final = ToolAnnotations(
    read_only_hint=False, destructive_hint=True, open_world_hint=True
)


def build_mcp_server(
    provider: AuthorizationServer,
    *,
    auth: AuthSettings,
    tasks: TaskService,
    principal_of: PrincipalOf,
    profiles: Profiles,
    uploads: VideoUploads | None,
    ui_dir: Path,
    media_origins: Sequence[str],
) -> MCPServer:
    """``uploads`` 为空表示不能交付视频；``ui_dir`` 是卡片页面所在的绝对路径；``media_origins`` 是卡片可加载
    图片与视频的源。"""

    caller = Caller(principal_of)
    reads = TaskReads(tasks, profiles)
    deliveries = TaskVideoDeliveries(tasks, uploads)
    # 库在构造 MCPServer 时收下扩展里的工具与资源，所以出卡工具与卡片页面要先登记到 apps 上
    apps = Apps()
    add_card_pages(apps, ui_dir, media_origins)

    @apps.tool(
        resource_uri=DRAFTS_CARD,
        visibility=_CARD_VISIBILITY,
        title="创建视频需求单草稿",
        annotations=_CREATE_DRAFT,
    )
    async def create_video_task_drafts(
        drafts: DraftsParam,
    ) -> Annotated[CallToolResult, DraftsCreated]:
        """为当前账号起草视频需求单，用于新建视频需求、发起视频提需，支持批量创建 1～20 张草稿。先收齐必填信息，缺失时一次性询问。整批校验通过才创建，按传入顺序返回草稿编号、状态及商品信息。创建后尚未正式提交，结果不明时先用 get_video_task_drafts 查询草稿，不重复创建。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            parsed: list[TaskDraft] = []
            problems: list[BatchProblem] = []
            for index, draft in enumerate(drafts, start=1):
                try:
                    parsed.append(to_draft(coded(draft.model_dump())))
                except ValidationFailed as exc:
                    problems.append(BatchProblem(exc, draft=index))
            if problems:
                raise TaskBatchRefused("创建", problems)
            created = await tasks.create_drafts(principal, parsed)
            facts, view = await reads.shown_drafts(principal, FoundDrafts(created))
            return success(
                DraftsCreated(drafts=[draft_created(task, facts) for task in created]), view=view
            )

        return await answer(run())

    @apps.tool(
        resource_uri=DRAFTS_CARD,
        visibility=_CARD_VISIBILITY,
        title="查询视频需求单草稿",
        annotations=_READ_ONLY,
    )
    async def get_video_task_drafts(
        numbers: QueryNumbers = None,
        cursor: Cursor = None,
    ) -> Annotated[CallToolResult, DraftsOut]:
        """查询当前账号的视频需求单草稿箱，查看未提交的需求或按编号核对草稿详情。支持分页及批量查询。按编号查询时，已提交的需求单也会返回实际状态，可用于核实提交结果。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:read")
            found = await reads.drafts(principal, numbers, cursor)
            facts, view = await reads.shown_drafts(principal, found)
            return success(
                DraftsOut(
                    drafts=[draft_out(task, facts) for task in found.tasks],
                    next_cursor=found.next_cursor,
                ),
                view=view,
            )

        return await answer(run())

    @apps.tool(
        resource_uri=TASK_LIST_CARD,
        visibility=_CARD_VISIBILITY,
        title="查询视频需求单列表与制作进度",
        annotations=_READ_ONLY,
    )
    async def list_video_tasks(
        role: RoleParam = "creator",
        status: StatusParam = "all",
        query: SearchTerm = None,
        cursor: Cursor = None,
        limit: ListLimit = DEFAULT_LIMIT,
    ) -> Annotated[CallToolResult, TaskList]:
        """查询当前账号提交的或认领制作的视频需求单、制作进度、交付状态及待验收任务。默认查询提交的需求单，查询认领制作的需求单时 role 传 producer。返回需求单编号、标题、全部商品款号、下单人、制作人、交付类型、期望交付日、当前进度及待验收版本号。支持按主状态（status）、款号/CT/人名/编号（query）筛选和分页查询；交付类型及细分状态没有对应的筛选参数，需在返回结果中查找，未找到且有下一页时继续翻页。不含草稿，查看草稿使用 get_video_task_drafts。查看单张需求详情、交付视频或历史版本时，使用 get_video_task。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:read")
            listing = await reads.listing(principal, role, status, query, cursor, limit)
            return success(
                TaskList(
                    account=listing.names[principal.user_id],
                    tasks=[task_item(task, listing.names) for task in listing.tasks],
                    next_cursor=listing.next_cursor,
                ),
                view=reads.listing_view(listing),
            )

        return await answer(run())

    @apps.tool(
        resource_uri=TASK_REVIEW_CARD,
        visibility=_CARD_VISIBILITY,
        title="查看视频需求单详情与交付视频",
        annotations=_READ_ONLY,
    )
    async def get_video_task(number: TaskNumber) -> Annotated[CallToolResult, TaskDetail]:
        """按编号查看当前账号提交的或认领制作的视频需求单详情，包括商品信息、下单人、制作人、需求描述、参考链接、历次交付视频、交付链接、验收结果及修改意见。各版交付为上传的视频，较早的版本可能带外部交付链接。顶层 version 仅表示当前待验收版本，其他状态为空，历史交付记录见 deliveries。查看未提交草稿请使用 get_video_task_drafts。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:read")
            found = await reads.submitted(principal, number)
            return success(task_detail(found.task, found.names), view=reads.detail_view(found))

        return await answer(run())

    server = MCPServer(
        name=_NAME,
        title=_TITLE,
        description=_DESCRIPTION,
        instructions=_INSTRUCTIONS,
        auth=auth,
        auth_server_provider=provider,
        extensions=[apps],
        # 工具在运行中不会增减；开着订阅，客户端的长连接会一直挂到进程退出，拖住关停
        subscriptions=False,
    )

    @server.tool(title="查询视频需求单商品款号与颜色", meta=_SHARED, annotations=_READ_ONLY)
    async def lookup_video_task_style(
        style_no: LookupStyleNo,
    ) -> Annotated[CallToolResult, StyleOut]:
        """按商品款号查询商品库里已有的颜色、品牌及 CT 编码，用于填写视频需求单的商品。商品库里没有这个款号时报错。颜色供参考，用户说的颜色不在其中时按用户说的填写；用户没有说颜色或颜色存在歧义时，先向用户确认，不自行填写「不限颜色」。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            found = await tasks.lookup_style(principal, style_no)
            out = StyleOut(
                style_no=found.style_no,
                brand=brand_name(found.brand),
                ct=ct_code(found.ct),
                colors=None if found.colors is None else [color.name for color in found.colors],
            )
            return success(out, view=style_view(found))

        return await answer(run())

    @server.tool(title="修改视频需求单草稿", meta=_SHARED, annotations=_EDIT_DRAFT)
    async def update_video_task_draft(
        number: DraftNumber, changes: ChangesParam
    ) -> Annotated[CallToolResult, DraftUpdated]:
        """修改一张未提交的视频需求单草稿，可调整草稿的任意字段，只传需要修改的字段。商品列表和参考链接均为整体替换，增删单项前先查询原内容并保留其他项。修改成功后仍为草稿，需要核对完整内容或重新展示草稿卡时再调用 get_video_task_drafts。修改已交付的视频请使用 request_video_task_changes。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            changed = changes.model_fields_set
            if not changed:
                raise ValidationFailed("changes 须至少包含一项修改")
            task = await tasks.own_by_number(principal, number)
            draft = to_draft(draft_fields(task) | coded(changes.model_dump(include=changed)))
            facts = None
            if "products" in changed:
                # 款号（标准化后）和颜色都相同的保留原有产品图，新的一款不继承别的款的图
                kept = {
                    (product.style_no, color_key(product.color)): product.image_urls
                    for product in task.products
                }
                draft = dataclasses.replace(
                    draft,
                    products=tuple(
                        dataclasses.replace(
                            product,
                            image_urls=kept.get((product.style_no, color_key(product.color)), ()),
                        )
                        for product in draft.products
                    ),
                )
                facts = await tasks.require_draft_products(principal, task, draft.products)
            saved = await tasks.update(
                principal, task.id, draft, expected_updated_at=task.updated_at
            )
            return success(draft_updated(saved, facts))

        return await answer(run())

    @server.tool(title="撤回视频需求单", meta=_SHARED, annotations=_DESTRUCTIVE)
    async def withdraw_video_tasks(
        numbers: WithdrawNumbers,
    ) -> Annotated[CallToolResult, TasksWithdrawn]:
        """将当前账号提交的、尚未开始制作（待认领或已认领）的视频需求单撤回为草稿，支持批量撤回 1～20 张，用于提交后需要修改内容。撤回后编号不变，已认领的制作人会被清空，修改后须重新提交。仅在用户明确要求撤回且目标需求单已确定时调用。已开始制作的需求单不能撤回，任何一张不能撤回时整批不撤回。用户要删除时直接使用 delete_video_tasks，不需要先撤回。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            found = await tasks.own_by_numbers(principal, numbers)
            withdrawn = await tasks.withdraw(principal, [task.id for task in found])
            return success(tasks_withdrawn(withdrawn))

        return await answer(run())

    @server.tool(title="删除视频需求单", meta=_SHARED, annotations=_DESTRUCTIVE)
    async def delete_video_tasks(
        numbers: DeleteNumbers,
    ) -> Annotated[CallToolResult, TasksDeleted]:
        """删除当前账号创建的视频需求单，包括草稿和尚未开始制作（待认领或已认领）的需求单，支持批量删除 1～20 张。仅在用户明确要求删除且目标需求单已确定时调用，删除后无法恢复。已开始制作的需求单不能删除，任何一张不能删除时整批不删除。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            found = await tasks.own_by_numbers(principal, numbers)
            await tasks.delete(principal, [task.id for task in found])
            return success(TasksDeleted(numbers=numbers, deleted=True))

        return await answer(run())

    @server.tool(title="正式提交视频需求单", meta=_SHARED, annotations=_DESTRUCTIVE)
    async def submit_video_task_drafts(
        numbers: SubmitNumbers,
    ) -> Annotated[CallToolResult, TasksSubmitted]:
        """将用户已核对并明确确认的视频需求单草稿正式提交给视频制作部，支持批量提交 1～20 张。提交后进入待认领状态，不能直接修改，开始制作前可用 withdraw_video_tasks 撤回为草稿。任何一张校验失败时整批不提交。调用超时或结果不明时，先用 get_video_task_drafts 按原编号查询实际状态，不直接重新提交。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            submitted = await tasks.submit_drafts(principal, numbers)
            return success(TasksSubmitted(tasks=[task_submitted(task) for task in submitted]))

        return await answer(run())

    @server.tool(title="验收通过视频需求单", meta=_SHARED, annotations=_DESTRUCTIVE)
    async def accept_video_task(
        number: TaskNumber, expected_version: ExpectedVersion
    ) -> Annotated[CallToolResult, DeliveryAccepted]:
        """下单人验收通过视频需求单的指定交付版本。仅在用户已查看对应交付内容并明确确认验收通过后调用，验收后不可撤销。交付版本已更新时重新展示并等待确认，不自动验收新版。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            task = await tasks.own_by_number(principal, number)
            accepted = await tasks.accept(principal, task.id, expected_version=expected_version)
            return success(delivery_accepted(accepted))

        return await answer(run())

    @server.tool(title="提交视频需求单修改意见", meta=_SHARED, annotations=_DESTRUCTIVE)
    async def request_video_task_changes(
        number: TaskNumber, expected_version: ExpectedVersion, feedback: Feedback
    ) -> Annotated[CallToolResult, ChangesRequested]:
        """下单人对待验收的视频需求单提出修改意见，将交付视频退回制作人修改并重新交付。仅在用户已查看对应版本并确认具体修改意见后调用。修改未提交的需求草稿请使用 update_video_task_draft。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            task = await tasks.own_by_number(principal, number)
            reopened = await tasks.request_changes(
                principal, task.id, feedback, expected_version=expected_version
            )
            return success(changes_requested(reopened))

        return await answer(run())

    @server.tool(
        title="申请视频需求单交付视频的上传地址", meta=_MODEL_ONLY, annotations=_OPEN_UPLOAD
    )
    async def create_video_task_upload(
        number: TaskNumber, content_type: UploadContentType, size_bytes: UploadSize
    ) -> Annotated[CallToolResult, UploadOpened]:
        """制作人交付视频的第一步：为一个本地视频文件申请上传地址。当前账号不是制作人、需求单不在进行中、格式或大小不符合要求时直接报错。取得地址后，用命令行或脚本以 PUT 方法把文件原始内容发送到 url，并带上全部 headers，返回 2xx 后调用 deliver_video_task 完成交付。地址 1 小时内有效，只用于这张需求单的这一个文件，交付多个视频时逐个申请、逐个上传，同一个视频交付到多张需求单时也逐张申请并上传。只上传文件不会改变需求单状态。当前环境读不到本地文件或无法访问该地址时，请用户在网页上交付，不要以 base64 或外部链接代替。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            opened = await deliveries.open_upload(
                principal, number, content_type=content_type, size_bytes=size_bytes
            )
            return success(upload_opened(opened))

        return await answer(run())

    @server.tool(title="交付视频需求单的视频", meta=_MODEL_ONLY, annotations=_DELIVER)
    async def deliver_video_task(
        number: TaskNumber, upload_id: UploadId
    ) -> Annotated[CallToolResult, TaskDelivered]:
        """制作人把已上传的视频交付到需求单，生成新的交付版本，需求单变为待验收，由下单人验收。仅在用户明确要求交付，且需求单编号与视频文件都已确定时调用。upload_id 须是当前账号为这张需求单申请的。每次交付一个视频，待验收期间不能再次交付。同一个 upload_id 重复调用时返回已生成的版本，不会重复交付，结果不明时可直接重试；撤回交付或被退回修改后再次交付，须重新申请地址并上传。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            task, version = await deliveries.deliver(principal, number, upload_id)
            return success(task_delivered(task, version))

        return await answer(run())

    register_app_tools(server, caller, reads)
    return server


__all__ = ["build_mcp_server"]
