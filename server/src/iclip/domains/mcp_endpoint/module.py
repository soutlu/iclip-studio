from __future__ import annotations

from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from typing import Any, Final

from mcp.server.auth.routes import AUTHORIZATION_PATH, REGISTRATION_PATH, TOKEN_PATH
from mcp.server.auth.settings import AuthSettings, ClientRegistrationOptions
from mcp.server.transport_security import TransportSecuritySettings
from starlette.types import ASGIApp

from iclip.domains.mcp_endpoint.api import create_consent_router
from iclip.domains.mcp_endpoint.repository import McpOAuthStore
from iclip.domains.mcp_endpoint.service import SCOPE, AuthorizationServer, PrincipalOf
from iclip.domains.mcp_endpoint.tools import DisplayNames, build_mcp_server
from iclip.domains.tasks.public import TaskService

MCP_PATH: Final = "/mcp"
PUBLIC_MCP_PATH: Final = "/api/mcp"

ENDPOINT_PATHS: Final = frozenset({MCP_PATH, AUTHORIZATION_PATH, TOKEN_PATH, REGISTRATION_PATH})
METADATA_PREFIXES: Final = (
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-protected-resource",
)


@dataclass(frozen=True)
class McpEndpointModule:
    routers: tuple[Any, ...]
    app: ASGIApp
    run: Callable[[], AbstractAsyncContextManager[None]]


def build_mcp_endpoint_module(
    store: McpOAuthStore,
    tasks: TaskService,
    *,
    principal_of: PrincipalOf,
    display_names: DisplayNames,
    site_origin: str,
) -> McpEndpointModule:
    resource = f"{site_origin}{PUBLIC_MCP_PATH}"
    provider = AuthorizationServer(
        store, site_origin=site_origin, resource=resource, principal_of=principal_of
    )
    server = build_mcp_server(
        provider,
        # 地址以字符串交给库校验：库对字符串保留空路径，issuer 才不会多出结尾的斜杠（RFC 8414 要求逐字相等）。
        auth=AuthSettings.model_validate(
            {
                "issuer_url": site_origin,
                "resource_server_url": resource,
                "validate_token_resource": True,
                "required_scopes": [SCOPE],
                "client_registration_options": ClientRegistrationOptions(
                    enabled=True, valid_scopes=[SCOPE], default_scopes=[SCOPE]
                ),
            }
        ),
        tasks=tasks,
        principal_of=principal_of,
        display_names=display_names,
    )
    app = server.streamable_http_app(
        streamable_http_path=MCP_PATH,
        stateless_http=True,
        json_response=True,
        # 库只按 Host 与 Origin 白名单防 DNS 重绑定，开着就会拒掉真实域名的 Host 和桌面客户端自带的
        # Origin；这里凭证是 Bearer 令牌而不是浏览器自动带的 Cookie，所以关掉。
        transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
    )
    return McpEndpointModule(
        routers=(create_consent_router(provider),),
        app=app,
        run=server.session_manager.run,
    )


__all__ = [
    "ENDPOINT_PATHS",
    "METADATA_PREFIXES",
    "McpEndpointModule",
    "build_mcp_endpoint_module",
]
