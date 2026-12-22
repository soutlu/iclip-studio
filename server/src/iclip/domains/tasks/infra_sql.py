from __future__ import annotations

import uuid
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import replace
from datetime import date, datetime, time, timedelta
from typing import Any

from sqlalchemy import (
    BigInteger,
    Column,
    ColumnElement,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    MetaData,
    PrimaryKeyConstraint,
    Select,
    Table,
    Text,
    Uuid,
    and_,
    delete,
    exists,
    func,
    insert,
    not_,
    or_,
    select,
    text,
    union,
    update,
)
from sqlalchemy import Sequence as DbSequence
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.engine.row import RowMapping
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from iclip.common.time import BUSINESS_TIMEZONE
from iclip.domains.tasks.models import (
    OUTCOME_ACCEPTED,
    OUTCOME_CHANGES_REQUESTED,
    OUTCOME_WITHDRAWN,
    REFERENCE_FAILED,
    REFERENCE_INTERRUPTED,
    REFERENCE_PENDING,
    REFERENCE_QUEUED_TIMEOUT,
    REFERENCE_READY,
    REFERENCE_STALLED_AFTER,
    STATUS_ACCEPTED,
    STATUS_DELIVERED,
    STATUS_DRAFT,
    STATUS_PRODUCING,
    STATUS_SUBMITTED,
    DeliveryVideo,
    Task,
    TaskBrand,
    TaskCt,
    TaskDelivery,
    TaskDraft,
    TaskProduct,
    TaskReference,
    arrange_references,
)
from iclip.domains.tasks.repository import (
    BrandOption,
    CtOption,
    NewReference,
    ReferenceClaim,
    StageOption,
    TaskCounts,
    TaskCursor,
    TaskFilter,
    TaskFilterValues,
    TaskPosition,
    TaskSubmission,
    UserOption,
)
from iclip.domains.tasks.schemas import LISTED_STAGES, ListedStage, TaskScope, TaskSort
from iclip.platform.db.like import LIKE_ESCAPE, contains_pattern
from iclip.platform.db.schema import DB_SCHEMA

metadata_obj = MetaData(schema=DB_SCHEMA)

task_number_seq = DbSequence("task_number_seq", start=10001, metadata=metadata_obj)

tasks_table = Table(
    "tasks",
    metadata_obj,
    Column("id", Uuid, primary_key=True),
    Column(
        "number",
        BigInteger,
        server_default=task_number_seq.next_value(),
        nullable=False,
    ),
    Column("status", Text, nullable=False),
    Column("title", Text, nullable=True),
    Column(
        "creator_user_id",
        Uuid,
        ForeignKey(f"{DB_SCHEMA}.users.id", ondelete="restrict"),
        nullable=False,
    ),
    Column(
        "producer_user_id",
        Uuid,
        ForeignKey(f"{DB_SCHEMA}.users.id", ondelete="restrict"),
        nullable=True,
    ),
    Column("delivery_type", Text, nullable=False),
    Column("production_method", Text, nullable=False),
    Column("business_line", Text, nullable=True),
    Column("deadline", Date, nullable=True),
    Column("description", Text, nullable=False, server_default=""),
    Column("country", Text, nullable=False, server_default="US"),
    Column("platform", Text, nullable=True),
    Column("duration_seconds", Integer, nullable=True),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("updated_at", DateTime(timezone=True), nullable=False),
    Column("submitted_at", DateTime(timezone=True), nullable=True),
    Column("claimed_at", DateTime(timezone=True), nullable=True),
    Column("started_at", DateTime(timezone=True), nullable=True),
)

_T = tasks_table.c

Index("ix_tasks_number", _T.number, unique=True)
Index("ix_tasks_creator", _T.creator_user_id, _T.number)
Index(
    "ix_tasks_producer",
    _T.producer_user_id,
    _T.number,
    postgresql_where=_T.producer_user_id.isnot(None),
)

task_products_table = Table(
    "task_products",
    metadata_obj,
    Column(
        "task_id",
        Uuid,
        ForeignKey(f"{DB_SCHEMA}.tasks.id", ondelete="cascade"),
        nullable=False,
    ),
    Column("position", Integer, nullable=False),
    Column("style_no", Text, nullable=False),
    Column("color", Text, nullable=False, server_default=""),
    Column("image_urls", JSONB, nullable=False, server_default=text("'[]'::jsonb")),
    Column("brand_id", BigInteger, nullable=True),
    Column("brand_name", Text, nullable=True),
    Column("ct_code", Text, nullable=True),
    Column("ct_name", Text, nullable=True),
    Column("cover_url", Text, nullable=True),
    PrimaryKeyConstraint("task_id", "position"),
)

_P = task_products_table.c

Index("ix_task_products_style", _P.style_no)

# 一次交付一行。上传台账属另一个模块，``upload_id`` 不设外键；视频地址与大小在交付时从台账抄过来，
# 没带视频时视频五列都为空，带视频时只有 ``duration_ms`` 可以为空。
task_deliveries_table = Table(
    "task_deliveries",
    metadata_obj,
    Column("id", Uuid, primary_key=True),
    Column(
        "task_id",
        Uuid,
        ForeignKey(f"{DB_SCHEMA}.tasks.id", ondelete="cascade"),
        nullable=False,
    ),
    Column("version", Integer, nullable=False),
    Column(
        "producer_user_id",
        Uuid,
        ForeignKey(f"{DB_SCHEMA}.users.id", ondelete="restrict"),
        nullable=False,
    ),
    Column("delivered_at", DateTime(timezone=True), nullable=False),
    Column("delivery_url", Text, nullable=True),
    Column("upload_id", Uuid, nullable=True),
    Column("video_url", Text, nullable=True),
    Column("file_name", Text, nullable=True),
    Column("size_bytes", BigInteger, nullable=True),
    Column("duration_ms", Integer, nullable=True),
    Column("outcome", Text, nullable=True),
    Column("feedback", Text, nullable=True),
    Column(
        "resolved_by",
        Uuid,
        ForeignKey(f"{DB_SCHEMA}.users.id", ondelete="restrict"),
        nullable=True,
    ),
    Column("resolved_at", DateTime(timezone=True), nullable=True),
)

