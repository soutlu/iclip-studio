from __future__ import annotations

import json

import httpx
from sqlalchemy import text

from tests.helpers.pg import connected


async def register_and_login(
    client: httpx.AsyncClient,
    *,
    username: str = "logan",
    email: str = "logan@example.com",
    password: str = "password-123",
) -> str:
    created = await client.post(
        "/auth/register",
        json={"email": email, "password": password, "username": username},
    )
    assert created.status_code == 201, created.text
    logged_in = await client.post("/auth/login", data={"username": username, "password": password})
    assert logged_in.status_code == 204, logged_in.text
    return str(created.json()["id"])


async def set_roles_in_db(pg_url: str, email: str, roles: list[str]) -> None:
    async with connected(pg_url) as conn:
        await conn.execute(
            text("UPDATE iclip.users SET roles = CAST(:roles AS jsonb) WHERE email = :email"),
            {"roles": json.dumps(roles), "email": email},
        )


async def set_display_name_in_db(pg_url: str, email: str, display_name: str) -> None:
    async with connected(pg_url) as conn:
        await conn.execute(
            text("UPDATE iclip.users SET display_name = :name WHERE email = :email"),
            {"name": display_name, "email": email},
        )


async def set_departments_in_db(pg_url: str, email: str, names: list[str]) -> None:
    departments = [{"id": number, "name": name} for number, name in enumerate(names, start=1)]
    async with connected(pg_url) as conn:
        await conn.execute(
            text(
                "UPDATE iclip.users SET departments = CAST(:departments AS jsonb)"
                " WHERE email = :email"
            ),
            {"departments": json.dumps(departments), "email": email},
        )


async def set_direct_permissions_in_db(pg_url: str, email: str, permissions: list[str]) -> None:
    async with connected(pg_url) as conn:
        await conn.execute(
            text(
                "UPDATE iclip.users SET direct_permissions = CAST(:permissions AS jsonb)"
                " WHERE email = :email"
            ),
            {"permissions": json.dumps(permissions), "email": email},
        )


async def login_as_editor(
    client: httpx.AsyncClient, pg_url: str, *, username: str = "logan"
) -> str:
    email = f"{username}@example.com"
    user_id = await register_and_login(client, username=username, email=email)
    await set_roles_in_db(pg_url, email, ["editor"])
    return user_id


__all__ = [
    "login_as_editor",
    "register_and_login",
    "set_direct_permissions_in_db",
    "set_display_name_in_db",
    "set_roles_in_db",
]
