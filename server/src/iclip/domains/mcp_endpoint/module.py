from __future__ import annotations

from collections.abc import Callable, Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

import structlog
from mcp.server.auth.routes import AUTHORIZATION_PATH, REGISTRATION_PATH, TOKEN_PATH
from mcp.server.auth.settings import AuthSettings, ClientRegistrationOptions
from mcp.server.transport_security import TransportSecuritySettings
from starlette.types import ASGIApp

from iclip.domains.mcp_endpoint.api import CONSENT_REQUESTS_PREFIX, create_consent_router
from iclip.domains.mcp_endpoint.deliveries import VideoUploads
from iclip.domains.mcp_endpoint.reads import Profiles
from iclip.domains.mcp_endpoint.repository import McpOAuthStore
from iclip.domains.mcp_endpoint.resources import UI_DIR, missing_card_pages
from iclip.domains.mcp_endpoint.service import SCOPE, AuthorizationServer, PrincipalOf
from iclip.domains.mcp_endpoint.tools import build_mcp_server
from iclip.domains.tasks.public import TaskService

_logger = structlog.stdlib.get_logger(__name__)

MCP_PATH: Final = "/mcp"
PUBLIC_MCP_PATH: Final = "/api/mcp"

OAUTH_PATHS: Final = frozenset({AUTHORIZATION_PATH, TOKEN_PATH, REGISTRATION_PATH})
ENDPOINT_PATHS: Final = OAUTH_PATHS | {MCP_PATH}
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
    profiles: Profiles,
    site_origin: str,
    media_origins: Sequence[str],
    uploads: VideoUploads | None,
    ui_dir: Path = UI_DIR,
) -> McpEndpointModule:
    """``media_origins`` 是卡片里图片与视频所在的源；``uploads`` 为空表示没有配置对象存储，不能交付视频；
    ``ui_dir`` 是卡片页面所在的绝对路径。

    卡片页面缺失时只记告警，服务照常启动，这时对应的卡片无法显示。
    """

    missing = missing_card_pages(ui_dir)
    if missing:
        _logger.warning(
            "MCP 卡片页面缺失，对应卡片无法显示，需先构建卡片页面",
            missing=missing,
            ui_dir=str(ui_dir),
        )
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
        profiles=profiles,
        uploads=uploads,
        ui_dir=ui_dir,
        media_origins=media_origins,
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
    "AUTHORIZATION_PATH",
    "CONSENT_REQUESTS_PREFIX",
    "ENDPOINT_PATHS",
    "METADATA_PREFIXES",
    "OAUTH_PATHS",
    "UI_DIR",
    "McpEndpointModule",
    "build_mcp_endpoint_module",
]
