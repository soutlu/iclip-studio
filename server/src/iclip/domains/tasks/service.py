from __future__ import annotations

import asyncio
import uuid
from collections.abc import Awaitable, Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime
from typing import Final, Literal, NoReturn, Protocol

import structlog

from iclip.common.colors import same_color
from iclip.common.errors import (
    Conflict,
    DomainError,
    NotFound,
    PermissionDenied,
    ValidationFailed,
)
from iclip.common.time import business_today
from iclip.domains.identity.public import Principal, UserProfile
from iclip.domains.tasks.models import (
    REFERENCE_LINK,
    REFERENCE_PENDING,
    REFERENCE_QUEUE_FAILED,
    REFERENCE_READY,
    STATUS_DELIVERED,
    STATUS_DRAFT,
    STATUS_PRODUCING,
    STATUS_SUBMITTED,
    TIKTOK_MAX_VIDEO_BYTES,
    BusinessLine,
    DeliveryVideo,
    DeliveryVideoChoice,
    ProductDraft,
    ProductFacts,
    Task,
    TaskBrand,
    TaskCt,
    TaskDelivery,
    TaskDraft,
    TaskProduct,
    TaskReference,
    TaskStatus,
    UploadedVideo,
    delivery_file_name,
    task_title,
)
from iclip.domains.tasks.reference_videos import ReferenceVideoSource, ReferenceVideoStore
from iclip.domains.tasks.repository import (
    BrandOption,
    CtOption,
    StageOption,
    TaskCounts,
    TaskCursor,
    TaskFilter,
    TaskRepository,
    TaskSubmission,
)
from iclip.domains.tasks.schemas import (
    MAX_BATCH,
    MAX_FEEDBACK_CHARS,
    TaskSort,
    normalize_style_no,
)
from iclip.platform.paging import BAD_CURSOR, MAX_LIST_LIMIT, check_limit

_logger = structlog.stdlib.get_logger(__name__)

MISSING_TASK: Final = "需求单不存在"
MISSING_PRODUCT: Final = "需求单里没有这一款商品"
RACED: Final = "需求单已被他人修改，请刷新后重试"

_CURSOR_SEPARATOR: Final = "|"
_NO_DEADLINE: Final = "-"
_SORTS: Final[frozenset[str]] = frozenset({"new", "old", "due"})
_MAX_NUMBER: Final = 2**63 - 1
_MIB: Final = 1024 * 1024

AttachVerdict = Literal["ok", "missing", "forbidden", "closed"]

StyleGap = Literal["unreadable", "missing"]
"""一款带不出资料的原因：``unreadable`` 是读不到，``missing`` 是商品库里没有这个款号。"""


class StyleFacts(Protocol):
    """按款号带出品牌、CT 与封面，返回的键是传入的款号；只为 ``cover_for`` 里的 ``(款号, 颜色)`` 转存封面，
    取这款这个颜色的第一张图，没有这个颜色的图时取这款的第一张。

    款号资料接口答商品库里没有这个款号时这款为 ``"missing"``；否则资料读不到（款号资料或商品图接口连不上、
    超时）时为 ``"unreadable"``；由调用方决定报错还是降级。来源未配置或这款没有对应资料时字段为空（见
    ``ProductFacts``），未配置款号资料查询时不会是 ``"missing"``。对象存储不可用等其他故障原样抛出。
    """

    async def __call__(
        self,
        principal: Principal,
        style_nos: Sequence[str],
        *,
        cover_for: Collection[tuple[str, str]],
    ) -> Mapping[str, ProductFacts | StyleGap]: ...


class StyleColorsUnavailable(Exception):
    """商品库的颜色读不到（接口连不上或答复不合法）；不等于这款没有颜色。"""


@dataclass(frozen=True, slots=True)
class StyleColor:
    """商品库里一款商品的一个颜色：颜色名与这个颜色在商品库顺序里的第一张图（限时缩略图地址）。"""

    name: str
    image_url: str


class StyleColors(Protocol):
    """按款号取商品库里这款的颜色，颜色名不重复、保持商品库的顺序；查不到这款返回空。

    读不到抛 ``StyleColorsUnavailable``。
    """

    async def __call__(self, style_no: str) -> tuple[StyleColor, ...]: ...


ANY_COLOR: Final = "不限颜色"
COLORS_READ_FAILED: Final = "商品颜色读取失败，请稍后重试"
# 一次批量查颜色时同时在途的查询数
COLOR_CONCURRENCY: Final = 4

STYLE_LOOKUP_FAILED: Final = "商品资料读取失败，请稍后重试"


def _missing_styles(style_nos: Iterable[str]) -> str:
    """商品库里没有这些款号时的报错，款号按给的顺序用顿号连接。"""

    return f"商品库里没有款号 {'、'.join(style_nos)}，请核对款号"


class StyleLookupUnavailable(Conflict):
    """商品库的颜色或品牌与 CT 读不到，或没有配置颜色来源，查不出一款的资料。"""

    code = "style_lookup_unavailable"


@dataclass(frozen=True, slots=True)
class StyleLookup:
    """一款商品此刻在商品库里的资料；``style_no`` 是标准化后的款号，品牌、CT 为空表示这款没有这项资料。"""

    style_no: str
    brand: TaskBrand | None
    ct: TaskCt | None
    colors: tuple[StyleColor, ...]


@dataclass(frozen=True, slots=True)
class BatchProblem:
    """一批需求单里一张的问题。起草时 ``draft`` 是第几张草稿（从 1 起），其余动作 ``number`` 是编号，只给其一；
    按 id 撤回或删除时另带 ``task_id``，单不存在或看不到时没有编号。"""

    error: DomainError
    draft: int | None = None
    number: int | None = None
    task_id: uuid.UUID | None = None

    @property
    def where(self) -> str:
        if self.number is not None:
            return f"#{self.number}"
        return "所选需求单" if self.draft is None else f"第 {self.draft} 张草稿"


class TaskBatchRefused(ValidationFailed):
    """一批需求单里有通不过的，整批都没有执行。``undone`` 是没有执行的动作，``problems`` 按传入顺序逐张列出；
    消息首行说明整批没有执行，其后每行一张。"""

    code = "task_batch_refused"

    def __init__(
        self, undone: Literal["创建", "提交", "撤回", "删除"], problems: Sequence[BatchProblem]
    ) -> None:
        headline = f"本批需求单未{undone}，请处理提示的问题后重试"
        lines = (headline, *(f"{problem.where}：{problem.error}" for problem in problems))
        super().__init__("\n".join(lines))
        self.problems = tuple(problems)


Profiles = Callable[[Collection[uuid.UUID]], Awaitable[Mapping[uuid.UUID, UserProfile]]]


class DeliveryUploads(Protocol):
    """按上传 id 取调用者本人上传的视频；不是本人的、不是视频或没有这条的不在答复里。"""

    async def __call__(
        self, principal: Principal, upload_ids: Sequence[uuid.UUID]
    ) -> Mapping[uuid.UUID, UploadedVideo]: ...


class PublishedDeliveries(Protocol):
    """这些交付版本里有没有正在发布、已排期或已发布的；发布失败或没有发布记录的不算。"""

    async def __call__(self, delivery_ids: Sequence[uuid.UUID]) -> bool: ...


