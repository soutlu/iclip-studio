from __future__ import annotations

import uuid
from dataclasses import replace
from datetime import UTC, datetime

from iclip.common.errors import NotFound
from iclip.domains.identity.models import Principal, UserAccount


def make_account(
    *,
    user_id: uuid.UUID | None = None,
    roles: tuple[str, ...] = ("editor",),
    direct_permissions: frozenset[str] = frozenset(),
    is_active: bool = True,
    username: str | None = "logan",
    email: str = "logan@example.com",
    model_group: str | None = None,
) -> UserAccount:
    return UserAccount(
        id=user_id or uuid.uuid4(),
        email=email,
        username=username,
        display_name="Logan",
        avatar_url="",
        roles=roles,
        direct_permissions=direct_permissions,
        is_active=is_active,
        city="",
        job_title="",
        departments=(),
        created_at=datetime.now(UTC),
        last_login_at=None,
        model_group=model_group,
    )


class FakePrincipals:
    def __init__(self, *principals: Principal) -> None:
        self._principals = {principal.user_id: principal for principal in principals}
        self.asked: list[uuid.UUID] = []

    async def __call__(self, user_id: uuid.UUID) -> Principal:
        self.asked.append(user_id)
        principal = self._principals.get(user_id)
        if principal is None:
            raise NotFound("用户不存在")
        return principal


class InMemoryUserRepository:
    def __init__(self, accounts: list[UserAccount] | None = None) -> None:
        self.accounts: dict[uuid.UUID, UserAccount] = {
            account.id: account for account in accounts or []
        }

    async def get(self, user_id: uuid.UUID) -> UserAccount | None:
        return self.accounts.get(user_id)

    async def list_page(self, *, offset: int, limit: int) -> tuple[tuple[UserAccount, ...], int]:
        ordered = sorted(self.accounts.values(), key=lambda a: a.created_at or datetime.now(UTC))
        return tuple(ordered[offset : offset + limit]), len(ordered)

    async def update_access_fields(
        self,
        user_id: uuid.UUID,
        *,
        roles: tuple[str, ...] | None,
        direct_permissions: frozenset[str] | None,
        is_active: bool | None,
    ) -> UserAccount | None:
        account = self.accounts.get(user_id)
        if account is None:
            return None
        if roles is not None:
            account = replace(account, roles=roles)
        if direct_permissions is not None:
            account = replace(account, direct_permissions=direct_permissions)
        if is_active is not None:
            account = replace(account, is_active=is_active)
        self.accounts[user_id] = account
        return account

    async def set_model_group(
        self, user_id: uuid.UUID, model_group: str | None
    ) -> UserAccount | None:
        account = self.accounts.get(user_id)
        if account is None:
            return None
        self.accounts[user_id] = replace(account, model_group=model_group)
        return self.accounts[user_id]

    async def ensure_role(self, user_id: uuid.UUID, role: str) -> None:
        account = self.accounts.get(user_id)
        if account is not None and role not in account.roles:
            self.accounts[user_id] = replace(account, roles=(*account.roles, role))

    async def touch_last_login(self, user_id: uuid.UUID, at: datetime) -> None:
        pass

    async def ensure_by_name(self, username: str, *, email: str) -> uuid.UUID:
        for account in self.accounts.values():
            if account.username == username:
                return account.id
        placeholder = make_account(username=username, email=email, roles=())
        self.accounts[placeholder.id] = placeholder
        return placeholder.id

    async def sync_sso_profile(self, user_id: uuid.UUID, **_: object) -> None:
        pass
