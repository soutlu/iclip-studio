from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

from iclip.common.errors import Conflict, PermissionDenied, ValidationFailed
from iclip.domains.identity.public import MANAGE_PERMISSION, Principal
from iclip.domains.tasks.models import (
    ACTIVE_STATUSES,
    STATUS_DRAFT,
    STATUS_WITHDRAWN,
    Task,
    TaskCursor,
    TaskStatus,
)
from iclip.domains.tasks.repository import TaskRepository
from iclip.domains.tasks.schemas import (
    TaskCreateIn,
    TaskIn,
    TaskInputs,
)
from iclip.platform.paging import MAX_LIST_LIMIT, check_limit, decode_cursor, encode_cursor

_CONFLICT_RACED = "该需求单已被他人修改，请刷新后重试"


@dataclass(frozen=True, slots=True)
class TaskPage:
    items: tuple[Task, ...]
    next_cursor: str | None
    total: int


def _after(cursor: str | None) -> TaskCursor | None:
    if cursor is None:
        return None
    parsed = decode_cursor(cursor)
    return TaskCursor(created_at=parsed.at, task_id=parsed.uuid_key())


class TaskService:
    def __init__(self, repo: TaskRepository) -> None:
        self._repo = repo

    async def create(self, principal: Principal, body: TaskCreateIn) -> tuple[Task, bool]:
        now = datetime.now(UTC)
        return await self._repo.create_if_absent(
            Task(
                id=body.id or uuid.uuid4(),
                title=body.title,
                status=body.status,
                priority=body.priority,
                deadline=body.deadline,
                creator_user_id=principal.user_id,
                inputs=body.inputs,
                created_at=now,
                updated_at=now,
            )
        )

    async def get(self, task_id: uuid.UUID) -> Task:
        return await self._repo.get(task_id)

    async def list_recent(
        self,
        *,
        status: TaskStatus | None = None,
        assignee_user_id: uuid.UUID | None = None,
        creator_user_id: uuid.UUID | None = None,
        ids: Sequence[uuid.UUID] | None = None,
        limit: int = 20,
        cursor: str | None = None,
    ) -> TaskPage:
        check_limit(limit)
        if ids is not None and len(ids) > MAX_LIST_LIMIT:
            raise ValidationFailed(f"ids 一次最多 {MAX_LIST_LIMIT} 个")
        found = await self._repo.list_recent(
            status=status,
            assignee_user_id=assignee_user_id,
            creator_user_id=creator_user_id,
            ids=ids,
            limit=limit,
            after=_after(cursor),
        )
        last = found[-1] if len(found) == limit else None
        return TaskPage(
            items=found,
            next_cursor=None if last is None else encode_cursor(last.created_at, last.id),
            total=await self._repo.count(
                status=status,
                assignee_user_id=assignee_user_id,
                creator_user_id=creator_user_id,
                ids=ids,
            ),
        )

    async def update(self, principal: Principal, task_id: uuid.UUID, body: TaskIn) -> Task:
        task = await self._repo.get(task_id)
        if task.status == STATUS_WITHDRAWN:
            raise Conflict("已撤回的需求单无法修改")
        if task.status == STATUS_DRAFT:
            _require_creator_or_manager(principal, task, action="修改该草稿")
        else:
            _require_frozen_input_unchanged(task.inputs, body.inputs)

        if _style_nos(body.inputs) != _style_nos(task.inputs):
            raise Conflict("需求单创建后无法增减或更换商品款号")

        saved = await self._repo.save(
            task_id,
            expect=task.status,
            title=body.title,
            priority=body.priority,
            deadline=body.deadline,
            inputs=body.inputs,
        )
        if saved is None:
            raise Conflict(_CONFLICT_RACED)
        return saved

    async def publish(self, principal: Principal, task_id: uuid.UUID) -> Task:
        task = await self._repo.get(task_id)
        _require_status(task, STATUS_DRAFT, action="发布")
        _require_creator_or_manager(principal, task, action="发布该需求单")
        if not _says_what_to_make(task.inputs):
            raise ValidationFailed("发布前须至少填写一项创作信息（创作要求、商品图片或参考素材）")

        published = await self._repo.publish(task_id)
        if published is None:
            raise Conflict(f"发布失败：截止期限须晚于当前时间，或{_CONFLICT_RACED}")
        return published

    async def confirm(self, principal: Principal, task_id: uuid.UUID) -> Task:
        task = await self._repo.get(task_id)
        if task.status not in ACTIVE_STATUSES:
            raise Conflict(f"仅已下发或已确认的需求单支持认领，当前状态为 {task.status}")
        confirmed = await self._repo.confirm(task_id, user_id=principal.user_id)
        if confirmed is None:
            raise Conflict(_CONFLICT_RACED)
        return confirmed

    async def claim(self, task_id: uuid.UUID, user_id: uuid.UUID) -> None:
        await self._repo.confirm(task_id, user_id=user_id)

    async def withdraw(self, task_id: uuid.UUID) -> Task:
        task = await self._repo.get(task_id)
        if task.status not in ACTIVE_STATUSES:
            raise Conflict(f"仅已下发或已确认的需求单支持撤回，当前状态为 {task.status}")
        withdrawn = await self._repo.set_status(
            task_id, expect=task.status, status=STATUS_WITHDRAWN
        )
        if withdrawn is None:
            raise Conflict(_CONFLICT_RACED)
        return withdrawn

    async def delete(self, principal: Principal, task_id: uuid.UUID) -> None:
        task = await self._repo.get(task_id)
        _require_status(task, STATUS_DRAFT, action="删除")
        _require_creator_or_manager(principal, task, action="删除该草稿")
        if not await self._repo.delete(task_id, expect=STATUS_DRAFT):
            raise Conflict(_CONFLICT_RACED)


def _require_status(task: Task, expected: TaskStatus, *, action: str) -> None:
    if task.status != expected:
        raise Conflict(f"仅 {expected} 状态的需求单支持{action}，当前状态为 {task.status}")


def _require_creator_or_manager(principal: Principal, task: Task, *, action: str) -> None:
    if principal.user_id == task.creator_user_id or principal.has(MANAGE_PERMISSION):
        return
    raise PermissionDenied(f"仅需求发起人可{action}")


def _style_nos(inputs: TaskInputs) -> list[str]:
    return [product.style_no for product in inputs.products]


def _require_frozen_input_unchanged(stored: TaskInputs, incoming: TaskInputs) -> None:
    changed = []
    if stored.products != incoming.products:
        changed.append("products")
    for name in ("platform", "video_type", "content_type"):
        if getattr(stored.video_spec, name) != getattr(incoming.video_spec, name):
            changed.append(f"video_spec.{name}")
    if changed:
        raise Conflict(f"需求单已下发，以下创作输入无法修改：{'、'.join(changed)}")


def _says_what_to_make(inputs: TaskInputs) -> bool:
    references = inputs.reference_image_oss_urls
    return bool(
        inputs.creative_requirement.strip()
        or any(product.image_oss_urls for product in inputs.products)
        or references.model
        or references.outfit
        or references.prop
        or inputs.reference_video_oss_url
    )


__all__ = ["TaskPage", "TaskService"]
