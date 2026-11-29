from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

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


@asynccontextmanager
async def _root_client(
    app: FastAPI, client: httpx.AsyncClient, pg_url: str
) -> AsyncGenerator[httpx.AsyncClient]:
    await register_and_login(client)
    await set_roles_in_db(pg_url, "logan@example.com", ["root"])
    async with make_client(app) as root:
        await root.post("/auth/login", data={"username": "logan", "password": "password-123"})
        yield root


async def test_issue_bearer_call_and_revoke(
    app: FastAPI, client: httpx.AsyncClient, migrated_pg: str
) -> None:
    async with _root_client(app, client, migrated_pg) as root:
        created = await root.post(
            "/api-keys", json={"name": "ci", "permissions": ["collections:read", "agent:read"]}
        )
        assert created.status_code == 201, created.text
        payload = created.json()["apiKey"]
        token = payload["token"]
        assert token.startswith("iclip_sk_")
        assert payload["tokenPrefix"] == token[:16]

        listed = await root.get("/api-keys")
        assert listed.status_code == 200
        rows = listed.json()["apiKeys"]
        assert len(rows) == 1
        assert "token" not in rows[0]
        assert rows[0]["tokenPrefix"] == token[:16]

        async with make_client(app) as machine:
            me = await machine.get("/users/me", headers={"Authorization": f"Bearer {token}"})
            assert me.status_code == 200
            assert me.json()["user"]["username"] == "logan"
            assert set(me.json()["user"]["permissions"]) == {"collections:read", "agent:read"}

            revoked = await root.delete(f"/api-keys/{payload['id']}")
            assert revoked.status_code == 204

            after = await machine.get("/users/me", headers={"Authorization": f"Bearer {token}"})
            assert after.status_code == 401


async def test_api_key_issuing_guards_and_revocation_isolation(
    app: FastAPI, client: httpx.AsyncClient, migrated_pg: str
) -> None:
    async with _root_client(app, client, migrated_pg) as root:
        unknown = await root.post("/api-keys", json={"name": "bad", "permissions": ["root:all"]})
        assert unknown.status_code == 422
        empty = await root.post("/api-keys", json={"name": "empty", "permissions": []})
        assert empty.status_code == 422

        issuer_key = await root.post(
            "/api-keys", json={"name": "issuer", "permissions": ["api_keys:issue"]}
        )
        assert issuer_key.status_code == 201, issuer_key.text
        issuer_token = issuer_key.json()["apiKey"]["token"]
        key_id = issuer_key.json()["apiKey"]["id"]
        assert (await root.delete(f"/api-keys/{uuid.uuid4()}")).status_code == 404

        async with make_client(app) as machine:
            nested = await machine.post(
                "/api-keys",
                json={"name": "nested", "permissions": ["agent:read"]},
                headers={"Authorization": f"Bearer {issuer_token}"},
            )
            assert nested.status_code == 403

        async with make_client(app) as viewer:
            viewer_id = await register_and_login(viewer, username="vic", email="vic@example.com")
            assert (
                await viewer.post(
                    "/api-keys", json={"name": "k", "permissions": ["collections:read"]}
                )
            ).status_code == 403
            assert (await viewer.delete(f"/api-keys/{key_id}")).status_code == 404

            granted = await root.patch(
                f"/users/{viewer_id}", json={"directPermissions": ["api_keys:issue"]}
            )
            assert granted.status_code == 200, granted.text
            too_much = await viewer.post(
                "/api-keys", json={"name": "k", "permissions": ["collections:write"]}
            )
            assert too_much.status_code == 403
            capped = await viewer.post(
                "/api-keys", json={"name": "k", "permissions": ["collections:read"]}
            )
            assert capped.status_code == 201, capped.text
            assert capped.json()["apiKey"]["permissions"] == ["collections:read"]


async def test_expired_inactive_owner_custom_and_invalid_tokens(
    app: FastAPI, client: httpx.AsyncClient, engine: AsyncEngine, migrated_pg: str
) -> None:
    forged = await client.get(
        "/users/me", headers={"Authorization": "Bearer iclip_sk_forged-token"}
    )
    assert forged.status_code == 401

    async with _root_client(app, client, migrated_pg) as root:
        owner_id = uuid.UUID((await root.get("/users/me")).json()["user"]["id"])
        expiring = await root.post(
            "/api-keys", json={"name": "exp", "permissions": ["collections:read"]}
        )
        expiring_id = uuid.UUID(expiring.json()["apiKey"]["id"])
        expiring_token = expiring.json()["apiKey"]["token"]

        live = await root.post("/api-keys", json={"name": "ops", "permissions": ["users:manage"]})
        live_token = live.json()["apiKey"]["token"]

        custom_token = validate_api_key_token("Zq7fN2xLb9TmKd4Rv1WyPc6Hs8Gj3Ute")
        custom_record = ApiKeyRecord(
            id=uuid.uuid4(),
            owner_user_id=owner_id,
            name="上游对接",
            token_prefix=api_key_token_prefix(custom_token),
            permissions=frozenset({"collections:read"}),
            expires_at=None,
            revoked_at=None,
            last_used_at=None,
            created_at=None,
        )
        await SqlApiKeyRepository(async_sessionmaker(engine, expire_on_commit=False)).add(
            custom_record, token_hash=hash_api_key_token(custom_token)
        )

    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE iclip.api_keys SET expires_at = now() - interval '1 second' WHERE id = :id"
            ),
            {"id": expiring_id},
        )

    async with make_client(app) as machine:
        assert (
            await machine.get("/users/me", headers={"Authorization": f"Bearer {expiring_token}"})
        ).status_code == 401

        custom_me = await machine.get(
            "/users/me", headers={"Authorization": f"Bearer {custom_token}"}
        )
        assert custom_me.status_code == 200
        assert custom_me.json()["user"]["permissions"] == ["collections:read"]

        live_headers = {"Authorization": f"Bearer {live_token}"}
        assert (await machine.get("/users", headers=live_headers)).status_code == 200
        await set_roles_in_db(migrated_pg, "logan@example.com", ["viewer"])
        assert (await machine.get("/users", headers=live_headers)).status_code == 200

        async with engine.begin() as conn:
            await conn.execute(
                text("UPDATE iclip.users SET is_active = false WHERE id = :id"),
                {"id": owner_id},
            )
        assert (await machine.get("/users/me", headers=live_headers)).status_code == 401
