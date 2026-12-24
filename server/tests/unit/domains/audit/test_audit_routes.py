from __future__ import annotations

import asyncio
import uuid
from datetime import datetime
from typing import Any

import pytest
from fastapi import FastAPI

from iclip.domains.audit.api import create_audit_router
from iclip.domains.audit.schemas import OverviewOut
from iclip.domains.audit.service import AuditService
from iclip.domains.identity.public import MANAGE_PERMISSION, Principal
from tests.helpers.app import app_with_principal, make_client

pytestmark = pytest.mark.unit


class StalledAudit(AuditService):
    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.cancelled = False

    async def overview(self, *, since: datetime, until: datetime | None = None) -> OverviewOut:
        self.started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        raise AssertionError


def audit_app(service: AuditService) -> FastAPI:
    app = app_with_principal(
        Principal(
            kind="user",
            user_id=uuid.uuid4(),
            permissions=frozenset({MANAGE_PERMISSION}),
            audit_label="t",
        )
    )
    app.include_router(create_audit_router(service))
    return app


async def test_a_rejected_request_is_answered_at_once() -> None:
    async with asyncio.timeout(5), make_client(audit_app(StalledAudit())) as http:
        response = await http.get("/audit/overview")

    assert response.status_code == 422


async def test_a_client_that_leaves_cancels_the_computation() -> None:
    service = StalledAudit()
    app = audit_app(service)
    messages = iter([{"type": "http.request", "body": b"", "more_body": False}])

    async def receive() -> dict[str, Any]:
        for message in messages:
            return message
        await service.started.wait()
        return {"type": "http.disconnect"}

    async def send(message: Any) -> None: ...

    scope = {
        "type": "http",
        "method": "GET",
        "path": "/audit/overview",
        "query_string": b"since=2026-09-01T00:00:00Z",
        "headers": [],
    }
    async with asyncio.timeout(5):
        await app(scope, receive, send)

    assert service.cancelled
