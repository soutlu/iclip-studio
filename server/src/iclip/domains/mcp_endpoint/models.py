from __future__ import annotations

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal

TokenKind = Literal["access", "refresh"]


@dataclass(frozen=True, slots=True)
class PendingRequest:
    client_id: str
    params: Mapping[str, Any]


@dataclass(frozen=True, slots=True)
class ApprovedCode:
    request_id: str
    client_id: str
    user_id: uuid.UUID
    params: Mapping[str, Any]
    expires_at: datetime


@dataclass(frozen=True, slots=True)
class GrantToken:
    token_hash: str
    kind: TokenKind
    client_id: str
    user_id: uuid.UUID
    scopes: tuple[str, ...]
    resource: str
    expires_at: datetime
    grant_id: uuid.UUID


@dataclass(frozen=True, slots=True)
class ConsentView:
    client_name: str | None
    redirect_host: str
    returns_to_this_device: bool


__all__ = ["ApprovedCode", "ConsentView", "GrantToken", "PendingRequest", "TokenKind"]
