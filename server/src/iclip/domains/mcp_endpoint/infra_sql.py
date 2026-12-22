from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Column,
    DateTime,
    Index,
    MetaData,
    Table,
    Text,
    Uuid,
    delete,
    func,
    insert,
    select,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.engine.row import RowMapping
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from iclip.domains.mcp_endpoint.models import ApprovedCode, GrantToken, PendingRequest, TokenKind
from iclip.platform.db.schema import DB_SCHEMA

metadata_obj = MetaData(schema=DB_SCHEMA)

clients_table = Table(
    "mcp_oauth_clients",
    metadata_obj,
    Column("client_id", Text, primary_key=True),
    Column("info", JSONB, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False, server_default=func.now()),
)

requests_table = Table(
    "mcp_oauth_requests",
    metadata_obj,
    Column("id", Text, primary_key=True),
    Column("client_id", Text, nullable=False),
    Column("params", JSONB, nullable=False),
    Column("user_id", Uuid, nullable=True),
    Column("code_hash", Text, nullable=True),
    Column("expires_at", DateTime(timezone=True), nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False, server_default=func.now()),
)

_REQUESTS = requests_table.c

Index(
    "ix_mcp_oauth_requests_code",
    _REQUESTS.code_hash,
    unique=True,
    postgresql_where=_REQUESTS.code_hash.is_not(None),
)

tokens_table = Table(
    "mcp_oauth_tokens",
    metadata_obj,
    Column("token_hash", Text, primary_key=True),
    Column("kind", Text, nullable=False),
    Column("client_id", Text, nullable=False),
    Column("user_id", Uuid, nullable=False),
    Column("scope", Text, nullable=False),
    Column("resource", Text, nullable=False),
    Column("expires_at", DateTime(timezone=True), nullable=False),
    Column("grant_id", Uuid, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False, server_default=func.now()),
)

_TOKENS = tokens_table.c

Index("ix_mcp_oauth_tokens_grant", _TOKENS.grant_id)


def _pending(row: RowMapping) -> PendingRequest:
    return PendingRequest(client_id=row["client_id"], params=row["params"])


def _token(row: RowMapping) -> GrantToken:
    return GrantToken(
        token_hash=row["token_hash"],
        kind=row["kind"],
        client_id=row["client_id"],
        user_id=row["user_id"],
        scopes=tuple(row["scope"].split()),
        resource=row["resource"],
        expires_at=row["expires_at"],
        grant_id=row["grant_id"],
    )


def _token_values(token: GrantToken) -> dict[str, Any]:
    return {
        "token_hash": token.token_hash,
        "kind": token.kind,
        "client_id": token.client_id,
        "user_id": token.user_id,
        "scope": " ".join(token.scopes),
        "resource": token.resource,
        "expires_at": token.expires_at,
        "grant_id": token.grant_id,
    }


async def _insert_tokens(conn: AsyncConnection, tokens: Sequence[GrantToken]) -> None:
    await conn.execute(insert(tokens_table), [_token_values(token) for token in tokens])


