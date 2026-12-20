from __future__ import annotations

import dataclasses
from collections.abc import Sequence
from pathlib import Path
from typing import Annotated, Any, Final

from mcp.server.apps import Apps
from mcp.server.auth.settings import AuthSettings
from mcp.server.mcpserver import MCPServer
from mcp_types import CallToolResult
from pydantic import Field

from iclip.common.errors import ValidationFailed
from iclip.domains.mcp_endpoint.app_tools import register_app_tools
from iclip.domains.mcp_endpoint.calls import Caller, answer, success
from iclip.domains.mcp_endpoint.reads import DisplayNames, TaskReads
from iclip.domains.mcp_endpoint.resources import (
    DRAFTS_CARD,
    TASK_LIST_CARD,
    TASK_REVIEW_CARD,
    add_card_pages,
)
from iclip.domains.mcp_endpoint.service import AuthorizationServer, PrincipalOf
from iclip.domains.mcp_endpoint.tool_schemas import (
    DEFAULT_LIMIT,
    DeliveryResolved,
    DraftChanges,
    DraftDeleted,
    DraftIn,
    DraftsCreated,
    DraftsOut,
    DraftUpdated,
    ListLimit,
    Numbers,
    StatusFilter,
    StyleOut,
    TaskDetail,
    TaskList,
    TasksSubmitted,
)
from iclip.domains.mcp_endpoint.tool_views import (
    brand_name,
    coded,
    ct_code,
    delivery_resolved,
    draft_created,
    draft_fields,
    draft_out,
    draft_updated,
    task_detail,
    task_item,
    task_submitted,
    to_draft,
)
from iclip.domains.mcp_endpoint.views import style_view
from iclip.domains.tasks.public import (
    MAX_BATCH,
    BatchProblem,
    TaskBatchRefused,
    TaskDraft,
    TaskService,
)

_NAME: Final = "video-tasks"
_TITLE: Final = "视频需求单"
_DESCRIPTION: Final = (
    "由 AI设计中心-视频制作部提供，用于提交和管理商品视频需求单，覆盖草稿起草与修改、正式提交、"
    "制作进度查询及交付视频验收。"
)
_INSTRUCTIONS: Final = """本服务由 AI设计中心-视频制作部提供，用于向视频制作部提报和管理当前账号的商品视频需求单，区别于飞书待办任务，也不直接在对话中生成视频文件。

1. 商品查询：使用 lookup_video_task_style 查询商品款号对应的品牌、CT 编码及可选颜色。颜色存在歧义时先向用户确认，不猜测补填。只有用户明确表示不限颜色时，才能填写「不限颜色」。

2. 起草需求：先收齐商品款号与颜色、交付类型、期望交付日、需求描述，调用 create_video_task_drafts 创建草稿。必填项缺失时集中追问。多款商品属于同一个视频需求时放在同一张草稿中，分别制作独立视频时创建多张草稿。创建结果不明时先用 get_video_task_drafts 查询，不重复创建。

3. 草稿的查看、修改与提交：使用 get_video_task_drafts 查看尚未提交的草稿；使用 update_video_task_draft 修改草稿，只传需要变更的字段；使用 delete_video_task_draft 删除用户明确要求移除的草稿。经用户核对并明确确认后，再调用 submit_video_task_drafts 正式提交至视频制作部待认领。

4. 正式需求单的查询与验收：已提交的需求单使用 list_video_tasks 查询列表及制作进度，使用 get_video_task 按编号查看单张详情及历次交付记录，这两个工具不含草稿。已交付的需求单经用户确认后，使用 accept_video_task 验收通过，或使用 request_video_task_changes 提交修改意见。

5. 交付版本：验收和提修改意见使用用户实际查看过的交付版本号。提示交付内容已更新时，重新查询并等待用户确认，不自动操作其他版本。

6. 回复规范：默认简明概括操作结果（说明需求单编号、商品款号、当前状态及待用户确认事项），不堆砌重复字段；当用户需要核对完整信息或主动查看详情时，再完整列出。"""

# 出卡工具只给模型调用，卡片刷新走对应的视图工具；Agent 与卡片共用的工具两边都可调用。
_CARD_VISIBILITY: Final = ("model",)
_SHARED: Final[dict[str, Any]] = {"ui": {"visibility": ["model", "app"]}}


