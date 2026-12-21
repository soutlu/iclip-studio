from __future__ import annotations

from typing import Annotated, Final

from fastapi import APIRouter, Depends

from iclip.domains.identity.public import Principal, require_authenticated
from iclip.domains.mcp_endpoint.schemas import ConsentDecisionOut, ConsentRequestOut
from iclip.domains.mcp_endpoint.service import AuthorizationServer

CONSENT_REQUESTS_PREFIX: Final = "/oauth/requests"

SignedIn = Annotated[Principal, Depends(require_authenticated)]


def create_consent_router(server: AuthorizationServer) -> APIRouter:
    router = APIRouter(prefix=CONSENT_REQUESTS_PREFIX, tags=["oauth"])

    @router.get("/{request_id}", response_model=ConsentRequestOut)
    async def read_consent_request(request_id: str) -> ConsentRequestOut:
        """读取一条待确认的授权请求，无需登录：登录页要先说明是哪个客户端在申请，请求 id 不可猜。
        不存在、已过期或已处理过的一律 404。"""

        view = await server.consent(request_id)
        return ConsentRequestOut(
            client_name=view.client_name,
            redirect_host=view.redirect_host,
            returns_to_this_device=view.returns_to_this_device,
        )

    @router.post("/{request_id}:approve", response_model=ConsentDecisionOut)
    async def approve_consent_request(request_id: str, principal: SignedIn) -> ConsentDecisionOut:
        """当前登录账号同意授权：签一次性授权码，答复带 ``code`` 与 ``state`` 的回跳地址。

        每条请求只能处理一次，之后读取与处理都是 404；API key 调用答 403。"""

        return ConsentDecisionOut(redirect_url=await server.approve(principal, request_id))

    @router.post("/{request_id}:deny", response_model=ConsentDecisionOut)
    async def deny_consent_request(request_id: str, principal: SignedIn) -> ConsentDecisionOut:
        """当前登录账号拒绝授权，答复带 ``error=access_denied`` 与 ``state`` 的回跳地址。

        每条请求只能处理一次，之后读取与处理都是 404；API key 调用答 403。"""

        return ConsentDecisionOut(redirect_url=await server.deny(principal, request_id))

    return router


__all__ = ["CONSENT_REQUESTS_PREFIX", "create_consent_router"]