VIDEO_PUBLISHED: Final = "视频正在发布、已排期或已发布，无法撤回交付"
MISSING_FEEDBACK: Final = "请填写修改意见"


class DeliveryUploadsUnconfigured(Conflict):
    """没有配置对象存储，不能上传视频，也就不能交付。"""

    code = "delivery_uploads_unconfigured"


class ReferenceTransfersUnconfigured(Conflict):
    """没有配置参考视频转存（TikHub 或对象存储），不能重试；参考链接照常按普通链接保存。"""

    code = "task_references_unconfigured"


class TaskDraftChanged(Conflict):
    """草稿在调用方读取之后已被保存过，这次保存没有写入。"""

    code = "task_draft_changed"


class TaskDeliveryChanged(Conflict):
    """待验收的那一版不是调用方看到的版本，这次验收、提修改意见或撤回交付没有执行。"""

    code = "task_delivery_changed"


DRAFT_CHANGED: Final = "草稿内容已在其他位置更新，请重新核对后保存"
BATCH_CHANGED: Final = "草稿内容在提交期间有改动，本批需求单未提交，请重新核对后提交"


EnqueueReference = Callable[[uuid.UUID], Awaitable[None]]
"""把一条参考项排进转存队列。"""


@dataclass(frozen=True, slots=True)
class ReferenceTransfers:
    """参考视频转存可用时给服务的两样：``source`` 判定哪些链接要转存，``enqueue`` 排进转存队列。"""

    source: ReferenceVideoSource
    enqueue: EnqueueReference


MISSING_REFERENCE: Final = "需求单里没有这条参考项"
REFERENCE_NOT_FAILED: Final = "只有转存失败的参考视频可以重试"
REFERENCE_WRONG_ROLE: Final = "只有下单人或制作人可以重试转存"
REFERENCE_UNCONFIGURED: Final = "未配置参考视频转存，无法重试"


Action = Literal[
    "read",
    "edit",
    "delete",
    "submit",
    "claim",
    "unclaim",
    "deliver",
    "accept",
    "request_changes",
    "withdraw",
    "withdraw_delivery",
    "images",
    "references",
]

Role = Literal["anyone", "creator", "producer"]


@dataclass(frozen=True, slots=True)
class _Rule:
    role: Role
    statuses: tuple[TaskStatus, ...] | None
    """允许的状态；``None`` 表示不看状态。"""
    wrong_role: str
    wrong_status: str
    started: str | None = None
    """已开始制作的单不能做这个动作时的报错；``None`` 表示不看有没有开始制作。"""


_RULES: Final[Mapping[Action, _Rule]] = {
    "read": _Rule("anyone", None, "", ""),
    "edit": _Rule("creator", (STATUS_DRAFT,), "只有下单人可以修改需求单", "需求单提交后不能再修改"),
    "delete": _Rule("creator", None, "只有下单人可以删除需求单", "", "已开始制作的需求单不能删除"),
    "submit": _Rule("creator", (STATUS_DRAFT,), "只有下单人可以提交需求单", "需求单已提交"),
    "claim": _Rule("anyone", (STATUS_SUBMITTED,), "", "需求单不在待认领状态"),
    "unclaim": _Rule(
        "producer", (STATUS_PRODUCING,), "只有制作人可以放弃认领", "只有进行中的需求单可以放弃认领"
    ),
    "deliver": _Rule(
        "producer", (STATUS_PRODUCING,), "只有制作人可以交付", "只有进行中的需求单可以交付"
    ),
    "accept": _Rule(
        "creator", (STATUS_DELIVERED,), "只有下单人可以验收", "只有待验收的需求单可以验收"
    ),
    "request_changes": _Rule(
        "creator",
        (STATUS_DELIVERED,),
        "只有下单人可以提修改意见",
        "只有待验收的需求单可以提修改意见",
    ),
    "withdraw": _Rule(
        "creator",
        (STATUS_SUBMITTED, STATUS_PRODUCING),
        "只有下单人可以撤回需求单",
        "需求单还是草稿，无需撤回",
        "已开始制作的需求单不能撤回",
    ),
    "withdraw_delivery": _Rule(
        "producer",
        (STATUS_DELIVERED,),
        "只有制作人可以撤回交付",
        "只有待验收的需求单可以撤回交付",
    ),
    "images": _Rule(
        "producer",
        (STATUS_PRODUCING,),
        "只有制作人可以修改产品图",
        "只有进行中的需求单可以修改产品图",
    ),
    "references": _Rule(
        "producer",
        (STATUS_PRODUCING,),
        "只有制作人可以修改参考视频",
        "只有进行中的需求单可以修改参考视频",
    ),
}


_BATCH_LABELS: Final[Mapping[Literal["withdraw", "delete"], Literal["撤回", "删除"]]] = {
    "withdraw": "撤回",
    "delete": "删除",
}


def _plays(task: Task, user_id: uuid.UUID, action: Action) -> bool:
    """``user_id`` 是否担任 ``action`` 要求的角色。"""

    return {
        "anyone": True,
        "creator": task.creator_user_id == user_id,
        "producer": task.producer_user_id == user_id,
    }[_RULES[action].role]


def can_resolve(task: Task, user_id: uuid.UUID) -> bool:
    """``user_id`` 是否担任验收与提修改意见的角色；不看当前状态与交付版本，这两项在执行时另行判定。"""

    return _plays(task, user_id, "accept") and _plays(task, user_id, "request_changes")


def require_deliverable(task: Task, user_id: uuid.UUID, *, size_bytes: int | None = None) -> None:
    """``user_id`` 此刻不能交付 ``task`` 时抛出原因，判定同 ``TaskService.deliver``；给了视频大小时一并按投放
    平台的上限核对。"""

    _guard(task, user_id, "deliver")
    if size_bytes is not None:
        _require_platform_size(task, size_bytes)


def can_take_back(task: Task, user_id: uuid.UUID) -> bool:
    """已提交的 ``task`` 此刻能否由 ``user_id`` 撤回或删除，判定同 ``TaskService.withdraw`` 与 ``delete``。"""

    try:
        _guard(_guard(task, user_id, "withdraw"), user_id, "delete")
    except DomainError:
        return False
    return True


def _guard(
    task: Task | None, user_id: uuid.UUID, action: Action, *, position: int | None = None
) -> Task:
    """按固定顺序判定：看不到 404 → 不是该动作的角色 403 → 已开始制作或状态不允许 409。"""

    if task is None or not task.visible_to(user_id):
        raise NotFound(MISSING_TASK)
    if position is not None and all(product.position != position for product in task.products):
        raise NotFound(MISSING_PRODUCT)
    rule = _RULES[action]
    if not _plays(task, user_id, action):
        raise PermissionDenied(rule.wrong_role)
    if rule.started is not None and task.started_at is not None:
        raise Conflict(rule.started)
    if rule.statuses is not None and task.status not in rule.statuses:
        raise Conflict(rule.wrong_status)
    return task


def _require_platform_size(task: Task, size_bytes: int) -> None:
    if task.targets_tiktok and size_bytes > TIKTOK_MAX_VIDEO_BYTES:
        raise ValidationFailed(
            f"投放平台为 TikTok 的需求单，交付视频不能超过 {TIKTOK_MAX_VIDEO_BYTES // _MIB} MB"
        )


