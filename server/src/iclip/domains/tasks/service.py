from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime
from typing import Final, Literal, Protocol

from iclip.common.errors import Conflict, NotFound, PermissionDenied, ValidationFailed
from iclip.domains.identity.public import Principal, UserProfile
from iclip.domains.tasks.models import (
    BUSINESS_TIMEZONE,
    STATUS_DELIVERED,
    STATUS_DRAFT,
    STATUS_PRODUCING,
    STATUS_SUBMITTED,
    DeliveryVideo,
    DeliveryVideoChoice,
    ProductFacts,
    Task,
    TaskBrand,
    TaskCt,
    TaskDraft,
    TaskStatus,
    UploadedVideo,
    delivery_file_names,
    task_title,
)
from iclip.domains.tasks.repository import (
    ListScope,
    TaskCounts,
    TaskCursor,
    TaskFilter,
    TaskRepository,
)
from iclip.domains.tasks.schemas import TaskSort
from iclip.platform.paging import BAD_CURSOR, MAX_LIST_LIMIT, check_limit

MISSING_TASK: Final = "需求单不存在"
MISSING_PRODUCT: Final = "需求单里没有这一款商品"
RACED: Final = "需求单已被他人修改，请刷新后重试"

_CURSOR_SEPARATOR: Final = "|"
_NO_DEADLINE: Final = "-"
_SORTS: Final[frozenset[str]] = frozenset({"new", "old", "due"})
_MAX_NUMBER: Final = 2**63 - 1

AttachVerdict = Literal["ok", "missing", "forbidden", "closed"]


class StyleFacts(Protocol):
    """按款号带出品牌、CT 与封面；只为 ``cover_for`` 里的款号转存封面，返回的键是传入的款号。

    款号资料或商品图来源不可用时对应字段为空；对象存储不可用等其他故障原样抛出。
    """

    async def __call__(
        self, principal: Principal, style_nos: Sequence[str], *, cover_for: Collection[str]
    ) -> Mapping[str, ProductFacts]: ...


Profiles = Callable[[Collection[uuid.UUID]], Awaitable[Mapping[uuid.UUID, UserProfile]]]


class DeliveryUploads(Protocol):
    """按上传 id 取调用者本人上传的视频；不是本人的、不是视频或没有这条的不在答复里。"""

    async def __call__(
        self, principal: Principal, upload_ids: Sequence[uuid.UUID]
    ) -> Mapping[uuid.UUID, UploadedVideo]: ...


class PublishedDeliveries(Protocol):
    """这些交付视频里有没有正在发布或已发布的；发布失败或没有发布记录的不算。"""

    async def __call__(self, delivery_video_ids: Sequence[uuid.UUID]) -> bool: ...


VIDEOS_PUBLISHED: Final = "有视频已发布，不能撤回交付"


class DeliveryUploadsUnconfigured(Conflict):
    """没有配置对象存储，交付不收视频；只填交付链接不受影响。"""

    code = "delivery_uploads_unconfigured"


Action = Literal[
    "read",
    "edit",
    "delete",
    "submit",
    "claim",
    "unclaim",
    "deliver",
    "withdraw",
    "withdraw_delivery",
    "images",
]

Role = Literal["anyone", "creator", "producer", "not_creator"]


@dataclass(frozen=True, slots=True)
class _Rule:
    role: Role
    status: TaskStatus | None
    wrong_role: str
    wrong_status: str


_RULES: Final[Mapping[Action, _Rule]] = {
    "read": _Rule("anyone", None, "", ""),
    "edit": _Rule("creator", STATUS_DRAFT, "只有下单人可以修改需求单", "需求单提交后不能再修改"),
    "delete": _Rule("creator", STATUS_DRAFT, "只有下单人可以删除草稿", "只有草稿可以删除"),
    "submit": _Rule("creator", STATUS_DRAFT, "只有下单人可以提交需求单", "需求单已提交"),
    "claim": _Rule(
        "not_creator", STATUS_SUBMITTED, "不能认领自己提交的需求单", "需求单不在待认领状态"
    ),
    "unclaim": _Rule(
        "producer", STATUS_PRODUCING, "只有制作人可以放弃认领", "只有进行中的需求单可以放弃认领"
    ),
    "deliver": _Rule(
        "producer", STATUS_PRODUCING, "只有制作人可以交付", "只有进行中的需求单可以交付"
    ),
    "withdraw": _Rule(
        "creator", STATUS_SUBMITTED, "只有下单人可以撤回需求单", "只有待认领的需求单可以撤回"
    ),
    "withdraw_delivery": _Rule(
        "producer", STATUS_DELIVERED, "只有制作人可以撤回交付", "只有已交付的需求单可以撤回交付"
    ),
    "images": _Rule(
        "producer",
        STATUS_PRODUCING,
        "只有制作人可以修改产品图",
        "只有进行中的需求单可以修改产品图",
    ),
}