_D = task_deliveries_table.c

Index("ix_task_deliveries_task", _D.task_id, _D.version, unique=True)

# 参考项一条一行。保存时按传入顺序改 position，期间会有同号，所以 (task_id, position) 不设唯一。
task_references_table = Table(
    "task_references",
    metadata_obj,
    Column("id", Uuid, primary_key=True),
    Column(
        "task_id",
        Uuid,
        ForeignKey(f"{DB_SCHEMA}.tasks.id", ondelete="cascade"),
        nullable=False,
    ),
    Column("position", Integer, nullable=False),
    Column("source_url", Text, nullable=True),
    Column("status", Text, nullable=False),
    Column("url", Text, nullable=True),
    Column("size_bytes", BigInteger, nullable=True),
    Column("duration_ms", Integer, nullable=True),
    Column("error", Text, nullable=True),
    Column("requested_at", DateTime(timezone=True), nullable=True),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("updated_at", DateTime(timezone=True), nullable=False),
)

_R = task_references_table.c

Index("ix_task_references_task", _R.task_id, _R.position)
Index(
    "ix_task_references_pending",
    _R.requested_at,
    postgresql_where=text(f"status = '{REFERENCE_PENDING}'"),
)


def _product(mapping: RowMapping) -> TaskProduct:
    brand_id, brand_name = mapping["brand_id"], mapping["brand_name"]
    ct_code, ct_name = mapping["ct_code"], mapping["ct_name"]
    return TaskProduct(
        position=mapping["position"],
        style_no=mapping["style_no"],
        color=mapping["color"],
        image_urls=tuple(mapping["image_urls"]),
        brand=None if brand_id is None else TaskBrand(id=brand_id, name=brand_name or ""),
        ct=None if ct_code is None else TaskCt(code=ct_code, name=ct_name or ""),
        cover_url=mapping["cover_url"],
    )


def _delivery(mapping: RowMapping) -> TaskDelivery:
    upload_id = mapping["upload_id"]
    return TaskDelivery(
        id=mapping["id"],
        version=mapping["version"],
        producer_user_id=mapping["producer_user_id"],
        delivered_at=mapping["delivered_at"],
        url=mapping["delivery_url"],
        video=None
        if upload_id is None
        else DeliveryVideo(
            upload_id=upload_id,
            url=mapping["video_url"],
            file_name=mapping["file_name"],
            size_bytes=mapping["size_bytes"],
            duration_ms=mapping["duration_ms"],
        ),
        outcome=mapping["outcome"],
        feedback=mapping["feedback"],
        resolved_by=mapping["resolved_by"],
        resolved_at=mapping["resolved_at"],
    )


def _delivery_row(task_id: uuid.UUID, delivery: TaskDelivery) -> dict[str, Any]:
    video = delivery.video
    return {
        "id": delivery.id,
        "task_id": task_id,
        "version": delivery.version,
        "producer_user_id": delivery.producer_user_id,
        "delivered_at": delivery.delivered_at,
        "delivery_url": delivery.url,
        "upload_id": None if video is None else video.upload_id,
        "video_url": None if video is None else video.url,
        "file_name": None if video is None else video.file_name,
        "size_bytes": None if video is None else video.size_bytes,
        "duration_ms": None if video is None else video.duration_ms,
        "outcome": delivery.outcome,
        "feedback": delivery.feedback,
        "resolved_by": delivery.resolved_by,
        "resolved_at": delivery.resolved_at,
    }


def _reference(mapping: RowMapping) -> TaskReference:
    return TaskReference(
        id=mapping["id"],
        source_url=mapping["source_url"],
        status=mapping["status"],
        url=mapping["url"],
        size_bytes=mapping["size_bytes"],
        duration_ms=mapping["duration_ms"],
        error=mapping["error"],
        requested_at=mapping["requested_at"],
    )


def _reference_row(
    task_id: uuid.UUID, position: int, reference: TaskReference, now: datetime
) -> dict[str, Any]:
    return {
        "id": reference.id,
        "task_id": task_id,
        "position": position,
        "source_url": reference.source_url,
        "status": reference.status,
        "url": reference.url,
        "size_bytes": reference.size_bytes,
        "duration_ms": reference.duration_ms,
        "error": reference.error,
        "requested_at": reference.requested_at,
        "created_at": now,
        "updated_at": now,
    }


async def _place_references(
    conn: AsyncConnection,
    task_id: uuid.UUID,
    existing: Sequence[TaskReference],
    urls: Sequence[str],
    *,
    fresh: NewReference,
    now: datetime,
) -> frozenset[uuid.UUID]:
    """按 ``arrange_references`` 写参考项：删掉没对应上的，保留的只改顺序，新的插入。返回新建的 id。"""

    arranged = arrange_references(existing, urls, fresh=fresh)
    if arranged.dropped:
        await conn.execute(delete(task_references_table).where(_R.id.in_(arranged.dropped)))
    added = [
        _reference_row(task_id, position, reference, now)
        for position, reference in enumerate(arranged.order)
        if reference.id in arranged.added
    ]
    for position, reference in enumerate(arranged.order):
        if reference.id not in arranged.added:
            await conn.execute(
                update(task_references_table).where(_R.id == reference.id).values(position=position)
            )
    if added:
        await conn.execute(insert(task_references_table), added)
    return arranged.added


def _requested(requested_at: datetime | None) -> ColumnElement[bool]:
    return _R.requested_at.is_(None) if requested_at is None else _R.requested_at == requested_at


class _Stale(Exception):
    """条件更新在事务中途落空（要下结论的那一版已不是待处理状态，或批量提交里有一张已变），回滚整个事务。"""


