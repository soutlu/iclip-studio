from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime

from fastapi import Response
from fastapi.security import OAuth2PasswordRequestForm
from fastapi_users import BaseUserManager, InvalidPasswordException, UUIDIDMixin, schemas
from fastapi_users.authentication import (
    AuthenticationBackend,
    CookieTransport,
    JWTStrategy,
)
from fastapi_users.exceptions import UserAlreadyExists
from fastapi_users_db_sqlalchemy import SQLAlchemyUserDatabase
from starlette.requests import Request

from iclip.domains.identity.acting import is_placeholder_account
from iclip.domains.identity.infra_sql import (
    OAuthAccount,
    SessionFactory,
    User,
    get_user_row_by_username,
)
from iclip.domains.identity.middleware import session_cookie_scheme
from iclip.domains.identity.rbac import DEFAULT_ROLES

_MIN_PASSWORD_LENGTH = 8


@dataclass(frozen=True, slots=True)
class CookieAuthSettings:
    secret: str
    lifetime_seconds: int
    cookie_secure: bool


class UserRead(schemas.BaseUser[uuid.UUID]):
    username: str | None = None
    roles: list[str] = list(DEFAULT_ROLES)  # noqa: RUF012


class UserCreate(schemas.BaseUserCreate):
    username: str | None = None


class UserManager(UUIDIDMixin, BaseUserManager[User, uuid.UUID]):
    def __init__(self, user_db: SQLAlchemyUserDatabase[User, uuid.UUID], *, secret: str) -> None:
        super().__init__(user_db)
        self.reset_password_token_secret = secret
        self.verification_token_secret = secret
        self._user_db = user_db

    async def validate_password(self, password: str, user: object) -> None:
        if len(password) < _MIN_PASSWORD_LENGTH:
            raise InvalidPasswordException(reason=f"密码长度必须 ≥ {_MIN_PASSWORD_LENGTH} 字符")

    async def create(
        self,
        user_create: schemas.BaseUserCreate,
        safe: bool = False,
        request: Request | None = None,
    ) -> User:
        username = getattr(user_create, "username", None)
        if username:
            existing = await self._get_by_username(username)
            if existing is not None:
                raise UserAlreadyExists()
        return await super().create(user_create, safe=safe, request=request)

    async def authenticate(self, credentials: OAuth2PasswordRequestForm) -> User | None:
        identifier = credentials.username
        if "@" not in identifier:
            row = await self._get_by_username(identifier)
            if row is not None:
                credentials.username = row.email
        return await super().authenticate(credentials)

    async def on_after_login(
        self,
        user: User,
        request: Request | None = None,
        response: Response | None = None,
    ) -> None:
        await self._user_db.update(user, {"last_login_at": datetime.now(UTC)})

    async def adopt_placeholder(self, username: str, email: str) -> bool:
        row = await self._get_by_username(username)
        if (
            row is None
            or row.username is None
            or not is_placeholder_account(row.username, row.email)
            or row.oauth_accounts
            or row.last_login_at is not None
        ):
            return False
        await self._user_db.update(row, {"email": email})
        return True

    async def _get_by_username(self, username: str) -> User | None:
        return await get_user_row_by_username(self._user_db.session, username)


def build_cookie_transport(auth: CookieAuthSettings) -> CookieTransport:
    # 登出经 transport.scheme 读 Cookie，与设置用同一个名字；Path=/、不设 Domain 是 __Host- 前缀的要求。
    scheme = session_cookie_scheme(secure=auth.cookie_secure)
    transport = CookieTransport(
        cookie_name=scheme.model.name,
        cookie_max_age=auth.lifetime_seconds,
        cookie_path="/",
        cookie_domain=None,
        cookie_secure=auth.cookie_secure,
        cookie_samesite="lax",
    )
    transport.scheme = scheme
    return transport


def build_jwt_strategy(auth: CookieAuthSettings) -> JWTStrategy[User, uuid.UUID]:
    return JWTStrategy(secret=auth.secret, lifetime_seconds=auth.lifetime_seconds)


def build_cookie_backend(auth: CookieAuthSettings) -> AuthenticationBackend[User, uuid.UUID]:
    return AuthenticationBackend(
        name="cookie",
        transport=build_cookie_transport(auth),
        get_strategy=lambda: build_jwt_strategy(auth),
    )


def make_user_manager_context(sessions: SessionFactory, *, secret: str):
    @asynccontextmanager
    async def user_manager_ctx() -> AsyncGenerator[UserManager]:
        async with sessions() as session:
            user_db: SQLAlchemyUserDatabase[User, uuid.UUID] = SQLAlchemyUserDatabase(
                session, User, OAuthAccount
            )
            yield UserManager(user_db, secret=secret)

    return user_manager_ctx


__all__ = [
    "CookieAuthSettings",
    "UserCreate",
    "UserManager",
    "UserRead",
    "build_cookie_backend",
    "build_cookie_transport",
    "build_jwt_strategy",
    "make_user_manager_context",
]