def _pending(task: Task, expected_version: int) -> TaskDelivery:
    """已通过「待验收」判定的单上最新的那一版；不是调用方看到的 ``expected_version`` 时抛
    ``TaskDeliveryChanged``。"""

    pending = task.pending_delivery
    # 待验收的单至少有一版
    assert pending is not None
    if pending.version != expected_version:
        raise TaskDeliveryChanged(
            f"交付内容已更新至第 {pending.version} 版，请查看最新版本后重新确认"
        )
    return pending


def _require_complete(
    colors: Iterable[str],
    business_line: BusinessLine | None,
    description: str,
    deadline: date | None,
    *,
    today: date,
) -> None:
    for index, color in enumerate(colors, start=1):
        if not color:
            raise ValidationFailed(f"须为第 {index} 款商品选择颜色")
    if business_line is None:
        raise ValidationFailed("须选择业务线")
    if not description:
        raise ValidationFailed("须填写需求描述")
    if deadline is None:
        raise ValidationFailed("须填写期望交付日")
    if deadline < today:
        raise ValidationFailed("期望交付日不能早于今天")


async def _per_style[T](
    style_nos: Iterable[str], lookup: Callable[[str], Awaitable[T]]
) -> dict[str, T]:
    """按款号逐个查，同一款号只查一次，同时在途的不超过 ``COLOR_CONCURRENCY`` 个；有一个抛错就取消其余的。"""

    wanted = tuple(dict.fromkeys(style_nos))
    if not wanted:
        return {}
    gate = asyncio.Semaphore(COLOR_CONCURRENCY)

    async def one(style_no: str) -> T:
        async with gate:
            return await lookup(style_no)

    lookups = [asyncio.create_task(one(style_no)) for style_no in wanted]
    try:
        return dict(zip(wanted, await asyncio.gather(*lookups), strict=True))
    finally:
        # 一个款号读不到就不再等其余的；对已完成的查询是空操作
        for pending in lookups:
            pending.cancel()


def _checks_catalog(color: str) -> bool:
    """这个颜色要不要按商品库核对：没填的（草稿可以先不填，提交时另行要求）和「不限颜色」不核对。"""

    return bool(color) and not same_color(color, ANY_COLOR)


def _require_known_colors(
    found: Mapping[str, tuple[StyleColor, ...]], products: Sequence[ProductDraft | TaskProduct]
) -> None:
    """每款要核对的颜色须是 ``found`` 里这款的颜色之一；``found`` 含全部要核对颜色的款号。"""

    for index, product in enumerate(products, start=1):
        style_no, color = product.style_no, product.color
        if not _checks_catalog(color):
            continue
        options = [option.name for option in found[style_no]]
        if any(same_color(color, option) for option in options):
            continue
        if not options:
            raise ValidationFailed(
                f"第 {index} 款商品 {style_no} 在商品库里没有可选颜色，"
                f"确认不限颜色后再填「{ANY_COLOR}」"
            )
        raise ValidationFailed(
            f"第 {index} 款商品 {style_no} 没有颜色「{color}」，可选颜色：{'、'.join(options)}"
        )


_NO_FACTS: Final = ProductFacts(brand=None, ct=None, covers={})


def _style_problems(
    found: Mapping[str, ProductFacts | StyleGap],
    groups: Sequence[Sequence[ProductDraft | TaskProduct]],
) -> list[ValidationFailed | None]:
    """按 ``found`` 判定每组商品的款号是否都在商品库里，按传入顺序给出每组的问题（列出这组里商品库没有的
    款号），都在的为 ``None``；``found`` 含全部款号。任一款读不到时抛 ``ValidationFailed(STYLE_LOOKUP_FAILED)``。
    """

    if "unreadable" in found.values():
        raise ValidationFailed(STYLE_LOOKUP_FAILED)
    problems: list[ValidationFailed | None] = []
    for products in groups:
        missing = dict.fromkeys(
            product.style_no for product in products if found[product.style_no] == "missing"
        )
        problems.append(ValidationFailed(_missing_styles(missing)) if missing else None)
    return problems


def _known(found: Mapping[str, ProductFacts | StyleGap]) -> dict[str, ProductFacts]:
    return {style_no: facts for style_no, facts in found.items() if isinstance(facts, ProductFacts)}


def _submission(task: Task, facts: Mapping[str, ProductFacts], now: datetime) -> TaskSubmission:
    """一张草稿提交时要写入的内容：各款填上 ``facts`` 里带出的品牌、CT 与封面，并生成标题。"""

    products = tuple(
        replace(
            product,
            brand=facts[product.style_no].brand,
            ct=facts[product.style_no].ct,
            cover_url=facts[product.style_no].covers.get(product.color),
        )
        for product in task.products
    )
    return TaskSubmission(
        task_id=task.id,
        expect_updated_at=task.updated_at,
        title=task_title(
            submitted_at=now,
            number=task.number,
            first=products[0],
            platform=task.platform,
            country=task.country,
        ),
        products=products,
    )


def _require_batch_size(count: int) -> None:
    if not 1 <= count <= MAX_BATCH:
        raise ValidationFailed(f"一次须给 1 到 {MAX_BATCH} 张需求单")


def encode_task_cursor(cursor: TaskCursor) -> str:
    deadline = _NO_DEADLINE if cursor.deadline is None else cursor.deadline.isoformat()
    return _CURSOR_SEPARATOR.join((cursor.sort, deadline, str(cursor.number)))


def decode_task_cursor(raw: str, *, sort: TaskSort) -> TaskCursor:
    """游标记着排序方式；与本次请求的 ``sort`` 不一致时按无效游标处理。"""

    parts = raw.split(_CURSOR_SEPARATOR)
    if len(parts) != 3 or parts[0] not in _SORTS or parts[0] != sort:
        raise ValidationFailed(BAD_CURSOR)
    _, deadline_text, number_text = parts
    try:
        deadline = None if deadline_text == _NO_DEADLINE else date.fromisoformat(deadline_text)
        number = int(number_text)
    except ValueError as exc:
        raise ValidationFailed(BAD_CURSOR) from exc
    # 编号存为 bigint，超出范围的值送进查询会让数据库报错。
    if not 0 < number <= _MAX_NUMBER:
        raise ValidationFailed(BAD_CURSOR)
    return TaskCursor(sort=sort, deadline=deadline, number=number)


@dataclass(frozen=True, slots=True)
class TaskPage:
    items: tuple[Task, ...]
    next_cursor: str | None


@dataclass(frozen=True, slots=True)
class TaskPagePosition:
    """一页在列表里的位置：``offset`` 是这一页之前的条数，第一页是 0；``previous_cursor`` 是取上一页的游标，
    上一页是第一页或没有上一页时为 ``None``，有没有上一页看 ``offset`` 是否大于 0。"""

    offset: int
    previous_cursor: str | None


@dataclass(frozen=True, slots=True)
class TaskFilterOptions:
    """``TaskFilterValues`` 换上用户的简介；``users`` 是 ``(简介, 单数)``，调用者排在最前，其余按单数从多到少。"""

    brands: tuple[BrandOption, ...]
    cts: tuple[CtOption, ...]
    users: tuple[tuple[UserProfile, int], ...]
    stages: tuple[StageOption, ...]
    total: int