def _task(
    mapping: RowMapping,
    products: Iterable[TaskProduct],
    references: Iterable[TaskReference],
    deliveries: Iterable[TaskDelivery],
    *,
    published: bool,
) -> Task:
    return Task(
        id=mapping["id"],
        number=mapping["number"],
        status=mapping["status"],
        title=mapping["title"],
        creator_user_id=mapping["creator_user_id"],
        producer_user_id=mapping["producer_user_id"],
        products=tuple(products),
        delivery_type=mapping["delivery_type"],
        production_method=mapping["production_method"],
        business_line=mapping["business_line"],
        deadline=mapping["deadline"],
        description=mapping["description"],
        country=mapping["country"],
        platform=mapping["platform"],
        duration_seconds=mapping["duration_seconds"],
        references=tuple(references),
        deliveries=tuple(deliveries),
        created_at=mapping["created_at"],
        updated_at=mapping["updated_at"],
        submitted_at=mapping["submitted_at"],
        claimed_at=mapping["claimed_at"],
        started_at=mapping["started_at"],
        published=published,
    )


def _draft_values(draft: TaskDraft) -> dict[str, Any]:
    return {
        "delivery_type": draft.delivery_type,
        "production_method": draft.production_method,
        "business_line": draft.business_line,
        "deadline": draft.deadline,
        "description": draft.description,
        "country": draft.country,
        "platform": draft.platform,
        "duration_seconds": draft.duration_seconds,
    }


def _new_draft_row(
    task_id: uuid.UUID, creator: uuid.UUID, draft: TaskDraft, now: datetime
) -> dict[str, Any]:
    return {
        "id": task_id,
        "status": STATUS_DRAFT,
        "creator_user_id": creator,
        "created_at": now,
        "updated_at": now,
        **_draft_values(draft),
    }


def _product_rows(task_id: uuid.UUID, draft: TaskDraft) -> list[dict[str, Any]]:
    return [
        {
            "task_id": task_id,
            "position": position,
            "style_no": product.style_no,
            "color": product.color,
            "image_urls": list(product.image_urls),
        }
        for position, product in enumerate(draft.products)
    ]


async def _fill_draft(
    conn: AsyncConnection,
    task_id: uuid.UUID,
    draft: TaskDraft,
    *,
    now: datetime,
    fresh: NewReference,
) -> None:
    """给刚插入的草稿写商品与参考项，参考项全部新建。"""

    await conn.execute(insert(task_products_table), _product_rows(task_id, draft))
    await _place_references(conn, task_id, (), draft.reference_urls, fresh=fresh, now=now)


PublishedDeliveryIds = Select[tuple[uuid.UUID]]
"""已发布的交付 id 的查询，由组合根从发布记录接进来；需求单模块不读发布记录的表。"""

UsersNamed = Callable[[str], Select[tuple[uuid.UUID]]]
"""名字包含这个词的用户 id 的查询，由组合根从账号接进来；需求单模块不读账号的表。"""


def _stage_condition(stage: ListedStage, published: ColumnElement[bool]) -> ColumnElement[bool]:
    """细分状态的 SQL 写法，与 ``Task.stage`` 是同一规则，改一处须同改另一处。

    ``published`` 是「这张单有一版已发布」的关联条件。
    """

    latest = (
        select(_D.outcome)
        .where(_D.task_id == _T.id)
        .order_by(_D.version.desc())
        .limit(1)
        .scalar_subquery()
    )
    producing = and_(_T.status == STATUS_PRODUCING, _T.started_at.isnot(None))
    match stage:
        case "claimed":
            return and_(_T.status == STATUS_PRODUCING, _T.started_at.is_(None))
        case "producing":
            # 没交付过时 latest 为 NULL，NOT IN 对 NULL 不成立，须单列
            return and_(
                producing,
                or_(
                    latest.is_(None),
                    latest.not_in((OUTCOME_CHANGES_REQUESTED, OUTCOME_WITHDRAWN)),
                ),
            )
        case "changes_requested":
            return and_(producing, latest == OUTCOME_CHANGES_REQUESTED)
        case "delivery_withdrawn":
            return and_(producing, latest == OUTCOME_WITHDRAWN)
        case "accepted":
            return and_(_T.status == STATUS_ACCEPTED, ~published)
        case "published":
            return and_(_T.status == STATUS_ACCEPTED, published)
        case "submitted" | "delivered":
            return _T.status == stage


def _scope(
    viewer: uuid.UUID, scope: TaskScope, published: ColumnElement[bool]
) -> ColumnElement[bool]:
    mine = _T.creator_user_id == viewer
    match scope:
        case "all":
            return _T.status != STATUS_DRAFT
        case "mine":
            return and_(mine, _T.status != STATUS_DRAFT)
        case "claimed":
            return _T.producer_user_id == viewer
        case "queue":
            return _T.status == STATUS_SUBMITTED
        case "drafts":
            return and_(mine, _T.status == STATUS_DRAFT)
        case "deliveries":
            return and_(mine, _T.status == STATUS_DELIVERED)
        case "todo":
            # 当前处理人是调用者、且不是草稿；与 ``Task.handler_user_id`` 同一规则
            return or_(
                and_(_T.producer_user_id == viewer, _T.status == STATUS_PRODUCING),
                and_(mine, _T.status == STATUS_DELIVERED),
            )
        case "accepted" | "published":
            return _stage_condition(scope, published)


def _has_product(*conditions: ColumnElement[bool]) -> ColumnElement[bool]:
    return exists(select(_P.task_id).where(_P.task_id == _T.id, *conditions))


def _involves(users: Sequence[uuid.UUID] | Select[tuple[uuid.UUID]]) -> ColumnElement[bool]:
    """由这些用户下单、制作或交付过。"""

    return or_(
        _T.creator_user_id.in_(users),
        _T.producer_user_id.in_(users),
        exists(select(_D.id).where(_D.task_id == _T.id, _D.producer_user_id.in_(users))),
    )