class SqlMcpOAuthStore:
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    async def add_client(self, client_id: str, info: Mapping[str, Any]) -> None:
        async with self._engine.begin() as conn:
            await conn.execute(insert(clients_table).values(client_id=client_id, info=dict(info)))

    async def get_client(self, client_id: str) -> Mapping[str, Any] | None:
        statement = select(clients_table.c.info).where(clients_table.c.client_id == client_id)
        async with self._engine.connect() as conn:
            return (await conn.execute(statement)).scalar_one_or_none()

    async def purge_expired(self, now: datetime) -> None:
        async with self._engine.begin() as conn:
            await conn.execute(delete(requests_table).where(_REQUESTS.expires_at <= now))
            await conn.execute(delete(tokens_table).where(_TOKENS.expires_at <= now))

    async def add_request(
        self,
        request_id: str,
        client_id: str,
        params: Mapping[str, Any],
        *,
        expires_at: datetime,
    ) -> None:
        async with self._engine.begin() as conn:
            await conn.execute(
                insert(requests_table).values(
                    id=request_id, client_id=client_id, params=dict(params), expires_at=expires_at
                )
            )

    async def pending(self, request_id: str, now: datetime) -> PendingRequest | None:
        statement = select(_REQUESTS.client_id, _REQUESTS.params).where(
            _REQUESTS.id == request_id,
            _REQUESTS.code_hash.is_(None),
            _REQUESTS.expires_at > now,
        )
        async with self._engine.connect() as conn:
            row = (await conn.execute(statement)).mappings().one_or_none()
        return None if row is None else _pending(row)

    async def approve(
        self,
        request_id: str,
        *,
        user_id: uuid.UUID,
        code_hash: str,
        expires_at: datetime,
        now: datetime,
    ) -> PendingRequest | None:
        statement = (
            update(requests_table)
            .where(
                _REQUESTS.id == request_id,
                _REQUESTS.code_hash.is_(None),
                _REQUESTS.expires_at > now,
            )
            .values(user_id=user_id, code_hash=code_hash, expires_at=expires_at)
            .returning(_REQUESTS.client_id, _REQUESTS.params)
        )
        async with self._engine.begin() as conn:
            row = (await conn.execute(statement)).mappings().one_or_none()
        return None if row is None else _pending(row)

    async def deny(self, request_id: str, now: datetime) -> PendingRequest | None:
        statement = (
            delete(requests_table)
            .where(
                _REQUESTS.id == request_id,
                _REQUESTS.code_hash.is_(None),
                _REQUESTS.expires_at > now,
            )
            .returning(_REQUESTS.client_id, _REQUESTS.params)
        )
        async with self._engine.begin() as conn:
            row = (await conn.execute(statement)).mappings().one_or_none()
        return None if row is None else _pending(row)

    async def approved_code(self, code_hash: str, now: datetime) -> ApprovedCode | None:
        statement = select(
            _REQUESTS.id,
            _REQUESTS.client_id,
            _REQUESTS.user_id,
            _REQUESTS.params,
            _REQUESTS.expires_at,
        ).where(_REQUESTS.code_hash == code_hash, _REQUESTS.expires_at > now)
        async with self._engine.connect() as conn:
            row = (await conn.execute(statement)).mappings().one_or_none()
        if row is None:
            return None
        return ApprovedCode(
            request_id=row["id"],
            client_id=row["client_id"],
            user_id=row["user_id"],
            params=row["params"],
            expires_at=row["expires_at"],
        )

    async def redeem_code(
        self, code_hash: str, now: datetime, tokens: Sequence[GrantToken]
    ) -> bool:
        statement = (
            delete(requests_table)
            .where(_REQUESTS.code_hash == code_hash, _REQUESTS.expires_at > now)
            .returning(_REQUESTS.id)
        )
        async with self._engine.begin() as conn:
            if (await conn.execute(statement)).one_or_none() is None:
                return False
            await _insert_tokens(conn, tokens)
        return True

    async def token(self, token_hash: str, kind: TokenKind, now: datetime) -> GrantToken | None:
        statement = select(tokens_table).where(
            _TOKENS.token_hash == token_hash, _TOKENS.kind == kind, _TOKENS.expires_at > now
        )
        async with self._engine.connect() as conn:
            row = (await conn.execute(statement)).mappings().one_or_none()
        return None if row is None else _token(row)

    async def rotate(self, refresh_hash: str, now: datetime, tokens: Sequence[GrantToken]) -> bool:
        statement = (
            delete(tokens_table)
            .where(
                _TOKENS.token_hash == refresh_hash,
                _TOKENS.kind == "refresh",
                _TOKENS.expires_at > now,
            )
            .returning(_TOKENS.grant_id)
        )
        async with self._engine.begin() as conn:
            grant_id = (await conn.execute(statement)).scalar_one_or_none()
            if grant_id is None:
                return False
            await conn.execute(delete(tokens_table).where(_TOKENS.grant_id == grant_id))
            await _insert_tokens(conn, tokens)
        return True


__all__ = ["SqlMcpOAuthStore", "metadata_obj"]
