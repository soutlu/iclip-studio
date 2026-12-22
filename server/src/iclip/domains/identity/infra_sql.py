from __future__ import annotations

import secrets
import uuid
from collections.abc import Collection
from datetime import datetime
from typing import Any

import structlog
from fastapi_users.password import PasswordHelper
from fastapi_users_db_sqlalchemy import (
    SQLAlchemyBaseOAuthAccountTableUUID,
    SQLAlchemyBaseUserTableUUID,
)
from fastapi_users_db_sqlalchemy.generics import GUID
from sqlalchemy import DateTime, ForeignKey, MetaData, Select, String, Text, func, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import DeclarativeBase, Mapped, declared_attr, mapped_column, relationship

from iclip.domains.identity.models import ApiKeyRecord, PmsDepartment, UserAccount, UserProfile
from iclip.domains.identity.rbac import DEFAULT_ROLES
from iclip.platform.db.like import LIKE_ESCAPE, contains_pattern
from iclip.platform.db.ownership import scope_to_owner
from iclip.platform.db.schema import DB_SCHEMA

_logger = structlog.stdlib.get_logger(__name__)

SessionFactory = async_sessionmaker[AsyncSession]


class Base(DeclarativeBase):
    metadata = MetaData(schema=DB_SCHEMA)


class User(SQLAlchemyBaseUserTableUUID, Base):
    __tablename__ = "users"

    username: Mapped[str | None] = mapped_column(String(150), unique=True, nullable=True)
    display_name: Mapped[str] = mapped_column(String(255), default="", nullable=False)
    avatar_url: Mapped[str] = mapped_column(String(1024), default="", nullable=False)
    roles: Mapped[list[str]] = mapped_column(
        JSONB, default=lambda: list(DEFAULT_ROLES), nullable=False
    )
    direct_permissions: Mapped[list[str]] = mapped_column(JSONB, default=list, nullable=False)
    city: Mapped[str] = mapped_column(String(255), default="", nullable=False)
    job_title: Mapped[str] = mapped_column(String(255), default="", nullable=False)
    departments: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, default=list, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    model_group: Mapped[str | None] = mapped_column(Text, nullable=True)

    oauth_accounts: Mapped[list[OAuthAccount]] = relationship(lazy="joined")


class OAuthAccount(SQLAlchemyBaseOAuthAccountTableUUID, Base):
    __tablename__ = "oauth_accounts"

    @declared_attr
    def user_id(cls) -> Mapped[uuid.UUID]:  # pyright: ignore[reportIncompatibleVariableOverride]
        return mapped_column(
            GUID,
            ForeignKey(f"{DB_SCHEMA}.users.id", ondelete="cascade"),
            nullable=False,
            index=True,
        )