def _guard(
    task: Task | None, user_id: uuid.UUID, action: Action, *, position: int | None = None
) -> Task:
    """按固定顺序判定：看不到 404 → 不是该动作的角色 403 → 状态不允许 409。"""

    if task is None or not task.visible_to(user_id):
        raise NotFound(MISSING_TASK)
    if position is not None and all(product.position != position for product in task.products):
        raise NotFound(MISSING_PRODUCT)
    rule = _RULES[action]
    allowed = {
        "anyone": True,
        "creator": task.creator_user_id == user_id,
        "producer": task.producer_user_id == user_id,
        "not_creator": task.creator_user_id != user_id,
    }[rule.role]
    if not allowed:
        raise PermissionDenied(rule.wrong_role)
    if rule.status is not None and task.status != rule.status:
        raise Conflict(rule.wrong_status)
    return task


def _today() -> date:
    return datetime.now(UTC).astimezone(BUSINESS_TIMEZONE).date()


def _require_complete(
    colors: Iterable[str], description: str, deadline: date | None, *, today: date
) -> None:
    for index, color in enumerate(colors, start=1):
        if not color:
            raise ValidationFailed(f"提交前须为第 {index} 款商品选择颜色")
    if not description:
        raise ValidationFailed("提交前须填写需求描述")
    if deadline is None:
        raise ValidationFailed("提交前须填写期望交付日")
    if deadline < today:
        raise ValidationFailed("期望交付日不能早于今天")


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
class TaskFilterOptions:
    brands: tuple[TaskBrand, ...]
    cts: tuple[TaskCt, ...]
    requesters: tuple[UserProfile, ...]


