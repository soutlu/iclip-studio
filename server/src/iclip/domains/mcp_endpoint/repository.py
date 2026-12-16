from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any, Protocol

from iclip.domains.mcp_endpoint.models import ApprovedCode, GrantToken, PendingRequest, TokenKind


class McpOAuthStore(Protocol):
    async def add_client(self, client_id: str, info: Mapping[str, Any]) -> None: ...

    async def get_client(self, client_id: str) -> Mapping[str, Any] | None: ...

    async def purge_expired(self, now: datetime) -> None: ...

    async def add_request(
        self,
        request_id: str,
        client_id: str,
        params: Mapping[str, Any],
        *,
        expires_at: datetime,
    ) -> None: ...

    async def pending(self, request_id: str, now: datetime) -> PendingRequest | None: ...

    async def approve(
        self,
        request_id: str,
        *,
        user_id: uuid.UUID,
        code_hash: str,
        expires_at: datetime,
        now: datetime,
    ) -> PendingRequest | None: ...

    async def deny(self, request_id: str, now: datetime) -> PendingRequest | None: ...

    async def approved_code(self, code_hash: str, now: datetime) -> ApprovedCode | None: ...

    async def redeem_code(
        self, code_hash: str, now: datetime, tokens: Sequence[GrantToken]
    ) -> bool: ...

    async def token(self, token_hash: str, kind: TokenKind, now: datetime) -> GrantToken | None: ...

    async def rotate(
        self, refresh_hash: str, now: datetime, tokens: Sequence[GrantToken]
    ) -> bool: ...


__all__ = ["McpOAuthStore"]
