from __future__ import annotations

from collections.abc import Mapping
from typing import cast

import httpx
from starlette.requests import Request
from starlette.responses import PlainTextResponse
from starlette.types import Receive, Scope, Send

from iclip.domains.identity.middleware import PrincipalMiddleware, PrincipalResolver, principal_of
from iclip.domains.identity.models import Principal

INTERNAL_PREFIX = "/internal/runtime/"


class CountingResolver:
    def __init__(self) -> None:
        self.lookups = 0

    async def resolve(
        self, headers: Mapping[str, str], cookies: Mapping[str, str]
    ) -> Principal | None:
        self.lookups += 1
        return None


async def _echo_principal(scope: Scope, receive: Receive, send: Send) -> None:
    request = Request(scope, receive)
    anonymous = principal_of(request) is None
    await PlainTextResponse("anonymous" if anonymous else "resolved")(scope, receive, send)


async def test_an_internal_path_never_looks_up_an_api_key() -> None:
    resolver = CountingResolver()
    app = PrincipalMiddleware(
        _echo_principal,
        resolver=cast("PrincipalResolver", resolver),
        anonymous_prefixes=(INTERNAL_PREFIX,),
    )
    bearer = {"Authorization": "Bearer runtime-internal-token-0123456789-abcdef"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        internal = await client.post(f"{INTERNAL_PREFIX}hooks/gate", headers=bearer)
        assert (internal.text, resolver.lookups) == ("anonymous", 0)

        public = await client.get("/conversations", headers=bearer)
        assert (public.text, resolver.lookups) == ("anonymous", 1)