def _accepted_between(first: date | None, last: date | None) -> ColumnElement[bool]:
    """验收日（UTC+8）在这两天之间，都含当天。"""

    conditions = [_D.task_id == _T.id, _D.outcome == OUTCOME_ACCEPTED]
    if first is not None:
        conditions.append(_D.resolved_at >= datetime.combine(first, time(), BUSINESS_TIMEZONE))
    if last is not None:
        end = datetime.combine(last, time(), BUSINESS_TIMEZONE) + timedelta(days=1)
        conditions.append(_D.resolved_at < end)
    return exists(select(_D.id).where(*conditions))


def _search(q: str, users_named: UsersNamed) -> ColumnElement[bool]:
    pattern = contains_pattern(q)
    matched = or_(
        _has_product(
            or_(
                _P.style_no.ilike(pattern, escape=LIKE_ESCAPE),
                _P.ct_code.ilike(pattern, escape=LIKE_ESCAPE),
            )
        ),
        _involves(users_named(q)),
    )
    # 只认 ASCII 数字（「²」之类 isdigit 为真却转不成整数）；编号是 bigint，超长的数字串不按编号搜。
    if q.isascii() and q.isdigit() and len(q) <= 18:
        return or_(_T.number == int(q), matched)
    return matched


def _any_stage(
    stages: Iterable[ListedStage], published: ColumnElement[bool]
) -> ColumnElement[bool]:
    return or_(*(_stage_condition(stage, published) for stage in stages))


def _conditions(
    viewer: uuid.UUID,
    where: TaskFilter,
    *,
    published: ColumnElement[bool],
    users_named: UsersNamed,
) -> list[ColumnElement[bool]]:
    conditions = [_scope(viewer, where.scope, published)]
    if where.business_lines:
        conditions.append(_T.business_line.in_(where.business_lines))
    if where.brand_ids:
        conditions.append(_has_product(_P.brand_id.in_(where.brand_ids)))
    if where.ct_codes:
        conditions.append(_has_product(_P.ct_code.in_(where.ct_codes)))
    if where.user_ids:
        conditions.append(_involves(where.user_ids))
    if where.stages:
        conditions.append(_any_stage(where.stages, published))
    if where.status is not None:
        conditions.append(_T.status == where.status)
    if where.accepted_from is not None or where.accepted_to is not None:
        conditions.append(_accepted_between(where.accepted_from, where.accepted_to))
    if where.q:
        conditions.append(_search(where.q, users_named))
    return conditions


def _order(sort: TaskSort) -> tuple[Any, ...]:
    match sort:
        case "new":
            return (_T.number.desc(),)
        case "old":
            return (_T.number.asc(),)
        case "due":
            return (_T.deadline.asc().nulls_last(), _T.number.desc())


def _after(after: TaskCursor) -> ColumnElement[bool]:
    match after.sort:
        case "new":
            return _T.number < after.number
        case "old":
            return _T.number > after.number
        case "due":
            if after.deadline is None:
                return and_(_T.deadline.is_(None), _T.number < after.number)
            return or_(
                _T.deadline > after.deadline,
                and_(_T.deadline == after.deadline, _T.number < after.number),
                _T.deadline.is_(None),
            )