class TaskService:
    """需求单的全部用例；调用者是每个方法的第一个参数，可见性与角色都在这里判定。"""

    def __init__(
        self,
        repo: TaskRepository,
        *,
        styles: StyleFacts,
        profiles: Profiles,
        uploads: DeliveryUploads | None,
        published: PublishedDeliveries,
    ) -> None:
        self._repo = repo
        self._styles = styles
        self._profiles = profiles
        self._uploads = uploads
        self._published = published

    async def create(
        self, principal: Principal, draft: TaskDraft, *, task_id: uuid.UUID, submit: bool
    ) -> tuple[Task, bool]:
        """建草稿，``submit`` 为真时接着提交。返回 ``(需求单, 是否新建)``。

        同一 id 重发：属本人时原样返回已有的单，不改内容也不补提交；属他人时按不存在处理。
        """

        if submit:
            _require_complete(
                (product.color for product in draft.products),
                draft.description,
                draft.deadline,
                today=_today(),
            )
        task, created = await self._repo.create_if_absent(
            task_id, creator=principal.user_id, draft=draft, now=datetime.now(UTC)
        )
        if not created:
            if task.creator_user_id != principal.user_id:
                raise NotFound(MISSING_TASK)
            return task, False
        if submit:
            task = await self._submit(principal, task)
        return task, True

    async def get(self, principal: Principal, task_id: uuid.UUID) -> Task:
        return _guard(await self._repo.get(task_id), principal.user_id, "read")

    async def own_by_number(self, principal: Principal, number: int) -> Task:
        """按编号取调用者自己创建的单（含草稿）；编号不存在或单属于他人都抛 ``NotFound``。"""

        # 编号存为 bigint，超出范围的值送进查询会让数据库报错。
        task = await self._repo.get_by_number(number) if 0 < number <= _MAX_NUMBER else None
        if task is None or task.creator_user_id != principal.user_id:
            raise NotFound(MISSING_TASK)
        return task

    async def update(self, principal: Principal, task_id: uuid.UUID, draft: TaskDraft) -> Task:
        """整体替换草稿内容。"""

        user_id = principal.user_id
        _guard(await self._repo.get(task_id), user_id, "edit")
        saved = await self._repo.save_draft(
            task_id, creator=user_id, draft=draft, now=datetime.now(UTC)
        )
        return saved or await self._lost_race(task_id, user_id, "edit")

    async def delete(self, principal: Principal, task_id: uuid.UUID) -> None:
        user_id = principal.user_id
        _guard(await self._repo.get(task_id), user_id, "delete")
        if not await self._repo.delete_draft(task_id, creator=user_id):
            await self._lost_race(task_id, user_id, "delete")

    async def submit(self, principal: Principal, task_id: uuid.UUID) -> Task:
        """提交草稿：带出各款品牌、CT 与封面并生成标题。

        外部查询与转存在数据库事务之外进行；落库时要求草稿在这期间没被改过，否则 409。
        """

        task = _guard(await self._repo.get(task_id), principal.user_id, "submit")
        return await self._submit(principal, task)

    async def _submit(self, principal: Principal, task: Task) -> Task:
        now = datetime.now(UTC)
        _require_complete(
            (product.color for product in task.products),
            task.description,
            task.deadline,
            today=now.astimezone(BUSINESS_TIMEZONE).date(),
        )
        facts = await self._styles(
            principal,
            [product.style_no for product in task.products],
            cover_for=[product.style_no for product in task.products if not product.image_urls],
        )
        products = tuple(
            replace(
                product,
                brand=facts[product.style_no].brand,
                ct=facts[product.style_no].ct,
                cover_url=facts[product.style_no].cover_url,
            )
            for product in task.products
        )
        submitted = await self._repo.submit(
            task.id,
            creator=principal.user_id,
            expect_updated_at=task.updated_at,
            title=task_title(
                submitted_at=now,
                number=task.number,
                first=products[0],
                platform=task.platform,
                country=task.country,
            ),
            products=products,
            now=now,
        )
        return submitted or await self._lost_race(task.id, principal.user_id, "submit")

    async def claim(self, principal: Principal, task_id: uuid.UUID) -> Task:
        user_id = principal.user_id
        _guard(await self._repo.get(task_id), user_id, "claim")
        claimed = await self._repo.claim(task_id, producer=user_id, now=datetime.now(UTC))
        return claimed or await self._lost_race(task_id, user_id, "claim")

    async def unclaim(self, principal: Principal, task_id: uuid.UUID) -> Task:
        """进行中 → 待认领，清空制作人与认领时间。已挂的对话、生成记录和改过的产品图都保留。"""

        user_id = principal.user_id
        _guard(await self._repo.get(task_id), user_id, "unclaim")
        released = await self._repo.unclaim(task_id, producer=user_id, now=datetime.now(UTC))
        return released or await self._lost_race(task_id, user_id, "unclaim")

    async def deliver(
        self,
        principal: Principal,
        task_id: uuid.UUID,
        videos: Sequence[DeliveryVideoChoice],
        delivery_url: str | None,
    ) -> Task:
        """进行中 → 已交付。视频与链接至少一项已在入参层查过。

        每个视频须是调用者本人上传的视频，地址与大小取上传台账里的；有一个不合格整单 ``ValidationFailed``。
        文件名按需求单标题生成（见 ``delivery_file_names``）。没有配置对象存储时带视频的交付答
        ``DeliveryUploadsUnconfigured``。
        """

        user_id = principal.user_id
        task = _guard(await self._repo.get(task_id), user_id, "deliver")
        delivered = await self._repo.deliver(
            task_id,
            producer=user_id,
            videos=await self._delivery_videos(principal, task.title, videos),
            delivery_url=delivery_url,
            now=datetime.now(UTC),
        )
        return delivered or await self._lost_race(task_id, user_id, "deliver")

    async def _delivery_videos(
        self, principal: Principal, title: str | None, videos: Sequence[DeliveryVideoChoice]
    ) -> tuple[DeliveryVideo, ...]:
        if not videos:
            return ()
        # 进行中的单都已提交过，提交时生成了标题
        assert title is not None
        if self._uploads is None:
            raise DeliveryUploadsUnconfigured("未配置对象存储，无法交付视频；请改为填写交付链接")
        found = await self._uploads(principal, [video.upload_id for video in videos])
        names = delivery_file_names(title, [video.file_name for video in videos])
        resolved: list[DeliveryVideo] = []
        for index, (video, name) in enumerate(zip(videos, names, strict=True), start=1):
            uploaded = found.get(video.upload_id)
            if uploaded is None:
                raise ValidationFailed(f"第 {index} 个视频须为本人上传的视频")
            resolved.append(
                DeliveryVideo(
                    id=uuid.uuid4(),
                    upload_id=video.upload_id,
                    url=uploaded.url,
                    file_name=name,
                    size_bytes=uploaded.size_bytes,
                    duration_ms=video.duration_ms,
                )
            )
        return tuple(resolved)

    async def withdraw(self, principal: Principal, task_id: uuid.UUID) -> Task:
        user_id = principal.user_id
        _guard(await self._repo.get(task_id), user_id, "withdraw")
        withdrawn = await self._repo.withdraw(task_id, creator=user_id, now=datetime.now(UTC))
        return withdrawn or await self._lost_race(task_id, user_id, "withdraw")

    async def withdraw_delivery(self, principal: Principal, task_id: uuid.UUID) -> Task:
        """已交付 → 进行中，清空交付视频、交付链接与交付时间。有视频正在发布或已发布时答 409。"""

        user_id = principal.user_id
        task = _guard(await self._repo.get(task_id), user_id, "withdraw_delivery")
        if task.delivery_videos and await self._published(
            [video.id for video in task.delivery_videos]
        ):
            raise Conflict(VIDEOS_PUBLISHED)
        reopened = await self._repo.withdraw_delivery(
            task_id, producer=user_id, now=datetime.now(UTC)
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

    async def by_ids(self, principal: Principal, task_ids: Sequence[uuid.UUID]) -> tuple[Task, ...]:
        """按 id 批量取调用者看得到的单，编号从大到小；看不到的直接略过。"""

        if len(task_ids) > MAX_LIST_LIMIT:
            raise ValidationFailed(f"ids 一次最多 {MAX_LIST_LIMIT} 个")
        found = await self._repo.get_many(task_ids)
        return tuple(task for task in found if task.visible_to(principal.user_id))

    async def delivery_video_task(self, video_id: uuid.UUID) -> Task | None:
        """交付视频所属的需求单，供发布记录核对；不判定可见性，没有这个交付视频为 ``None``。"""

        return await self._repo.get_by_delivery_video(video_id)

    async def counts(self, principal: Principal) -> TaskCounts:
        return await self._repo.counts(principal.user_id)

    async def filter_options(self, principal: Principal, scope: ListScope) -> TaskFilterOptions:
        values = await self._repo.filter_values(principal.user_id, scope)
        profiles = await self._profiles(values.requester_ids)
        return TaskFilterOptions(
            brands=values.brands,
            cts=values.cts,
            requesters=tuple(
                sorted(
                    (profiles[user_id] for user_id in values.requester_ids),
                    key=lambda profile: (profile.display_name, str(profile.id)),
                )
            ),
        )

    async def people(self, tasks: Iterable[Task]) -> Mapping[uuid.UUID, UserProfile]:
        """需求单里出现的下单人与制作人的简介，供输出用。"""

        user_ids = {
            user_id
            for task in tasks
            for user_id in (task.creator_user_id, task.producer_user_id)
            if user_id is not None
        }
        return await self._profiles(user_ids)

    async def attach_verdict(self, user_id: uuid.UUID, task_id: uuid.UUID) -> AttachVerdict:
        """对话能否挂到这张单：只有进行中需求单的制作人可以挂。

        ``missing``：不存在或是别人的草稿；``forbidden``：看得到但不是制作人；``closed``：是制作人但需求单
        已不在进行中。
        """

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
    "MISSING_TASK",
    "VIDEOS_PUBLISHED",
    "AttachVerdict",
    "DeliveryUploads",
    "DeliveryUploadsUnconfigured",
    "Profiles",
    "PublishedDeliveries",
    "StyleFacts",
    "TaskFilterOptions",
    "TaskPage",
    "TaskService",
    "decode_task_cursor",
    "encode_task_cursor",
]
