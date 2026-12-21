from __future__ import annotations

import uuid

import httpx
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from iclip.domains.identity.infra_sql import SqlApiKeyRepository
from iclip.domains.identity.models import ApiKeyRecord
from iclip.domains.identity.service import (
    api_key_token_prefix,
    hash_api_key_token,
    validate_api_key_token,
)
from tests.helpers.app import make_client
from tests.helpers.auth import register_and_login, set_roles_in_db


async def test_api_key_issue_bearer_revoke_guards_and_isolation(
    app: FastAPI, client: httpx.AsyncClient, migrated_pg: str
) -> None:
    await register_and_login(client)
    await set_roles_in_db(migrated_pg, "logan@example.com", ["root"])

    # Validation guards
    assert (
        await client.post("/api-keys", json={"name": "bad", "permissions": ["root:all"]})
    ).status_code == 422
    assert (
        await client.post("/api-keys", json={"name": "empty", "permissions": []})
    ).status_code == 422
    naive = {"name": "naive", "permissions": ["agent:read"], "expiresAt": "2999-01-01T00:00:00"}
    assert (await client.post("/api-keys", json=naive)).status_code == 422
    assert (await client.delete(f"/api-keys/{uuid.uuid4()}")).status_code == 404

    # Issue, list without token, bearer auth, revoke
    created = await client.post(
        "/api-keys", json={"name": "ci", "permissions": ["collections:read", "agent:read"]}
    )
    assert created.status_code == 201, created.text
    payload = created.json()["apiKey"]
    token = payload["token"]
    assert token.startswith("iclip_sk_") and payload["tokenPrefix"] == token[:16]

    rows = (await client.get("/api-keys")).json()["apiKeys"]
    assert len(rows) == 1 and "token" not in rows[0] and rows[0]["tokenPrefix"] == token[:16]

    async with make_client(app) as machine:
        me = await machine.get("/users/me", headers={"Authorization": f"Bearer {token}"})
        assert me.status_code == 200 and me.json()["user"]["username"] == "logan"
        assert set(me.json()["user"]["permissions"]) == {"collections:read", "agent:read"}
        assert (await client.delete(f"/api-keys/{payload['id']}")).status_code == 204
        assert (
            await machine.get("/users/me", headers={"Authorization": f"Bearer {token}"})
        ).status_code == 401

    # Nested issuing forbidden; non-owner cannot revoke; viewer permission ceiling enforced
    issuer = (
        await client.post("/api-keys", json={"name": "issuer", "permissions": ["api_keys:issue"]})
    ).json()["apiKey"]
    async with make_client(app) as machine:
        assert (
            await machine.post(
                "/api-keys",
                json={"name": "nested", "permissions": ["agent:read"]},
                headers={"Authorization": f"Bearer {issuer['token']}"},
            )
        ).status_code == 403

    async with make_client(app) as viewer:
        viewer_id = await register_and_login(viewer, username="vic", email="vic@example.com")
        await set_roles_in_db(migrated_pg, "vic@example.com", ["viewer"])
        assert (
            await viewer.post("/api-keys", json={"name": "k", "permissions": ["collections:read"]})
        ).status_code == 403
        assert (await viewer.delete(f"/api-keys/{issuer['id']}")).status_code == 404
        assert (
            await client.patch(
                f"/users/{viewer_id}", json={"directPermissions": ["api_keys:issue"]}
            )
        ).status_code == 200
        assert (
            await viewer.post("/api-keys", json={"name": "k", "permissions": ["collections:write"]})
        ).status_code == 403
        capped = await viewer.post(
            "/api-keys",
            json={
                "name": "k",
                "permissions": ["collections:read"],
                "expiresAt": "2999-01-01T08:00:00+08:00",
            },
        )
        assert capped.status_code == 201 and capped.json()["apiKey"]["permissions"] == [
            "collections:read"
        ]
        assert capped.json()["apiKey"]["expiresAt"] == "2999-01-01T00:00:00Z"


async def test_expired_inactive_owner_custom_and_invalid_tokens(
    app: FastAPI, client: httpx.AsyncClient, engine: AsyncEngine, migrated_pg: str
) -> None:
    assert (
        await client.get("/users/me", headers={"Authorization": "Bearer iclip_sk_forged-token"})
    ).status_code == 401

    owner_id = uuid.UUID(await register_and_login(client))
    await set_roles_in_db(migrated_pg, "logan@example.com", ["root"])
    expiring = (
        await client.post("/api-keys", json={"name": "exp", "permissions": ["collections:read"]})
    ).json()["apiKey"]
    live = (
        await client.post("/api-keys", json={"name": "ops", "permissions": ["users:manage"]})
    ).json()["apiKey"]

    custom_token = validate_api_key_token("Zq7fN2xLb9TmKd4Rv1WyPc6Hs8Gj3Ute")
    await SqlApiKeyRepository(async_sessionmaker(engine, expire_on_commit=False)).add(
        ApiKeyRecord(
            id=uuid.uuid4(),
            owner_user_id=owner_id,
            name="上游对接",
            token_prefix=api_key_token_prefix(custom_token),
            permissions=frozenset({"collections:read"}),
            expires_at=None,
            revoked_at=None,
            last_used_at=None,
            created_at=None,
        ),
        token_hash=hash_api_key_token(custom_token),
    )
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE iclip.api_keys SET expires_at = now() - interval '1 second' WHERE id = :id"
            ),
            {"id": uuid.UUID(expiring["id"])},
        )

    async with make_client(app) as machine:
        assert (
            await machine.get("/users/me", headers={"Authorization": f"Bearer {expiring['token']}"})
        ).status_code == 401
        custom_me = await machine.get(
            "/users/me", headers={"Authorization": f"Bearer {custom_token}"}
        )
        assert custom_me.status_code == 200 and custom_me.json()["user"]["permissions"] == [
            "collections:read"
        ]

        live_headers = {"Authorization": f"Bearer {live['token']}"}
        assert (await machine.get("/users", headers=live_headers)).status_code == 200
        await set_roles_in_db(migrated_pg, "logan@example.com", ["viewer"])
        assert (await machine.get("/users", headers=live_headers)).status_code == 200

        async with engine.begin() as conn:
            await conn.execute(
                text("UPDATE iclip.users SET is_active = false WHERE id = :id"), {"id": owner_id}
            )
        assert (await machine.get("/users/me", headers=live_headers)).status_code == 401