class SqlTaskRepository:
    """``published_deliveries`` 是已发布的交付 id 的查询，读需求单的「是否已发布」与按已发布筛选都用它；
    ``users_named`` 按人名搜索时用。"""

    def __init__(
        self,
        engine: AsyncEngine,
        *,
        published_deliveries: PublishedDeliveryIds,
        users_named: UsersNamed,
    ) -> None:
        self._engine = engine
        self._published_deliveries = published_deliveries
        self._users_named = users_named
        self._published = exists(
            select(_D.id).where(_D.task_id == _T.id, _D.id.in_(published_deliveries))
        )

    def _matching(self, viewer: uuid.UUID, where: TaskFilter) -> list[ColumnElement[bool]]:
        return _conditions(viewer, where, published=self._published, users_named=self._users_named)

    async def _hydrate(self, conn: AsyncConnection, rows: Sequence[RowMapping]) -> tuple[Task, ...]:
        """所有读出 ``Task`` 的路径都经这里，「是否已发布」在这里一并查。"""

        if not rows:
            return ()
        task_ids = [row["id"] for row in rows]
        published = set(
            (
                await conn.execute(
                    select(_D.task_id)
                    .where(_D.task_id.in_(task_ids), _D.id.in_(self._published_deliveries))
                    .distinct()
                )
            ).scalars()
        )
        products = (
            (
                await conn.execute(
                    select(task_products_table)
                    .where(_P.task_id.in_(task_ids))
                    .order_by(_P.task_id, _P.position)
                )
            )
            .mappings()
            .all()
        )
        deliveries = (
            (
                await conn.execute(
                    select(task_deliveries_table)
                    .where(_D.task_id.in_(task_ids))
                    .order_by(_D.task_id, _D.version)
                )
            )
            .mappings()
            .all()
        )
        grouped: dict[uuid.UUID, list[TaskProduct]] = {}
        for product in products:
            grouped.setdefault(product["task_id"], []).append(_product(product))
        referenced = await self._references(conn, task_ids)
        delivered: dict[uuid.UUID, list[TaskDelivery]] = {}
        for delivery in deliveries:
            delivered.setdefault(delivery["task_id"], []).append(_delivery(delivery))
        return tuple(
            _task(
                row,
                grouped.get(row["id"], ()),
                referenced.get(row["id"], ()),
                delivered.get(row["id"], ()),
                published=row["id"] in published,
            )
            for row in rows
        )

    @staticmethod
    async def _references(
        conn: AsyncConnection, task_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, list[TaskReference]]:
        rows = (
            (
                await conn.execute(
                    select(task_references_table)
                    .where(_R.task_id.in_(task_ids))
                    .order_by(_R.task_id, _R.position)
                )
            )
            .mappings()
            .all()
        )
        found: dict[uuid.UUID, list[TaskReference]] = {}
        for row in rows:
            found.setdefault(row["task_id"], []).append(_reference(row))
        return found

    async def _one(self, conn: AsyncConnection, row: RowMapping | None) -> Task | None:
        if row is None:
            return None
        return (await self._hydrate(conn, [row]))[0]

    async def _lock_and_read(self, conn: AsyncConnection, task_id: uuid.UUID) -> Task | None:
        statement = select(tasks_table).where(_T.id == task_id).with_for_update()
        return await self._one(conn, (await conn.execute(statement)).mappings().one_or_none())

    async def create_if_absent(
        self,
        task_id: uuid.UUID,
        *,
        creator: uuid.UUID,
        draft: TaskDraft,
        now: datetime,
        fresh: NewReference,
    ) -> tuple[Task, bool]:
        statement = (
            pg_insert(tasks_table)
            .values(**_new_draft_row(task_id, creator, draft, now))
            .on_conflict_do_nothing(index_elements=[_T.id])
            .returning(*tasks_table.c)
        )
        async with self._engine.begin() as conn:
            row = (await conn.execute(statement)).mappings().one_or_none()
            if row is not None:
                await _fill_draft(conn, task_id, draft, now=now, fresh=fresh)
                return (await self._hydrate(conn, [row]))[0], True
        existing = await self.get(task_id)
        if existing is None:
            raise RuntimeError("需求单 id 冲突后读不到已有记录")
        return existing, False

    async def create_drafts(
        self,
        drafts: Sequence[tuple[uuid.UUID, TaskDraft]],
        *,
        creator: uuid.UUID,
        now: datetime,
        fresh: NewReference,
    ) -> tuple[Task, ...]:
        rows: list[RowMapping] = []
        async with self._engine.begin() as conn:
            for task_id, draft in drafts:
                statement = (
                    insert(tasks_table)
                    .values(**_new_draft_row(task_id, creator, draft, now))
                    .returning(*tasks_table.c)
                )
                rows.append((await conn.execute(statement)).mappings().one())
                await _fill_draft(conn, task_id, draft, now=now, fresh=fresh)
            return await self._hydrate(conn, rows)

    async def get(self, task_id: uuid.UUID) -> Task | None:
        async with self._engine.connect() as conn:
            row = (
                (await conn.execute(select(tasks_table).where(_T.id == task_id)))
                .mappings()
                .one_or_none()
            )
            return await self._one(conn, row)

    async def get_by_number(self, number: int) -> Task | None:
        async with self._engine.connect() as conn:
            row = (
                (await conn.execute(select(tasks_table).where(_T.number == number)))
                .mappings()
                .one_or_none()
            )
            return await self._one(conn, row)

    async def get_by_numbers(self, numbers: Sequence[int]) -> tuple[Task, ...]:
        if not numbers:
            return ()
        statement = select(tasks_table).where(_T.number.in_(list(numbers)))
        async with self._engine.connect() as conn:
            rows = (await conn.execute(statement)).mappings().all()
            return await self._hydrate(conn, rows)

    async def get_many(self, task_ids: Sequence[uuid.UUID]) -> tuple[Task, ...]:
        if not task_ids:
            return ()
        statement = select(tasks_table).where(_T.id.in_(list(task_ids))).order_by(_T.number.desc())
        async with self._engine.connect() as conn:
            rows = (await conn.execute(statement)).mappings().all()
            return await self._hydrate(conn, rows)

    async def get_by_delivery(self, delivery_id: uuid.UUID) -> Task | None:
        statement = select(tasks_table).where(
            _T.id == select(_D.task_id).where(_D.id == delivery_id).scalar_subquery()
        )
        async with self._engine.connect() as conn:
            row = (await conn.execute(statement)).mappings().one_or_none()
            return await self._one(conn, row)

    async def list(
        self,
        viewer: uuid.UUID,
        where: TaskFilter,
        *,
        sort: TaskSort,
        after: TaskCursor | None,
        limit: int,
    ) -> tuple[Task, ...]:
        conditions = self._matching(viewer, where)
        if after is not None:
            conditions.append(_after(after))
        statement = select(tasks_table).where(*conditions).order_by(*_order(sort)).limit(limit)
        async with self._engine.connect() as conn:
            rows = (await conn.execute(statement)).mappings().all()
            return await self._hydrate(conn, rows)

    async def position(
        self, viewer: uuid.UUID, where: TaskFilter, *, at: TaskCursor, limit: int
    ) -> TaskPosition:
        # 条数与上一页的那一行出自同一句查询；_after 对空的期望交付日也只给真或假，取反就是「不在游标之后」
        ranked = (
            select(
                _T.deadline,
                _T.number,
                func.row_number().over(order_by=_order(at.sort)).label("rank"),
                func.count().over().label("total"),
            )
            .where(*self._matching(viewer, where), not_(_after(at)))
            .subquery()
        )
        # 第 1 行只为带出总数；排第 total − limit 的（从 1 数）即第 offset − limit − 1 行（从 0 数）
        statement = select(ranked).where(
            or_(ranked.c.rank == 1, ranked.c.rank == ranked.c.total - limit)
        )
        async with self._engine.connect() as conn:
            rows = (await conn.execute(statement)).all()
        offset = rows[0].total if rows else 0
        previous = next(
            (
                TaskCursor(sort=at.sort, deadline=row.deadline, number=row.number)
                for row in rows
                if row.rank == offset - limit
            ),
            None,
        )
        return TaskPosition(offset=offset, previous=previous)

    async def counts(self, viewer: uuid.UUID) -> TaskCounts:
        scopes: tuple[TaskScope, ...] = (
            "all",
            "mine",
            "claimed",
            "queue",
            "drafts",
            "deliveries",
            "todo",
            "accepted",
            "published",
        )
        statement = select(
            *(
                func.count().filter(_scope(viewer, scope, self._published)).label(scope)
                for scope in scopes
            )
        ).select_from(tasks_table)
        async with self._engine.connect() as conn:
            row = (await conn.execute(statement)).mappings().one()
        return TaskCounts(**{key: int(value) for key, value in row.items()})

    async def filter_values(self, viewer: uuid.UUID, where: TaskFilter) -> TaskFilterValues:
        def unselected(**cleared: tuple[()]) -> list[ColumnElement[bool]]:
            # 分面计数：某一类的计数不套用这一类自己的已选条件，其余条件照常
            return self._matching(viewer, replace(where, **cleared))

        # 按款计数时先筛出单再数，一张单的同一品牌（CT）只计一次；不把需求单表直接连进外层，
        # 免得条件里的关联子查询被自动关联到外层
        brands = (
            select(_P.brand_id, func.min(_P.brand_name), func.count(_P.task_id.distinct()))
            .where(
                _P.task_id.in_(select(_T.id).where(*unselected(brand_ids=()))),
                _P.brand_id.isnot(None),
            )
            .group_by(_P.brand_id)
            .order_by(func.min(_P.brand_name), _P.brand_id)
        )
        cts = (
            select(_P.ct_code, func.min(_P.ct_name), func.count(_P.task_id.distinct()))
            .where(
                _P.task_id.in_(select(_T.id).where(*unselected(ct_codes=()))),
                _P.ct_code.isnot(None),
            )
            .group_by(_P.ct_code)
            .order_by(_P.ct_code)
        )
        # UNION 去重：同一个人在一张单上身兼几角只计一次
        seen = unselected(user_ids=())
        involved = union(
            select(_T.id.label("task_id"), _T.creator_user_id.label("user_id")).where(*seen),
            select(_T.id, _T.producer_user_id).where(*seen, _T.producer_user_id.isnot(None)),
            select(_D.task_id, _D.producer_user_id).where(
                _D.task_id.in_(select(_T.id).where(*seen))
            ),
        ).subquery()
        users = select(involved.c.user_id, func.count()).group_by(involved.c.user_id)
        # 各细分状态的计数不套用已选的细分状态；总数再把已选的细分状态加回去
        total = (
            func.count()
            if not where.stages
            else func.count().filter(_any_stage(where.stages, self._published))
        )
        stages = (
            select(
                *(
                    func.count().filter(_stage_condition(stage, self._published))
                    for stage in LISTED_STAGES
                ),
                total,
            )
            .select_from(tasks_table)
            .where(*unselected(stages=()))
        )
        async with self._engine.connect() as conn:
            brand_rows = (await conn.execute(brands)).all()
            ct_rows = (await conn.execute(cts)).all()
            user_rows = (await conn.execute(users)).all()
            *stage_counts, matched = (await conn.execute(stages)).one()
        return TaskFilterValues(
            brands=tuple(
                BrandOption(brand=TaskBrand(id=row[0], name=row[1] or ""), count=row[2])
                for row in brand_rows
            ),
            cts=tuple(
                CtOption(ct=TaskCt(code=row[0], name=row[1] or ""), count=row[2]) for row in ct_rows
            ),
            users=tuple(UserOption(user_id=row[0], count=row[1]) for row in user_rows),
            stages=tuple(
                StageOption(stage=stage, count=count)
                for stage, count in zip(LISTED_STAGES, stage_counts, strict=True)
            ),
            total=matched,
        )

    async def _update(
        self,
        conn: AsyncConnection,
        task_id: uuid.UUID,
        conditions: Sequence[ColumnElement[bool]],
        values: Mapping[str, Any],
    ) -> RowMapping | None:
        statement = (
            update(tasks_table)
            .where(_T.id == task_id, *conditions)
            .values(**values)
            .returning(*tasks_table.c)
        )
        return (await conn.execute(statement)).mappings().one_or_none()

    async def _transition(
        self,
        task_id: uuid.UUID,
        conditions: Sequence[ColumnElement[bool]],
        values: Mapping[str, Any],
    ) -> Task | None:
        async with self._engine.begin() as conn:
            row = await self._update(conn, task_id, conditions, values)
            return await self._one(conn, row)

    async def save_draft(
        self,
        task_id: uuid.UUID,
        *,
        creator: uuid.UUID,
        expect_updated_at: datetime,
        draft: TaskDraft,
        now: datetime,
        fresh: NewReference,
    ) -> tuple[Task, frozenset[uuid.UUID]] | None:
        async with self._engine.begin() as conn:
            # 先更新需求单行（拿到行锁）再读参考项：同一张单同时保存两次时，后一次读到的是前一次写好的参考项，
            # 不会两边都新建同一个链接、重复转存
            row = await self._update(
                conn,
                task_id,
                (
                    _T.status == STATUS_DRAFT,
                    _T.creator_user_id == creator,
                    _T.updated_at == expect_updated_at,
                ),
                {**_draft_values(draft), "updated_at": now},
            )
            if row is None:
                return None
            await conn.execute(delete(task_products_table).where(_P.task_id == task_id))
            await conn.execute(insert(task_products_table), _product_rows(task_id, draft))
            existing = (await self._references(conn, [task_id])).get(task_id, [])
            added = await _place_references(
                conn, task_id, existing, draft.reference_urls, fresh=fresh, now=now
            )
            task = await self._one(conn, row)
            assert task is not None
            return task, added

    async def _lock_unstarted(
        self,
        conn: AsyncConnection,
        task_ids: Sequence[uuid.UUID],
        *conditions: ColumnElement[bool],
    ) -> bool:
        """锁住这些单里还没开始制作且满足条件的行，返回是否一张不少。按 id 顺序加锁，两批有重叠时不会互相等。"""

        locked = await conn.execute(
            select(_T.id)
            .where(_T.id.in_(task_ids), _T.started_at.is_(None), *conditions)
            .order_by(_T.id)
            .with_for_update()
        )
        return len(locked.all()) == len(task_ids)

    async def delete(self, task_ids: Sequence[uuid.UUID], *, creator: uuid.UUID) -> bool:
        async with self._engine.begin() as conn:
            if not await self._lock_unstarted(conn, task_ids, _T.creator_user_id == creator):
                return False
            await conn.execute(delete(tasks_table).where(_T.id.in_(task_ids)))
            return True

    async def submit(
        self, submissions: Sequence[TaskSubmission], *, creator: uuid.UUID, now: datetime
    ) -> tuple[Task, ...] | None:
        try:
            async with self._engine.begin() as conn:
                rows: list[RowMapping] = []
                for submission in submissions:
                    row = await self._update(
                        conn,
                        submission.task_id,
                        (
                            _T.status == STATUS_DRAFT,
                            _T.creator_user_id == creator,
                            _T.updated_at == submission.expect_updated_at,
                        ),
                        {
                            "status": STATUS_SUBMITTED,
                            "title": submission.title,
                            "submitted_at": now,
                            "updated_at": now,
                        },
                    )
                    if row is None:
                        raise _Stale
                    rows.append(row)
                    for product in submission.products:
                        await conn.execute(
                            update(task_products_table)
                            .where(
                                _P.task_id == submission.task_id,
                                _P.position == product.position,
                            )
                            .values(
                                brand_id=None if product.brand is None else product.brand.id,
                                brand_name=None if product.brand is None else product.brand.name,
                                ct_code=None if product.ct is None else product.ct.code,
                                ct_name=None if product.ct is None else product.ct.name,
                                cover_url=product.cover_url,
                            )
                        )
                return await self._hydrate(conn, rows)
        except _Stale:
            return None

    async def claim(self, task_id: uuid.UUID, *, producer: uuid.UUID, now: datetime) -> Task | None:
        return await self._transition(
            task_id,
            (_T.status == STATUS_SUBMITTED,),
            {
                "status": STATUS_PRODUCING,
                "producer_user_id": producer,
                "claimed_at": now,
                "updated_at": now,
            },
        )

    async def unclaim(
        self, task_id: uuid.UUID, *, producer: uuid.UUID, now: datetime
    ) -> Task | None:
        return await self._transition(
            task_id,
            (_T.status == STATUS_PRODUCING, _T.producer_user_id == producer),
            {
                "status": STATUS_SUBMITTED,
                "producer_user_id": None,
                "claimed_at": None,
                "updated_at": now,
            },
        )

    async def deliver(self, task_id: uuid.UUID, *, delivery: TaskDelivery) -> Task | None:
        # 版本号由服务按读到的最大版本号算出；期间若已有同号或更新的版本（被别人抢先交付过），条件落空。
        newer = exists(select(_D.id).where(_D.task_id == _T.id, _D.version >= delivery.version))
        async with self._engine.begin() as conn:
            row = await self._update(
                conn,
                task_id,
                (
                    _T.status == STATUS_PRODUCING,
                    _T.producer_user_id == delivery.producer_user_id,
                    ~newer,
                ),
                {
                    "status": STATUS_DELIVERED,
                    "started_at": func.coalesce(_T.started_at, delivery.delivered_at),
                    "updated_at": delivery.delivered_at,
                },
            )
            if row is None:
                return None
            await conn.execute(insert(task_deliveries_table), [_delivery_row(task_id, delivery)])
            return await self._one(conn, row)

    async def _resolve(
        self,
        task_id: uuid.UUID,
        conditions: Sequence[ColumnElement[bool]],
        *,
        status: str,
        delivery_id: uuid.UUID,
        outcome: str,
        feedback: str | None,
        by: uuid.UUID,
        now: datetime,
    ) -> Task | None:
        """先条件更新需求单（同时锁住这一行），再给那一版写结论；那一版已有结论时整个事务回滚。"""

        try:
            async with self._engine.begin() as conn:
                row = await self._update(
                    conn,
                    task_id,
                    (_T.status == STATUS_DELIVERED, *conditions),
                    {"status": status, "updated_at": now},
                )
                if row is None:
                    return None
                resolved = await conn.execute(
                    update(task_deliveries_table)
                    .where(_D.id == delivery_id, _D.task_id == task_id, _D.outcome.is_(None))
                    .values(outcome=outcome, feedback=feedback, resolved_by=by, resolved_at=now)
                    .returning(_D.id)
                )
                if resolved.first() is None:
                    raise _Stale
                return await self._one(conn, row)
        except _Stale:
            return None

    async def accept(
        self, task_id: uuid.UUID, *, delivery_id: uuid.UUID, creator: uuid.UUID, now: datetime
    ) -> Task | None:
        return await self._resolve(
            task_id,
            (_T.creator_user_id == creator,),
            status=STATUS_ACCEPTED,
            delivery_id=delivery_id,
            outcome=OUTCOME_ACCEPTED,
            feedback=None,
            by=creator,
            now=now,
        )

    async def request_changes(
        self,
        task_id: uuid.UUID,
        *,
        delivery_id: uuid.UUID,
        creator: uuid.UUID,
        feedback: str,
        now: datetime,
    ) -> Task | None:
        return await self._resolve(
            task_id,
            (_T.creator_user_id == creator,),
            status=STATUS_PRODUCING,
            delivery_id=delivery_id,
            outcome=OUTCOME_CHANGES_REQUESTED,
            feedback=feedback,
            by=creator,
            now=now,
        )

    async def start(self, task_id: uuid.UUID, *, producer: uuid.UUID, now: datetime) -> bool:
        async with self._engine.begin() as conn:
            row = await self._update(
                conn,
                task_id,
                (
                    _T.status == STATUS_PRODUCING,
                    _T.producer_user_id == producer,
                    _T.started_at.is_(None),
                ),
                {"started_at": now, "updated_at": now},
            )
            return row is not None

    async def withdraw(
        self, task_ids: Sequence[uuid.UUID], *, creator: uuid.UUID, now: datetime
    ) -> tuple[Task, ...] | None:
        async with self._engine.begin() as conn:
            if not await self._lock_unstarted(
                conn,
                task_ids,
                _T.creator_user_id == creator,
                _T.status.in_((STATUS_SUBMITTED, STATUS_PRODUCING)),
            ):
                return None
            statement = (
                update(tasks_table)
                .where(_T.id.in_(task_ids))
                .values(
                    status=STATUS_DRAFT,
                    title=None,
                    producer_user_id=None,
                    submitted_at=None,
                    claimed_at=None,
                    updated_at=now,
                )
                .returning(*tasks_table.c)
            )
            rows = {row["id"]: row for row in (await conn.execute(statement)).mappings()}
            return await self._hydrate(conn, [rows[task_id] for task_id in task_ids])

    async def withdraw_delivery(
        self, task_id: uuid.UUID, *, delivery_id: uuid.UUID, producer: uuid.UUID, now: datetime
    ) -> Task | None:
        return await self._resolve(
            task_id,
            (_T.producer_user_id == producer,),
            status=STATUS_PRODUCING,
            delivery_id=delivery_id,
            outcome=OUTCOME_WITHDRAWN,
            feedback=None,
            by=producer,
            now=now,
        )

    async def replace_images(
        self,
        task_id: uuid.UUID,
        *,
        position: int,
        producer: uuid.UUID,
        image_urls: Sequence[str],
        now: datetime,
    ) -> tuple[Task | None, bool]:
        async with self._engine.begin() as conn:
            locked = await self._lock_and_read(conn, task_id)
            if (
                locked is None
                or locked.status != STATUS_PRODUCING
                or locked.producer_user_id != producer
                or all(product.position != position for product in locked.products)
            ):
                return locked, False
            await conn.execute(
                update(task_products_table)
                .where(_P.task_id == task_id, _P.position == position)
                .values(image_urls=list(image_urls))
            )
            updated = await self._update(conn, task_id, (), {"updated_at": now})
            return await self._one(conn, updated), True

    async def replace_references(
        self,
        task_id: uuid.UUID,
        *,
        producer: uuid.UUID,
        urls: Sequence[str],
        now: datetime,
        fresh: NewReference,
    ) -> tuple[Task | None, frozenset[uuid.UUID] | None]:
        async with self._engine.begin() as conn:
            locked = await self._lock_and_read(conn, task_id)
            if (
                locked is None
                or locked.status != STATUS_PRODUCING
                or locked.producer_user_id != producer
            ):
                return locked, None
            added = await _place_references(
                conn, task_id, locked.references, urls, fresh=fresh, now=now
            )
            updated = await self._update(conn, task_id, (), {"updated_at": now})
            return await self._one(conn, updated), added

    async def _write_reference(
        self, conditions: Sequence[ColumnElement[bool]], values: Mapping[str, Any]
    ) -> bool:
        statement = (
            update(task_references_table).where(*conditions).values(**values).returning(_R.id)
        )
        async with self._engine.begin() as conn:
            return (await conn.execute(statement)).first() is not None

    async def requeue_reference(
        self, task_id: uuid.UUID, reference_id: uuid.UUID, *, now: datetime
    ) -> bool:
        return await self._write_reference(
            (_R.id == reference_id, _R.task_id == task_id, _R.status == REFERENCE_FAILED),
            {"status": REFERENCE_PENDING, "error": None, "requested_at": None, "updated_at": now},
        )

    async def claim_reference(
        self, reference_id: uuid.UUID, *, now: datetime
    ) -> ReferenceClaim | None:
        statement = (
            update(task_references_table)
            .where(
                _R.id == reference_id,
                _R.status == REFERENCE_PENDING,
                _R.requested_at.is_(None),
            )
            .values(requested_at=now, updated_at=now)
            .returning(_R.id, _R.source_url, _R.requested_at)
        )
        async with self._engine.begin() as conn:
            row = (await conn.execute(statement)).mappings().one_or_none()
        if row is None:
            return None
        return ReferenceClaim(
            id=row["id"], source_url=row["source_url"], requested_at=row["requested_at"]
        )

    async def finish_reference(
        self,
        claim: ReferenceClaim,
        *,
        url: str,
        size_bytes: int,
        duration_ms: int | None,
        now: datetime,
    ) -> bool:
        return await self._write_reference(
            (
                _R.id == claim.id,
                _R.status == REFERENCE_PENDING,
                _requested(claim.requested_at),
            ),
            {
                "status": REFERENCE_READY,
                "url": url,
                "size_bytes": size_bytes,
                "duration_ms": duration_ms,
                "error": None,
                "updated_at": now,
            },
        )

    async def fail_reference(
        self,
        reference_id: uuid.UUID,
        *,
        requested_at: datetime | None,
        error: str,
        now: datetime,
    ) -> bool:
        return await self._write_reference(
            (_R.id == reference_id, _R.status == REFERENCE_PENDING, _requested(requested_at)),
            {"status": REFERENCE_FAILED, "error": error, "updated_at": now},
        )

    async def time_out_references(self, *, now: datetime) -> tuple[uuid.UUID, ...]:
        statement = (
            update(task_references_table)
            .where(
                _R.status == REFERENCE_PENDING,
                or_(
                    _R.requested_at < now - REFERENCE_STALLED_AFTER,
                    and_(
                        _R.requested_at.is_(None),
                        _R.updated_at < now - REFERENCE_QUEUED_TIMEOUT,
                    ),
                ),
            )
            .values(status=REFERENCE_FAILED, error=REFERENCE_INTERRUPTED, updated_at=now)
            .returning(_R.id)
        )
        async with self._engine.begin() as conn:
            return tuple((await conn.execute(statement)).scalars())


__all__ = [
    "PublishedDeliveryIds",
    "SqlTaskRepository",
    "UsersNamed",
    "metadata_obj",
    "task_deliveries_table",
    "task_number_seq",
    "task_products_table",
    "task_references_table",
    "tasks_table",
]