def build_mcp_server(
    provider: AuthorizationServer,
    *,
    auth: AuthSettings,
    tasks: TaskService,
    principal_of: PrincipalOf,
    display_names: DisplayNames,
    ui_dir: Path,
    media_origins: Sequence[str],
) -> MCPServer:
    """``ui_dir`` 是卡片页面所在的绝对路径；``media_origins`` 是卡片可加载图片与视频的源。"""

    caller = Caller(principal_of)
    reads = TaskReads(tasks, display_names)
    # 库在构造 MCPServer 时收下扩展里的工具与资源，所以出卡工具与卡片页面要先登记到 apps 上
    apps = Apps()
    add_card_pages(apps, ui_dir, media_origins)

    @apps.tool(resource_uri=DRAFTS_CARD, visibility=_CARD_VISIBILITY, title="创建视频需求草稿")
    async def create_video_task_drafts(
        drafts: Annotated[list[DraftIn], Field(min_length=1, max_length=MAX_BATCH)],
    ) -> Annotated[CallToolResult, DraftsCreated]:
        """为当前账号创建需求单草稿，草稿尚未提交给视频制作部。收齐必填信息后调用，必填项缺失时先向用户
        追问；正式提交另用 submit_video_task_drafts。创建结果不明（如超时）时先用 get_video_task_drafts
        查询，不要重新创建。

        参数 drafts：1～20 张草稿，每张：
        - products：必填，1～20 款商品，同一张草稿里款号不能重复。每款给 style_no（款号，系统去掉首尾空格
          并转为大写）和 color（颜色，须是 lookup_video_task_style 查到的这款的颜色之一，不分大小写；用户
          明确表示不限颜色时填「不限颜色」）。
        - delivery_type：必填，交付类型，可选「成片」「素材」「混剪」「二次剪辑」。
        - deadline：必填，期望交付日，格式 YYYY-MM-DD，不能早于 UTC+8 的今天。
        - description：必填，需求描述，最长 4000 个字符。
        - production_method：制作方式，可选「AI」「实拍」，默认「AI」。
        - country：投放国家的两位大写字母代码，如 US、GB，默认 US。
        - platform：投放平台，如 TikTok，最长 60 个字符，不填为空。
        - duration_seconds：期望时长（秒），3～50 的整数，不填为空。
        - reference_urls：参考链接，最多 16 个 http:// 或 https:// 地址，重复的只保留一个。

        整批先按提交时的规则校验，任何一张不合格时一张都不创建，报错逐张指出是第几张草稿及其问题。

        返回 drafts：按传入顺序，每张有编号（number）、状态（status、stage、stage_label）与各款商品
        （products：style_no、color、brand 品牌名、ct CT 编码，取商品库此刻的资料）。"""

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
                raise TaskBatchRefused.not_created(problems)
            created = await tasks.create_drafts(principal, parsed)
            facts, view = await reads.shown_drafts(principal, created, None)
            return success(
                DraftsCreated(drafts=[draft_created(task, facts) for task in created]), view=view
            )

        return await answer(run())

    @apps.tool(resource_uri=DRAFTS_CARD, visibility=_CARD_VISIBILITY, title="查看视频需求草稿")
    async def get_video_task_drafts(
        numbers: Numbers | None = None,
        cursor: str | None = None,
    ) -> Annotated[CallToolResult, DraftsOut]:
        """查询当前账号的需求草稿。未指定编号时，按需求单编号从新到旧分页返回尚未提交的草稿，每页最多 20 张。
        指定编号时，按给定顺序返回对应需求单，已经提交的需求单返回当前实际状态。需要继续查询时使用上一页返回的
        翻页游标。

        参数：
        - numbers：可选，1～20 个不重复的需求单编号（不带 # 的整数）。指定时不分页，不存在或不属于当前账号的
          编号报错。
        - cursor：可选，翻页游标，传上一页返回的 next_cursor；不传从第一页开始。不能与 numbers 同时传。

        返回 drafts 与下一页游标（next_cursor，没有下一页或指定了编号时为空）。drafts 每张有编号（number）、
        标题（title，提交时生成，草稿为空）、状态（status、stage、stage_label）、各款商品（products：style_no、
        color、brand 品牌名、ct CT 编码；草稿取商品库此刻的资料，已提交的单取提交时存下的）、交付类型
        （delivery_type）、制作方式（production_method）、期望交付日（deadline）、需求描述（description）、
        国家（country）、平台（platform）、时长（duration_seconds，秒）、参考链接（reference_urls）与创建时间
        （created_at）。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:read")
            found = await reads.drafts(principal, numbers, cursor)
            facts, view = await reads.shown_drafts(principal, found.tasks, found.next_cursor)
            return success(
                DraftsOut(
                    drafts=[draft_out(task, facts) for task in found.tasks],
                    next_cursor=found.next_cursor,
                ),
                view=view,
            )

        return await answer(run())

    @apps.tool(resource_uri=TASK_LIST_CARD, visibility=_CARD_VISIBILITY, title="查询视频需求单列表")
    async def list_video_tasks(
        status: StatusFilter = "all",
        cursor: str | None = None,
        limit: ListLimit = DEFAULT_LIMIT,
    ) -> Annotated[CallToolResult, TaskList]:
        """列出当前账号已提交的需求单及制作进度，不含草稿（草稿用 get_video_task_drafts 查看），按编号从新
        到旧。

        参数：
        - status：按主状态筛选，默认 all。可选 all（全部）、submitted（待认领）、producing（进行中，含待修改、
          待重交）、delivered（已交付）、accepted（已验收，含已发布）、withdrawn（已撤回）。
        - cursor：翻页游标，传上一页返回的 next_cursor；不传从第一页开始。
        - limit：每页条数，1～50，默认 20。

        返回当前账号的显示名（account）、需求单列表（tasks）与下一页游标（next_cursor，没有下一页为空）。每张
        有编号（number）、标题（title）、主状态（status）、细分状态（stage）及其中文（stage_label：待认领、
        进行中、待修改、待重交、已交付、已验收、已发布、已撤回）、期望交付日（deadline）、待验收的交付版本号
        （version，只在已交付时有）与提交时间（submitted_at）。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:read")
            listing = await reads.listing(principal, status, cursor, limit)
            return success(
                TaskList(
                    account=listing.account,
                    tasks=[task_item(task) for task in listing.tasks],
                    next_cursor=listing.next_cursor,
                ),
                view=reads.listing_view(listing),
            )

        return await answer(run())

    @apps.tool(
        resource_uri=TASK_REVIEW_CARD, visibility=_CARD_VISIBILITY, title="查看视频需求单详情"
    )
    async def get_video_task(number: int) -> Annotated[CallToolResult, TaskDetail]:
        """按编号查看当前账号的一张已提交需求单的详情与历次交付记录。草稿不在这里查看，给的是草稿编号时
        报错，请改用 get_video_task_drafts。

        参数 number：需求单编号，不带 # 的整数。

        返回编号（number）、标题（title）、状态（status、stage、stage_label）、下单人（creator）与制作人
        （producer，未认领为空）的显示名、各款商品（products：style_no、color、brand 品牌名、ct CT 编码，提交时
        存下，查不到为空）、交付类型（delivery_type）、制作方式（production_method）、期望交付日（deadline）、
        需求描述（description）、国家（country）、平台（platform）、时长（duration_seconds，秒）、参考链接
        （reference_urls，TikTok 与 Instagram 的视频转存完成后是可直接下载的视频地址）、待验收的交付版本号
        （version，只在已交付时有）；各版交付（deliveries，按版本号从小到大，没交付过为空列表），每版有版本号
        （version）、交付时间（delivered_at）、交付链接（delivery_url，没填为空）、视频（video，没传视频为空）
        的文件名（file_name）、地址（url）、大小（size_bytes，字节）与时长（duration_ms，毫秒，没有记录为空）、
        结论（outcome：待验收、已验收、有修改意见、已撤回，没有结论为空）与修改意见（feedback，只在有修改意见
        时有）；以及创建、提交、认领的时间（created_at、submitted_at、claimed_at，未认领为空）。"""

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
    )

    @server.tool(title="查询商品款号与可选颜色", meta=_SHARED)
    async def lookup_video_task_style(style_no: str) -> Annotated[CallToolResult, StyleOut]:
        """查询一款商品在商品库里的品牌、CT 编码与全部可选颜色，起草或修改草稿前用它确认颜色。

        参数 style_no：商品款号，系统去掉首尾空格并转为大写后查询。

        返回 style_no（标准化后的款号）、brand（品牌名）、ct（CT 编码）与 colors（可选颜色）。商品库里查不到
        这款时 brand、ct 为空，colors 为空列表，这时颜色只能填「不限颜色」。商品库暂时读不到时报错，稍后重试。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            found = await tasks.lookup_style(principal, style_no)
            out = StyleOut(
                style_no=found.style_no,
                brand=brand_name(found.brand),
                ct=ct_code(found.ct),
                colors=[color.name for color in found.colors],
            )
            return success(out, view=style_view(found))

        return await answer(run())

    @server.tool(title="修改视频需求草稿", meta=_SHARED)
    async def update_video_task_draft(
        number: int, changes: DraftChanges
    ) -> Annotated[CallToolResult, DraftUpdated]:
        """修改当前账号的一张草稿，只传需要变更的字段。

        参数：
        - number：草稿编号，不带 # 的整数。
        - changes：要修改的字段，至少一项，取值规则同 create_video_task_drafts 的草稿字段；没传的字段保持
          原值。platform 或 duration_seconds 传 null 表示清空，reference_urls 传 [] 表示清空。传 products 时
          整体替换商品列表，款号相同的商品保留已上传的产品图。

        修改时不检查内容是否齐全，颜色与齐全在提交时检查。

        返回编号（number）与状态（status、stage、stage_label）；修改了 products 时另返回各款商品（products：
        style_no、color、brand 品牌名、ct CT 编码，取商品库此刻的资料）。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            changed = changes.model_fields_set
            if not changed:
                raise ValidationFailed("changes 须至少包含一项修改")
            task = await tasks.own_by_number(principal, number)
            draft = to_draft(draft_fields(task) | coded(changes.model_dump(include=changed)))
            if "products" in changed:
                # 款号（标准化后）相同的保留原有产品图，新款号不继承别的款的图
                kept = {product.style_no: product.image_urls for product in task.products}
                draft = dataclasses.replace(
                    draft,
                    products=tuple(
                        dataclasses.replace(product, image_urls=kept.get(product.style_no, ()))
                        for product in draft.products
                    ),
                )
            saved = await tasks.update(
                principal, task.id, draft, expected_updated_at=task.updated_at
            )
            facts = await reads.live_facts(principal, [saved]) if "products" in changed else None
            return success(draft_updated(saved, facts))

        return await answer(run())

    @server.tool(title="删除视频需求草稿", meta=_SHARED)
    async def delete_video_task_draft(number: int) -> Annotated[CallToolResult, DraftDeleted]:
        """删除当前账号的一张未提交草稿，删除后不能恢复。仅在用户明确要求删除这张草稿时调用。

        参数 number：草稿编号，不带 # 的整数。已提交的需求单不能删除。

        返回编号（number）与 deleted（固定为 true）。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            task = await tasks.own_by_number(principal, number)
            await tasks.delete(principal, task.id)
            return success(DraftDeleted(number=number, deleted=True))

        return await answer(run())

    @server.tool(title="提交视频需求单", meta=_SHARED)
    async def submit_video_task_drafts(
        numbers: Numbers,
    ) -> Annotated[CallToolResult, TasksSubmitted]:
        """把当前账号的草稿正式提交给视频制作部，提交后状态为「待认领」，等待制作人认领，不能再修改或删除。
        仅在用户核对草稿内容并明确确认提交后调用。

        参数 numbers：1～20 个不重复的草稿编号（不带 # 的整数）。

        提交时检查各款颜色、需求描述与期望交付日是否齐全，颜色须是商品库里这款的颜色或「不限颜色」，期望
        交付日不能早于 UTC+8 的今天；任何一张通不过时整批都不提交，报错逐张指出编号与问题。提交时系统生成
        标题并存下各款的品牌、CT 与封面。

        返回 tasks：按传入顺序，每张有编号（number）、标题（title）与状态（status、stage、stage_label）。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            submitted = await tasks.submit_drafts(principal, numbers)
            return success(TasksSubmitted(tasks=[task_submitted(task) for task in submitted]))

        return await answer(run())

    @server.tool(title="验收通过视频需求单", meta=_SHARED)
    async def accept_video_task(
        number: int, expected_version: int
    ) -> Annotated[CallToolResult, DeliveryResolved]:
        """验收通过一张已交付需求单的待验收版本，验收后状态为「已验收」，不能撤销。仅在用户查看交付内容并
        明确确认验收通过后调用。

        参数：
        - number：需求单编号，不带 # 的整数。
        - expected_version：用户查看过的交付版本号，即 get_video_task 或 list_video_tasks 返回的 version。
          待验收的已不是这一版时报错并提示最新版本号，这时重新查询并等待用户确认，不自动改用其他版本。

        返回编号（number）、验收的版本号（version）、状态（status、stage、stage_label）与 outcome（固定为
        accepted）。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            task = await tasks.own_by_number(principal, number)
            accepted = await tasks.accept(principal, task.id, expected_version=expected_version)
            return success(delivery_resolved(accepted, "accepted"))

        return await answer(run())

    @server.tool(title="提交视频修改意见", meta=_SHARED)
    async def request_video_task_changes(
        number: int, expected_version: int, feedback: str
    ) -> Annotated[CallToolResult, DeliveryResolved]:
        """对一张已交付需求单的待验收版本提修改意见，需求单回到「进行中」（细分状态「待修改」），由制作人修改
        后重新交付。仅在用户确认修改意见后调用。

        参数：
        - number：需求单编号，不带 # 的整数。
        - expected_version：用户查看过的交付版本号，规则同 accept_video_task。
        - feedback：修改意见，最长 2000 个字。

        返回编号（number）、提意见的版本号（version）、状态（status、stage、stage_label）与 outcome（固定为
        changes_requested）。"""

        async def run() -> CallToolResult:
            principal = await caller("tasks:write")
            task = await tasks.own_by_number(principal, number)
            reopened = await tasks.request_changes(
                principal, task.id, feedback, expected_version=expected_version
            )
            return success(delivery_resolved(reopened, "changes_requested"))

        return await answer(run())

    register_app_tools(server, caller, reads)
    return server


__all__ = ["build_mcp_server"]