class TaskService:
    """需求单的全部用例；调用者是每个方法的第一个参数，可见性与角色都在这里判定。"""

    def __init__(
        self,
        repo: TaskRepository,
        *,
        styles: StyleFacts,
        colors: StyleColors | None,
        profiles: Profiles,
        uploads: DeliveryUploads | None,
        published: PublishedDeliveries,
        reference_store: ReferenceVideoStore | None,
        reference_transfers: ReferenceTransfers | None,
    ) -> None:
        self._repo = repo
        self._styles = styles
        self._colors = colors
        self._profiles = profiles
        self._uploads = uploads
        self._published = published
        self._reference_store = reference_store
        self._reference_transfers = reference_transfers

    def _fresh_reference(self, url: str) -> TaskReference:
        """新给的参考地址：我们存储里的直接可用；受支持平台的视频链接在转存可用时排队转存；其余是普通链接。"""

        if self._reference_store is not None and self._reference_store.owns(url):
            source_url, status, stored = None, REFERENCE_READY, url
        else:
            transfers = self._reference_transfers
            queued = transfers is not None and transfers.source.accepts(url)
            source_url, status, stored = url, REFERENCE_PENDING if queued else REFERENCE_LINK, None
        return TaskReference(
            id=uuid.uuid4(),
            source_url=source_url,
            status=status,
            url=stored,
            size_bytes=None,
            duration_ms=None,
            error=None,
            requested_at=None,
        )

    async def _start_transfers(self, task: Task, added: Collection[uuid.UUID]) -> Task:
        """把 ``added`` 里待转存的参考项排进队列。排不进去的记为失败、记日志，保存本身照常成功，这时重读需求单。"""

        transfers = self._reference_transfers
        if transfers is None:
            return task
        refused = False
        for reference in task.references:
            if reference.id not in added or reference.status != REFERENCE_PENDING:
                continue
            try:
                await transfers.enqueue(reference.id)
            except Exception:
                _logger.exception("参考视频转存没能排进队列", reference_id=str(reference.id))
                await self._repo.fail_reference(
                    reference.id,
                    requested_at=None,
                    error=REFERENCE_QUEUE_FAILED,
                    now=datetime.now(UTC),
                )
                refused = True
        if not refused:
            return task
        return await self._repo.get(task.id) or task

    async def create(
        self, principal: Principal, draft: TaskDraft, *, task_id: uuid.UUID, submit: bool
    ) -> tuple[Task, bool]:
        """建草稿，``submit`` 为真时接着提交。返回 ``(需求单, 是否新建)``。

        同一 id 重发：属本人时原样返回已有的单，不改内容也不补提交；属他人时按不存在处理。
        提交时的校验（见 ``_submission_problems``）、带出各款资料都在建单之前做：通不过、商品颜色或资料读不到时
        ``ValidationFailed``，不留下草稿。
        """

        facts: Mapping[str, ProductFacts] = {}
        if submit:
            await self._require_submittable(principal, draft)
            facts = await self._facts(principal, draft.products)
        task, created = await self._repo.create_if_absent(
            task_id,
            creator=principal.user_id,
            draft=draft,
            now=datetime.now(UTC),
            fresh=self._fresh_reference,
        )
        if not created:
            if task.creator_user_id != principal.user_id:
                raise NotFound(MISSING_TASK)
            return task, False
        task = await self._start_transfers(task, {reference.id for reference in task.references})
        if submit:
            task = await self._finish_submit(principal, task, facts)
        return task, True

    async def create_drafts(
        self, principal: Principal, drafts: Sequence[TaskDraft]
    ) -> tuple[Task, ...]:
        """一次建 1～``MAX_BATCH`` 张草稿，按传入顺序返回。

        建之前每张都按提交时的规则校验（见 ``_submission_problems``）；有任何一张通不过时 ``TaskBatchRefused``
        逐张列出，一张都不建。任一款的品牌与 CT 或颜色读不到时 ``ValidationFailed``，同样一张都不建；这一步
        不转存封面。全部草稿在一个事务里写入，写入之后把新的待转存参考项排进队列。
        """

        _require_batch_size(len(drafts))
        checked = await self._submission_problems(principal, drafts)
        problems = [
            BatchProblem(problem, draft=index)
            for index, problem in enumerate(checked, start=1)
            if problem is not None
        ]
        if problems:
            raise TaskBatchRefused("创建", problems)
        created = await self._repo.create_drafts(
            [(uuid.uuid4(), draft) for draft in drafts],
            creator=principal.user_id,
            now=datetime.now(UTC),
            fresh=self._fresh_reference,
        )
        return tuple(
            [
                await self._start_transfers(task, {reference.id for reference in task.references})
                for task in created
            ]
        )

    async def get(self, principal: Principal, task_id: uuid.UUID) -> Task:
        return _guard(await self._repo.get(task_id), principal.user_id, "read")

    async def _by_number(self, number: int) -> Task | None:
        # 编号存为 bigint，超出范围的值送进查询会让数据库报错。
        return await self._repo.get_by_number(number) if 0 < number <= _MAX_NUMBER else None

    async def visible_by_number(self, principal: Principal, number: int) -> Task:
        """按编号取调用者看得到的单；编号不存在或是他人的草稿时 ``NotFound``。"""

        return _guard(await self._by_number(number), principal.user_id, "read")

    async def own_by_number(self, principal: Principal, number: int) -> Task:
        """按编号取调用者自己创建的单（含草稿）；编号不存在或单属于他人都抛 ``NotFound``。"""

        task = await self._by_number(number)
        if task is None or task.creator_user_id != principal.user_id:
            raise NotFound(MISSING_TASK)
        return task

    async def involved_by_number(self, principal: Principal, number: int) -> Task:
        """按编号取调用者创建（含草稿）或正由调用者制作的单；其余与编号不存在一样抛 ``NotFound``。"""

        task = await self._by_number(number)
        if task is None or principal.user_id not in (task.creator_user_id, task.producer_user_id):
            raise NotFound(MISSING_TASK)
        return task

    async def own_by_numbers(
        self, principal: Principal, numbers: Sequence[int]
    ) -> tuple[Task, ...]:
        """按编号批量取调用者自己创建的单（含草稿），按传入顺序返回。

        编号须 1～``MAX_BATCH`` 个且不重复，否则 ``ValidationFailed``；有不存在或属于他人的编号时 ``NotFound``，
        消息列出这些编号。
        """

        found = await self._own_by_numbers(principal, numbers)
        missing = [number for number in numbers if number not in found]
        if missing:
            raise NotFound(f"{MISSING_TASK}：{'、'.join(f'#{number}' for number in missing)}")
        return tuple(found[number] for number in numbers)

    async def _own_by_numbers(
        self, principal: Principal, numbers: Sequence[int]
    ) -> dict[int, Task]:
        _require_batch_size(len(numbers))
        if len(set(numbers)) != len(numbers):
            raise ValidationFailed("需求单编号不能重复")
        found = await self._repo.get_by_numbers(
            [number for number in numbers if 0 < number <= _MAX_NUMBER]
        )
        return {task.number: task for task in found if task.creator_user_id == principal.user_id}

    async def style_facts(
        self, principal: Principal, style_nos: Sequence[str]
    ) -> Mapping[str, ProductFacts]:
        """一次查出这些款号此刻在商品库里的品牌与 CT，不转存封面，供写入之后展示。

        展示用的降级：读不到或商品库里没有的款号给各项为空的资料、不报错，免得写入已成功的调用方以为失败
        而重做。
        """

        found = await self._styles(principal, style_nos, cover_for=())
        return {
            style_no: facts if isinstance(facts, ProductFacts) else _NO_FACTS
            for style_no, facts in found.items()
        }

    async def require_draft_products(
        self, principal: Principal, task: Task, products: Sequence[ProductDraft]
    ) -> Mapping[str, ProductFacts]:
        """把 ``task`` 的商品改成 ``products`` 之前把关，通过时返回各款此刻在商品库里的品牌与 CT，不转存封面。

        先按修改草稿的规则判定这张单（看不到 404、不是下单人 403、不是草稿 409），再按商品库查各款号都在、
        已填的颜色是这款的颜色之一或「不限颜色」（见 ``_catalog_problems``；不查内容齐全，草稿可以先不填）。
        款号不在商品库里、颜色对不上，或品牌与 CT、颜色读不到时 ``ValidationFailed``。``update`` 不调用它，
        网页保存草稿不受商品库接口影响。
        """

        _guard(task, principal.user_id, "edit")
        facts, (problem,) = await self._catalog_problems(principal, [products])
        if problem is not None:
            raise problem
        return facts

    async def lookup_style(self, principal: Principal, style_no: str) -> StyleLookup:
        """查一款商品的品牌、CT 与全部可选颜色；款号先去首尾空格并转大写。

        款号为空或超长 ``ValidationFailed``。没有配置颜色来源时 ``StyleLookupUnavailable``；接着查品牌与 CT：
        商品库里没有这个款号 ``NotFound``，读不到 ``StyleLookupUnavailable``；最后查颜色，颜色来自提交校验用
        的同一个来源，读不到时 ``StyleLookupUnavailable``，不当成没有颜色。
        """

        try:
            key = normalize_style_no(style_no)
        except ValueError as exc:
            raise ValidationFailed(str(exc)) from exc
        if self._colors is None:
            raise StyleLookupUnavailable(STYLE_LOOKUP_FAILED)
        facts = (await self._styles(principal, [key], cover_for=()))[key]
        if facts == "missing":
            raise NotFound(_missing_styles([key]))
        if facts == "unreadable":
            raise StyleLookupUnavailable(STYLE_LOOKUP_FAILED)
        try:
            colors = await self._colors(key)
        except StyleColorsUnavailable as exc:
            raise StyleLookupUnavailable(STYLE_LOOKUP_FAILED) from exc
        return StyleLookup(style_no=key, brand=facts.brand, ct=facts.ct, colors=colors)

    async def style_colors(
        self, style_nos: Iterable[str]
    ) -> Mapping[str, tuple[StyleColor, ...] | None]:
        """按款号批量取商品库此刻的颜色及图，供展示；返回的键是去重后的款号，查不到这款为空元组。

        没有配置颜色来源时全部为 ``None``（启动时已告警）；某款读不到时这款为 ``None`` 并记告警日志，不影响
        其余款号。
        """

        wanted = tuple(dict.fromkeys(style_nos))
        colors = self._colors
        if colors is None:
            return dict.fromkeys(wanted)

        async def readable(style_no: str) -> tuple[StyleColor, ...] | None:
            try:
                return await colors(style_no)
            except StyleColorsUnavailable:
                _logger.warning("商品库颜色读取失败，这款不展示颜色", style_no=style_no)
                return None

        return await _per_style(wanted, readable)

    async def update(
        self,
        principal: Principal,
        task_id: uuid.UUID,
        draft: TaskDraft,
        *,
        expected_updated_at: datetime,
    ) -> Task:
        """整体替换草稿内容，只在草稿的更新时间仍是调用方读到的 ``expected_updated_at`` 时写入，否则
        ``TaskDraftChanged``。

        参考地址与已有参考项逐条对应（见 ``arrange_references``）：对应上的原样保留，原样再保存不会重新转存；
        新的受支持平台视频链接排进转存队列。
        """

        user_id = principal.user_id
        _guard(await self._repo.get(task_id), user_id, "edit")
        saved = await self._repo.save_draft(
            task_id,
            creator=user_id,
            expect_updated_at=expected_updated_at,
            draft=draft,
            now=datetime.now(UTC),
            fresh=self._fresh_reference,
        )
        if saved is None:
            # 重读后按同样的顺序给出原因；仍然可以编辑说明内容在此期间被保存过
            _guard(await self._repo.get(task_id), user_id, "edit")
            raise TaskDraftChanged(DRAFT_CHANGED)
        task, added = saved
        return await self._start_transfers(task, added)

    async def retry_reference(
        self, principal: Principal, task_id: uuid.UUID, reference_id: uuid.UUID
    ) -> Task:
        """把一条转存失败的参考项重新排进转存队列，会再调用一次按次计费的外部服务。

        看不到需求单或单上没有这一条 ``NotFound``；不是下单人或制作人 ``PermissionDenied``；没有配置转存
        ``ReferenceTransfersUnconfigured``；这一条不是失败状态 ``Conflict``。
        """

        user_id = principal.user_id
        task = await self._repo.get(task_id)
        if task is None or not task.visible_to(user_id):
            raise NotFound(MISSING_TASK)
        if all(reference.id != reference_id for reference in task.references):
            raise NotFound(MISSING_REFERENCE)
        if user_id not in (task.creator_user_id, task.producer_user_id):
            raise PermissionDenied(REFERENCE_WRONG_ROLE)
        if self._reference_transfers is None:
            raise ReferenceTransfersUnconfigured(REFERENCE_UNCONFIGURED)
        if not await self._repo.requeue_reference(task_id, reference_id, now=datetime.now(UTC)):
            raise Conflict(REFERENCE_NOT_FAILED)
        requeued = await self._repo.get(task_id)
        if requeued is None:
            raise NotFound(MISSING_TASK)
        return await self._start_transfers(requeued, {reference_id})

    async def delete(self, principal: Principal, task_ids: Sequence[uuid.UUID]) -> None:
        """下单人删除自己的草稿与还没开始制作的单，连同商品与参考项一起删掉，无法恢复。

        整批成功或整批不动，规则与报错同 ``withdraw``。
        """

        user_id = principal.user_id
        await self._require_batch(task_ids, user_id, "delete")
        if not await self._repo.delete(task_ids, creator=user_id):
            await self._lost_batch_race(task_ids, user_id, "delete")

    async def submit(self, principal: Principal, task_id: uuid.UUID) -> Task:
        """提交草稿：先按 ``_submission_problems`` 校验，再带出各款品牌、CT 与封面并生成标题。

        商品颜色或资料读不到时 ``ValidationFailed``，仍是草稿。外部查询与转存在数据库事务之外进行；
        落库时要求草稿在这期间没被改过，否则 409。
        """

        task = _guard(await self._repo.get(task_id), principal.user_id, "submit")
        await self._require_submittable(principal, task)
        facts = await self._facts(principal, task.products)
        return await self._finish_submit(principal, task, facts)

    async def submit_drafts(self, principal: Principal, numbers: Sequence[int]) -> tuple[Task, ...]:
        """把调用者自己的一批草稿正式提交为待认领，按传入顺序返回。

        编号须 1～``MAX_BATCH`` 个且不重复，否则 ``ValidationFailed``。逐张判定不存在或属于他人、不是草稿、
        内容不齐全、款号不在商品库里或颜色不对，有任何一张通不过时 ``TaskBatchRefused`` 逐张列出，一张都不
        提交；商品颜色或资料读不到时 ``ValidationFailed``，同样一张都不提交。款号资料与封面在事务之外查；
        落库时有一张在此期间被改过则整批不提交，答 409。
        """

        user_id = principal.user_id
        found = await self._own_by_numbers(principal, numbers)
        problems: dict[int, DomainError] = {}
        drafts: list[Task] = []
        for number in numbers:
            try:
                task = found.get(number)
                if task is None:
                    raise NotFound(MISSING_TASK)
                drafts.append(_guard(task, user_id, "submit"))
            except DomainError as exc:
                problems[number] = exc
        checked = await self._submission_problems(principal, drafts)
        for task, problem in zip(drafts, checked, strict=True):
            if problem is not None:
                problems[task.number] = problem
        if problems:
            raise TaskBatchRefused(
                "提交",
                [
                    BatchProblem(problems[number], number=number)
                    for number in numbers
                    if number in problems
                ],
            )
        # 每张单分开带出资料：同一款号在一张单里有产品图、在另一张没有时，只有后者要封面
        facts = [await self._facts(principal, task.products) for task in drafts]
        submitted = await self._submit_all(principal, list(zip(drafts, facts, strict=True)))
        if submitted is None:
            raise TaskDraftChanged(BATCH_CHANGED)
        return submitted

    async def _require_submittable(self, principal: Principal, content: TaskDraft | Task) -> None:
        (problem,) = await self._submission_problems(principal, [content])
        if problem is not None:
            raise problem

    async def _submission_problems(
        self, principal: Principal, contents: Sequence[TaskDraft | Task]
    ) -> list[ValidationFailed | None]:
        """提交前的校验，按传入顺序给出每份内容通不过的原因，通过的为 ``None``。

        先查不花钱的内容齐全，齐全的再按商品库查款号与颜色（见 ``_catalog_problems``）。品牌与 CT 或颜色
        读不到时直接抛 ``ValidationFailed``，不放行。
        """

        today = business_today()
        problems: list[ValidationFailed | None] = []
        for content in contents:
            try:
                _require_complete(
                    (product.color for product in content.products),
                    content.business_line,
                    content.description,
                    content.deadline,
                    today=today,
                )
            except ValidationFailed as exc:
                problems.append(exc)
            else:
                problems.append(None)
        complete = [index for index, problem in enumerate(problems) if problem is None]
        _, checked = await self._catalog_problems(
            principal, [contents[index].products for index in complete]
        )
        for index, problem in zip(complete, checked, strict=True):
            problems[index] = problem
        return problems

    async def _catalog_problems(
        self, principal: Principal, groups: Sequence[Sequence[ProductDraft | TaskProduct]]
    ) -> tuple[dict[str, ProductFacts], list[ValidationFailed | None]]:
        """按商品库核对每组商品，返回各款此刻的品牌与 CT（不转存封面），以及按传入顺序每组通不过的原因。

        先查款号都在商品库里（同时带出品牌与 CT），所有组的款号合起来每个只查一次；有不在的组不再查颜色。
        其余组再查颜色（见 ``_color_problems``）。任一款的品牌与 CT 或颜色读不到时直接抛 ``ValidationFailed``。
        """

        found = await self._styles(
            principal,
            [product.style_no for products in groups for product in products],
            cover_for=(),
        )
        problems = _style_problems(found, groups)
        known = [index for index, problem in enumerate(problems) if problem is None]
        checked = await self._color_problems([groups[index] for index in known])
        for index, problem in zip(known, checked, strict=True):
            problems[index] = problem
        return _known(found), problems

    async def _color_problems(
        self, groups: Sequence[Sequence[ProductDraft | TaskProduct]]
    ) -> list[ValidationFailed | None]:
        """按商品库核对每组商品的颜色，按传入顺序给出每组通不过的原因，通过的为 ``None``。

        所有组的款号合起来每个只查一次，只查有要核对颜色的款号；没配置颜色来源时不查、全部通过。
        颜色读不到时直接抛 ``ValidationFailed(COLORS_READ_FAILED)``，不放行。
        """

        if self._colors is None:
            return [None] * len(groups)
        wanted = (
            product.style_no
            for products in groups
            for product in products
            if _checks_catalog(product.color)
        )
        try:
            found = await _per_style(wanted, self._colors)
        except StyleColorsUnavailable as exc:
            raise ValidationFailed(COLORS_READ_FAILED) from exc
        problems: list[ValidationFailed | None] = []
        for products in groups:
            try:
                _require_known_colors(found, products)
            except ValidationFailed as exc:
                problems.append(exc)
            else:
                problems.append(None)
        return problems

    async def _facts(
        self, principal: Principal, products: Sequence[ProductDraft | TaskProduct]
    ) -> Mapping[str, ProductFacts]:
        """校验通过后带出各款的品牌、CT，并为没有产品图的款转存封面。

        有一款读不到，或在校验之后从商品库里消失时 ``ValidationFailed``。
        """

        found = await self._styles(
            principal,
            [product.style_no for product in products],
            cover_for=[
                (product.style_no, product.color) for product in products if not product.image_urls
            ],
        )
        (problem,) = _style_problems(found, [products])
        if problem is not None:
            raise problem
        return _known(found)

    async def _finish_submit(
        self, principal: Principal, task: Task, facts: Mapping[str, ProductFacts]
    ) -> Task:
        """校验已通过、资料已带出的单张提交；落库时草稿已被改过，按 ``_lost_race`` 给出原因。"""

        submitted = await self._submit_all(principal, [(task, facts)])
        if submitted is None:
            return await self._lost_race(task.id, principal.user_id, "submit")
        return submitted[0]

    async def _submit_all(
        self, principal: Principal, tasks: Sequence[tuple[Task, Mapping[str, ProductFacts]]]
    ) -> tuple[Task, ...] | None:
        """校验已通过、各张资料已带出：逐张生成标题，再在一个事务里落库；有一张已被改过时整批不写，返回 ``None``。"""

        now = datetime.now(UTC)
        submissions = [_submission(task, facts, now) for task, facts in tasks]
        return await self._repo.submit(submissions, creator=principal.user_id, now=now)

    async def claim(self, principal: Principal, task_id: uuid.UUID) -> Task:
        user_id = principal.user_id
        _guard(await self._repo.get(task_id), user_id, "claim")
        claimed = await self._repo.claim(task_id, producer=user_id, now=datetime.now(UTC))
        return claimed or await self._lost_race(task_id, user_id, "claim")

    async def unclaim(self, principal: Principal, task_id: uuid.UUID) -> Task:
        """进行中 → 待认领，清空制作人与认领时间。已挂的对话、生成记录、改过的产品图和开始制作的时刻都保留。"""

        user_id = principal.user_id
        _guard(await self._repo.get(task_id), user_id, "unclaim")
        released = await self._repo.unclaim(task_id, producer=user_id, now=datetime.now(UTC))
        return released or await self._lost_race(task_id, user_id, "unclaim")

    async def deliver(
        self,
        principal: Principal,
        task_id: uuid.UUID,
        video: DeliveryVideoChoice,
    ) -> Task:
        """进行中 → 待验收，记为新的一版，版本号是该单已有的最大版本号加 1。

        视频须是调用者本人上传的视频，地址与大小取上传台账里的，不合格 ``ValidationFailed``；投放平台为
        TikTok 的单，视频超过 ``TIKTOK_MAX_VIDEO_BYTES`` 同样 ``ValidationFailed``；文件名见
        ``delivery_file_name``。没有配置对象存储时 ``DeliveryUploadsUnconfigured``。
        """

        user_id = principal.user_id
        task = _guard(await self._repo.get(task_id), user_id, "deliver")
        version = (task.deliveries[-1].version if task.deliveries else 0) + 1
        delivered = await self._repo.deliver(
            task_id,
            delivery=TaskDelivery(
                id=uuid.uuid4(),
                version=version,
                producer_user_id=user_id,
                delivered_at=datetime.now(UTC),
                url=None,
                video=await self._delivery_video(principal, task, version, video),
                outcome=None,
                feedback=None,
                resolved_by=None,
                resolved_at=None,
            ),
        )
        return delivered or await self._lost_race(task_id, user_id, "deliver")

    async def _delivery_video(
        self,
        principal: Principal,
        task: Task,
        version: int,
        video: DeliveryVideoChoice,
    ) -> DeliveryVideo:
        # 进行中的单都已提交过，提交时生成了标题
        title = task.title
        assert title is not None
        if self._uploads is None:
            raise DeliveryUploadsUnconfigured("未配置对象存储，无法交付视频")
        uploaded = (await self._uploads(principal, [video.upload_id])).get(video.upload_id)
        if uploaded is None:
            raise ValidationFailed("视频须为本人上传的视频")
        _require_platform_size(task, uploaded.size_bytes)
        return DeliveryVideo(
            upload_id=video.upload_id,
            url=uploaded.url,
            file_name=delivery_file_name(title, version, video.file_name),
            size_bytes=uploaded.size_bytes,
            duration_ms=video.duration_ms,
        )

    async def accept(
        self, principal: Principal, task_id: uuid.UUID, *, expected_version: int
    ) -> Task:
        """待验收 → 已验收，待验收的那一版记为验收通过。已验收是终态。

        待验收的不是第 ``expected_version`` 版时 ``TaskDeliveryChanged``。
        """

        user_id = principal.user_id
        task = _guard(await self._repo.get(task_id), user_id, "accept")
        pending = _pending(task, expected_version)
        accepted = await self._repo.accept(
            task_id, delivery_id=pending.id, creator=user_id, now=datetime.now(UTC)
        )
        return accepted or await self._lost_race(task_id, user_id, "accept")

    async def request_changes(
        self, principal: Principal, task_id: uuid.UUID, feedback: str, *, expected_version: int
    ) -> Task:
        """待验收 → 进行中，待验收的那一版记下修改意见；制作人再交付即下一版。

        待验收的不是第 ``expected_version`` 版时 ``TaskDeliveryChanged``；意见去掉首尾空白后为空或超过
        ``MAX_FEEDBACK_CHARS`` 个字答 ``ValidationFailed``。
        """

        user_id = principal.user_id
        task = _guard(await self._repo.get(task_id), user_id, "request_changes")
        pending = _pending(task, expected_version)
        text = feedback.strip()
        if not text:
            raise ValidationFailed(MISSING_FEEDBACK)
        if len(text) > MAX_FEEDBACK_CHARS:
            raise ValidationFailed(f"修改意见最长 {MAX_FEEDBACK_CHARS} 个字")
        reopened = await self._repo.request_changes(
            task_id, delivery_id=pending.id, creator=user_id, feedback=text, now=datetime.now(UTC)
        )
        return reopened or await self._lost_race(task_id, user_id, "request_changes")

    async def withdraw(
        self, principal: Principal, task_ids: Sequence[uuid.UUID]
    ) -> tuple[Task, ...]:
        """下单人把还没开始制作的单撤回为草稿，按传入顺序返回；编号不变，标题、制作人与认领时间清空。

        id 须 1～``MAX_BATCH`` 个且不重复，否则 ``ValidationFailed``。开始制作过的（含放弃认领后回到待认领的）
        不能撤回。整批成功或整批不动：只给一张时直接抛那一张的问题，多张时 ``TaskBatchRefused`` 逐张列出。
        """

        user_id = principal.user_id
        await self._require_batch(task_ids, user_id, "withdraw")
        withdrawn = await self._repo.withdraw(task_ids, creator=user_id, now=datetime.now(UTC))
        return withdrawn or await self._lost_batch_race(task_ids, user_id, "withdraw")

    async def _require_batch(
        self,
        task_ids: Sequence[uuid.UUID],
        user_id: uuid.UUID,
        action: Literal["withdraw", "delete"],
    ) -> None:
        _require_batch_size(len(task_ids))
        if len(set(task_ids)) != len(task_ids):
            raise ValidationFailed("需求单不能重复")
        found = {task.id: task for task in await self._repo.get_many(task_ids)}
        problems: list[BatchProblem] = []
        for task_id in task_ids:
            task = found.get(task_id)
            try:
                _guard(task, user_id, action)
            except NotFound as exc:
                problems.append(BatchProblem(exc, task_id=task_id))
            except DomainError as exc:
                number = None if task is None else task.number
                problems.append(BatchProblem(exc, number=number, task_id=task_id))
        if not problems:
            return
        if len(task_ids) == 1:
            raise problems[0].error
        raise TaskBatchRefused(_BATCH_LABELS[action], problems)

    async def _lost_batch_race(
        self,
        task_ids: Sequence[uuid.UUID],
        user_id: uuid.UUID,
        action: Literal["withdraw", "delete"],
    ) -> NoReturn:
        # 同 _lost_race：重读后逐张给出原因，仍然都可做说明期间被改过。
        await self._require_batch(task_ids, user_id, action)
        raise Conflict(RACED)

    async def withdraw_delivery(
        self, principal: Principal, task_id: uuid.UUID, *, expected_version: int
    ) -> Task:
        """待验收 → 进行中，待验收的那一版记为已撤回，留在记录里。

        待验收的不是第 ``expected_version`` 版时 ``TaskDeliveryChanged``；这一版的视频正在发布、已排期或
        已发布时答 409。
        """

        user_id = principal.user_id
        task = _guard(await self._repo.get(task_id), user_id, "withdraw_delivery")
        pending = _pending(task, expected_version)
        if pending.video is not None and await self._published([pending.id]):
            raise Conflict(VIDEO_PUBLISHED)
        reopened = await self._repo.withdraw_delivery(
            task_id, delivery_id=pending.id, producer=user_id, now=datetime.now(UTC)
        )
        return reopened or await self._lost_race(task_id, user_id, "withdraw_delivery")

    async def replace_images(
        self, principal: Principal, task_id: uuid.UUID, position: int, image_urls: Sequence[str]
    ) -> Task:
        """制作人在进行中整组替换某一款的产品图。``position`` 不存在按看不到处理。"""

        task, written = await self._repo.replace_images(
            task_id,
            position=position,
            producer=principal.user_id,
            image_urls=image_urls,
            now=datetime.now(UTC),
        )
        if written and task is not None:
            return task
        _guard(task, principal.user_id, "images", position=position)
        raise Conflict(RACED)

    async def replace_references(
        self, principal: Principal, task_id: uuid.UUID, reference_urls: Sequence[str]
    ) -> Task:
        """制作人在进行中整组替换参考视频。

        与保存草稿同一套规则：已有的那几条按原链接或转存后的地址认出来，原样保留、不重新转存；新链接需要
        转存的排进队列；没给的删除。
        """

        task, added = await self._repo.replace_references(
            task_id,
            producer=principal.user_id,
            urls=reference_urls,
            now=datetime.now(UTC),
            fresh=self._fresh_reference,
        )
        if task is not None and added is not None:
            return await self._start_transfers(task, added)
        _guard(task, principal.user_id, "references")
        raise Conflict(RACED)

    async def list(
        self,
        principal: Principal,
        where: TaskFilter,
        *,
        sort: TaskSort = "new",
        cursor: str | None = None,
        limit: int,
    ) -> TaskPage:
        check_limit(limit)
        after = None if cursor is None else decode_task_cursor(cursor, sort=sort)
        found = await self._repo.list(
            principal.user_id, where, sort=sort, after=after, limit=limit + 1
        )
        items = found[:limit]
        if len(found) <= limit:
            return TaskPage(items=items, next_cursor=None)
        last = items[-1]
        return TaskPage(
            items=items,
            next_cursor=encode_task_cursor(
                TaskCursor(sort=sort, deadline=last.deadline, number=last.number)
            ),
        )

    async def position(
        self,
        principal: Principal,
        where: TaskFilter,
        *,
        sort: TaskSort = "new",
        cursor: str | None,
        limit: int,
    ) -> TaskPagePosition:
        """``list`` 以同样参数取的那一页的位置，按游标算，不按返回的行：游标之后没有行时照样给出。不带游标是
        第一页，不查库。游标无效时 ``ValidationFailed``。"""

        check_limit(limit)
        if cursor is None:
            return TaskPagePosition(offset=0, previous_cursor=None)
        at = decode_task_cursor(cursor, sort=sort)
        found = await self._repo.position(principal.user_id, where, at=at, limit=limit)
        return TaskPagePosition(
            offset=found.offset,
            previous_cursor=None if found.previous is None else encode_task_cursor(found.previous),
        )

    async def by_ids(self, principal: Principal, task_ids: Sequence[uuid.UUID]) -> tuple[Task, ...]:
        """按 id 批量取调用者看得到的单，编号从大到小；看不到的直接略过。"""

        if len(task_ids) > MAX_LIST_LIMIT:
            raise ValidationFailed(f"ids 一次最多 {MAX_LIST_LIMIT} 个")
        found = await self._repo.get_many(task_ids)
        return tuple(task for task in found if task.visible_to(principal.user_id))

    async def delivery_task(self, delivery_id: uuid.UUID) -> Task | None:
        """这一版交付所属的需求单，供发布记录核对；不判定可见性，没有这一版为 ``None``。"""

        return await self._repo.get_by_delivery(delivery_id)

    async def counts(self, principal: Principal) -> TaskCounts:
        return await self._repo.counts(principal.user_id)

    async def filter_options(self, principal: Principal, where: TaskFilter) -> TaskFilterOptions:
        """筛选项与分面计数，口径见 ``TaskFilterValues``。"""

        values = await self._repo.filter_values(principal.user_id, where)
        profiles = await self._profiles([option.user_id for option in values.users])
        return TaskFilterOptions(
            brands=values.brands,
            cts=values.cts,
            users=tuple(
                sorted(
                    ((profiles[option.user_id], option.count) for option in values.users),
                    key=lambda pair: (
                        pair[0].id != principal.user_id,
                        -pair[1],
                        pair[0].display_name,
                        str(pair[0].id),
                    ),
                )
            ),
            stages=values.stages,
            total=values.total,
        )

    async def people(self, tasks: Iterable[Task]) -> Mapping[uuid.UUID, UserProfile]:
        """需求单里出现的人的简介，供输出用：下单人、制作人，以及各版的交付人与结论人。"""

        user_ids: set[uuid.UUID] = set()
        for task in tasks:
            user_ids.add(task.creator_user_id)
            if task.producer_user_id is not None:
                user_ids.add(task.producer_user_id)
            for delivery in task.deliveries:
                user_ids.add(delivery.producer_user_id)
                if delivery.resolved_by is not None:
                    user_ids.add(delivery.resolved_by)
        return await self._profiles(user_ids)

    async def start_production(self, user_id: uuid.UUID, task_id: uuid.UUID) -> AttachVerdict:
        """对话挂到这张单之前调用：只有进行中需求单的制作人可以挂，第一次挂时记下开始制作的时刻。

        ``missing``：不存在或是别人的草稿；``forbidden``：看得到但不是制作人；``closed``：是制作人但需求单
        已不在进行中。
        """

        # 与撤回、删除抢同一行：先记下开始制作的一方成立，另一方落空
        await self._repo.start(task_id, producer=user_id, now=datetime.now(UTC))
        task = await self._repo.get(task_id)
        if task is None or not task.visible_to(user_id):
            return "missing"
        if task.producer_user_id != user_id:
            return "forbidden"
        if task.status != STATUS_PRODUCING:
            return "closed"
        return "ok"

    async def _lost_race(self, task_id: uuid.UUID, user_id: uuid.UUID, action: Action) -> Task:
        # 条件更新落空：重读后按同样的顺序给出原因；仍然判定可做说明期间被改过。
        _guard(await self._repo.get(task_id), user_id, action)
        raise Conflict(RACED)


__all__ = [
    "ANY_COLOR",
    "COLORS_READ_FAILED",
    "COLOR_CONCURRENCY",
    "MISSING_FEEDBACK",
    "MISSING_REFERENCE",
    "MISSING_TASK",
    "REFERENCE_NOT_FAILED",
    "REFERENCE_UNCONFIGURED",
    "REFERENCE_WRONG_ROLE",
    "VIDEO_PUBLISHED",
    "AttachVerdict",
    "BatchProblem",
    "DeliveryUploads",
    "DeliveryUploadsUnconfigured",
    "EnqueueReference",
    "Profiles",
    "PublishedDeliveries",
    "ReferenceTransfers",
    "ReferenceTransfersUnconfigured",
    "StyleColor",
    "StyleColors",
    "StyleColorsUnavailable",
    "StyleFacts",
    "StyleGap",
    "StyleLookup",
    "StyleLookupUnavailable",
    "TaskBatchRefused",
    "TaskDeliveryChanged",
    "TaskDraftChanged",
    "TaskFilterOptions",
    "TaskPage",
    "TaskPagePosition",
    "TaskService",
    "can_resolve",
    "can_take_back",
    "decode_task_cursor",
    "encode_task_cursor",
]