class ApiKeyRow(Base):
    __tablename__ = "api_keys"

    id: Mapped[uuid.UUID] = mapped_column(GUID, primary_key=True, default=uuid.uuid4)
    owner_user_id: Mapped[uuid.UUID] = mapped_column(
        GUID,
        ForeignKey(f"{DB_SCHEMA}.users.id", ondelete="cascade"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
    token_prefix: Mapped[str] = mapped_column(String(24), nullable=False)
    permissions: Mapped[list[str]] = mapped_column(JSONB, nullable=False)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


def department_to_json(dept: PmsDepartment) -> dict[str, Any]:
    return {
        "id": dept.id,
        "uid": dept.uid,
        "name": dept.name,
        "parentId": dept.parent_id,
        "parentUid": dept.parent_uid,
        "leaderUserId": dept.leader_user_id,
        "leaderUserUid": dept.leader_user_uid,
        "source": dept.source,
        "type": dept.type,
        "order": dept.order,
    }


def _department_from_json(data: dict[str, Any]) -> PmsDepartment:
    return PmsDepartment(
        id=int(data["id"]),
        uid=str(data.get("uid") or ""),
        name=str(data.get("name") or ""),
        parent_id=data.get("parentId"),
        parent_uid=str(data.get("parentUid") or ""),
        leader_user_id=data.get("leaderUserId"),
        leader_user_uid=str(data.get("leaderUserUid") or ""),
        source=str(data.get("source") or ""),
        type=str(data.get("type") or ""),
        order=data.get("order"),
    )


def account_from_row(row: User) -> UserAccount:
    return UserAccount(
        id=row.id,
        email=row.email,
        username=row.username,
        display_name=row.display_name,
        avatar_url=row.avatar_url,
        roles=tuple(row.roles),
        direct_permissions=frozenset(row.direct_permissions),
        is_active=row.is_active,
        city=row.city,
        job_title=row.job_title,
        departments=tuple(_department_from_json(item) for item in row.departments),
        created_at=row.created_at,
        last_login_at=row.last_login_at,
        model_group=row.model_group,
    )


def _shown_name(display_name: str, username: str | None, email: str) -> str:
    return display_name or username or email


def users_named(q: str) -> Select[tuple[uuid.UUID]]:
    """显示名包含 ``q`` 的用户 id 的查询，不分大小写，显示名取法与 ``display_names`` 相同；由组合根接给需求单的
    仓储，按人名搜索。"""

    users = User.__table__.c
    shown = func.coalesce(
        func.nullif(users.display_name, ""), func.nullif(users.username, ""), users.email
    )
    return select(users.id).where(shown.ilike(contains_pattern(q), escape=LIKE_ESCAPE))


def _record_from_row(row: ApiKeyRow) -> ApiKeyRecord:
    return ApiKeyRecord(
        id=row.id,
        owner_user_id=row.owner_user_id,
        name=row.name,
        token_prefix=row.token_prefix,
        permissions=frozenset(row.permissions),
        expires_at=row.expires_at,
        revoked_at=row.revoked_at,
        last_used_at=row.last_used_at,
        created_at=row.created_at,
    )


class SqlUserRepository:
    def __init__(self, sessions: SessionFactory) -> None:
        self._sessions = sessions

    async def get(self, user_id: uuid.UUID) -> UserAccount | None:
        async with self._sessions() as session:
            row = await session.get(User, user_id)
            return account_from_row(row) if row is not None else None

    async def display_names(self, user_ids: Collection[uuid.UUID]) -> dict[uuid.UUID, str]:
        if not user_ids:
            return {}
        users = User.__table__.c
        async with self._sessions() as session:
            rows = await session.execute(
                select(users.id, users.display_name, users.username, users.email).where(
                    users.id.in_(list(user_ids))
                )
            )
            return {
                user_id: _shown_name(display_name, username, email)
                for user_id, display_name, username, email in rows.tuples()
            }

    async def profiles(self, user_ids: Collection[uuid.UUID]) -> dict[uuid.UUID, UserProfile]:
        """按 id 批量取显示名、头像与部门名称；不存在的 id 不在结果里。显示名取法与 ``display_names`` 相同。"""

        if not user_ids:
            return {}
        users = User.__table__.c
        async with self._sessions() as session:
            rows = await session.execute(
                select(
                    users.id,
                    users.display_name,
                    users.username,
                    users.email,
                    users.avatar_url,
                    users.departments,
                ).where(users.id.in_(list(user_ids)))
            )
            return {
                user_id: UserProfile(
                    id=user_id,
                    display_name=_shown_name(display_name, username, email),
                    avatar_url=avatar_url or None,
                    departments=tuple(
                        _department_from_json(department).name for department in departments
                    ),
                )
                for user_id, display_name, username, email, avatar_url, departments in rows.tuples()
            }

    async def list_page(self, *, offset: int, limit: int) -> tuple[tuple[UserAccount, ...], int]:
        async with self._sessions() as session:
            total = (await session.execute(select(func.count()).select_from(User))).scalar_one()
            rows = (
                (
                    await session.execute(
                        select(User)
                        .order_by(
                            User.created_at.desc(),
                            User.id,  # pyright: ignore[reportArgumentType]
                        )
                        .offset(offset)
                        .limit(limit)
                    )
                )
                .unique()
                .scalars()
                .all()
            )
            return tuple(account_from_row(row) for row in rows), int(total)

    async def update_access_fields(
        self,
        user_id: uuid.UUID,
        *,
        roles: tuple[str, ...] | None,
        direct_permissions: frozenset[str] | None,
        is_active: bool | None,
    ) -> UserAccount | None:
        async with self._sessions() as session, session.begin():
            row = await session.get(User, user_id)
            if row is None:
                return None
            if roles is not None:
                row.roles = list(roles)
            if direct_permissions is not None:
                row.direct_permissions = sorted(direct_permissions)
            if is_active is not None:
                row.is_active = is_active
            await session.flush()
            return account_from_row(row)

    async def set_model_group(
        self, user_id: uuid.UUID, model_group: str | None
    ) -> UserAccount | None:
        async with self._sessions() as session, session.begin():
            row = await session.get(User, user_id)
            if row is None:
                return None
            row.model_group = model_group
            await session.flush()
            return account_from_row(row)

    async def ensure_role(self, user_id: uuid.UUID, role: str) -> None:
        async with self._sessions() as session, session.begin():
            row = await session.get(User, user_id)
            if row is not None and role not in row.roles:
                row.roles = [*row.roles, role]

    async def touch_last_login(self, user_id: uuid.UUID, at: datetime) -> None:
        async with self._sessions() as session, session.begin():
            row = await session.get(User, user_id)
            if row is not None:
                row.last_login_at = at

    async def ensure_by_name(self, username: str, *, email: str) -> uuid.UUID:
        async with self._sessions() as session:
            found = await get_user_row_by_username(session, username)
            if found is not None:
                return found.id
        try:
            async with self._sessions() as session, session.begin():
                placeholder = User(
                    email=email,
                    hashed_password=PasswordHelper().hash(secrets.token_urlsafe(32)),
                    username=username,
                    display_name=username,
                    roles=[],
                )
                session.add(placeholder)
                await session.flush()
                return placeholder.id
        except IntegrityError:
            async with self._sessions() as session:
                found = await get_user_row_by_username(session, username)
                if found is None:
                    raise
                return found.id

    async def sync_sso_profile(
        self,
        user_id: uuid.UUID,
        *,
        display_name: str,
        avatar_url: str,
        roles: tuple[str, ...] | None,
        city: str | None,
        job_title: str | None,
        departments: tuple[PmsDepartment, ...] | None,
    ) -> None:
        async with self._sessions() as session, session.begin():
            row = await session.get(User, user_id)
            if row is None:
                return
            if display_name:
                row.display_name = display_name
                if row.username is None:
                    taken = await get_user_row_by_username(session, display_name)
                    if taken is None:
                        row.username = display_name
                    else:
                        _logger.warning(
                            "SSO 显示名已被其他账号占用，用户名留空",
                            user_id=str(user_id),
                            display_name=display_name,
                        )
            if avatar_url:
                row.avatar_url = avatar_url
            if roles is not None:
                row.roles = list(roles)
            if city is not None:
                row.city = city
            if job_title is not None:
                row.job_title = job_title
            if departments is not None:
                row.departments = [department_to_json(d) for d in departments]


class SqlApiKeyRepository:
    def __init__(self, sessions: SessionFactory) -> None:
        self._sessions = sessions

    async def add(self, record: ApiKeyRecord, *, token_hash: str) -> None:
        async with self._sessions() as session, session.begin():
            session.add(
                ApiKeyRow(
                    id=record.id,
                    owner_user_id=record.owner_user_id,
                    name=record.name,
                    token_hash=token_hash,
                    token_prefix=record.token_prefix,
                    permissions=sorted(record.permissions),
                    expires_at=record.expires_at,
                )
            )

    async def get(self, key_id: uuid.UUID) -> ApiKeyRecord | None:
        async with self._sessions() as session:
            row = await session.get(ApiKeyRow, key_id)
            return _record_from_row(row) if row is not None else None

    async def get_by_hash(self, token_hash: str) -> ApiKeyRecord | None:
        async with self._sessions() as session:
            row = (
                await session.execute(select(ApiKeyRow).where(ApiKeyRow.token_hash == token_hash))
            ).scalar_one_or_none()
            return _record_from_row(row) if row is not None else None

    async def list_for_owner(self, owner: uuid.UUID | None) -> tuple[ApiKeyRecord, ...]:
        async with self._sessions() as session:
            stmt = select(ApiKeyRow).order_by(ApiKeyRow.created_at.desc(), ApiKeyRow.id)
            stmt = scope_to_owner(stmt, ApiKeyRow.owner_user_id, owner)
            rows = (await session.execute(stmt)).scalars().all()
            return tuple(_record_from_row(row) for row in rows)

    async def revoke(self, key_id: uuid.UUID, at: datetime) -> None:
        async with self._sessions() as session, session.begin():
            row = await session.get(ApiKeyRow, key_id)
            if row is not None and row.revoked_at is None:
                row.revoked_at = at

    async def touch_last_used(self, key_id: uuid.UUID, at: datetime) -> None:
        async with self._sessions() as session, session.begin():
            row = await session.get(ApiKeyRow, key_id)
            if row is not None:
                row.last_used_at = at


async def get_user_row_by_username(session: AsyncSession, username: str) -> User | None:
    result = await session.execute(select(User).where(User.username == username))
    return result.unique().scalar_one_or_none()


__all__ = [
    "ApiKeyRow",
    "Base",
    "OAuthAccount",
    "SqlApiKeyRepository",
    "SqlUserRepository",
    "User",
    "account_from_row",
    "department_to_json",
    "get_user_row_by_username",
    "users_named",
]
