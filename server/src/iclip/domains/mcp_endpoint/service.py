from __future__ import annotations

import secrets
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Final

import structlog
from mcp.server.auth.provider import (
    AccessToken,
    AuthorizationCode,
    AuthorizationParams,
    AuthorizeError,
    OAuthAuthorizationServerProvider,
    RefreshToken,
    RegistrationError,
    TokenError,
    construct_redirect_uri,
)
from mcp.shared.auth import OAuthClientInformationFull, OAuthToken
from pydantic import AnyHttpUrl, ValidationError

from iclip.common.errors import AuthenticationFailed, NotFound, PermissionDenied
from iclip.domains.identity.public import Principal, hash_api_key_token
from iclip.domains.mcp_endpoint.models import (
    ApprovedCode,
    ConsentView,
    GrantToken,
    PendingRequest,
    TokenKind,
)
from iclip.domains.mcp_endpoint.repository import McpOAuthStore

SCOPE: Final = "tasks"
CONSENT_PATH: Final = "/oauth/consent"

_PENDING_TTL: Final = timedelta(minutes=10)
_ACCESS_TTL: Final = timedelta(hours=1)
_REFRESH_TTL: Final = timedelta(days=30)

_REQUEST_GONE: Final = "授权请求已失效"
# 库对回调地址只校验是 URL，不限协议；授权页会在本站跳转到回调地址，能执行脚本的协议必须挡在注册时。
_SCRIPT_SCHEMES: Final = frozenset({"javascript", "data", "vbscript"})
_LOOPBACK_HOSTS: Final = frozenset({"127.0.0.1", "localhost", "[::1]"})

PrincipalOf = Callable[[uuid.UUID], Awaitable[Principal]]


class UserCode(AuthorizationCode):
    user_id: uuid.UUID


class UserRefreshToken(RefreshToken):
    user_id: uuid.UUID
    grant_id: uuid.UUID


def _now() -> datetime:
    return datetime.now(UTC)


def _canonical(url: str) -> str | None:
    try:
        return str(AnyHttpUrl(url)).removesuffix("/")
    except ValidationError:
        return None


def _params_of(stored: PendingRequest | ApprovedCode) -> AuthorizationParams:
    return AuthorizationParams.model_validate(stored.params)


def _scopes_of(params: AuthorizationParams) -> list[str]:
    return params.scopes or [SCOPE]


def _require_signed_in_user(principal: Principal) -> None:
    if principal.kind != "user":
        raise PermissionDenied("API key 无法授权客户端访问账号")


class AuthorizationServer(
    OAuthAuthorizationServerProvider[UserCode, UserRefreshToken, AccessToken]
):
    def __init__(
        self,
        store: McpOAuthStore,
        *,
        site_origin: str,
        resource: str,
        principal_of: PrincipalOf,
    ) -> None:
        self._store = store
        self._site_origin = site_origin
        self._resource = resource
        self._principal_of = principal_of

    async def get_client(self, client_id: str) -> OAuthClientInformationFull | None:
        structlog.contextvars.bind_contextvars(client_id=client_id)
        info = await self._store.get_client(client_id)
        return None if info is None else OAuthClientInformationFull.model_validate(info)

    async def register_client(self, client_info: OAuthClientInformationFull) -> None:
        structlog.contextvars.bind_contextvars(client_id=client_info.client_id)
        if any(uri.scheme in _SCRIPT_SCHEMES for uri in client_info.redirect_uris or ()):
            raise RegistrationError("invalid_redirect_uri", "回调地址不能使用脚本协议")
        await self._store.purge_expired(_now())
        await self._store.add_client(
            client_info.client_id, client_info.model_dump(mode="json", exclude_none=True)
        )

    async def authorize(
        self, client: OAuthClientInformationFull, params: AuthorizationParams
    ) -> str:
        if params.resource is not None and _canonical(params.resource) != _canonical(
            self._resource
        ):
            raise AuthorizeError("invalid_target", "只能为本服务申请授权")
        now = _now()
        await self._store.purge_expired(now)
        request_id = secrets.token_urlsafe(32)
        await self._store.add_request(
            request_id,
            client.client_id,
            params.model_dump(mode="json"),
            expires_at=now + _PENDING_TTL,
        )
        return f"{self._site_origin}{CONSENT_PATH}/{request_id}"

    async def load_authorization_code(
        self, client: OAuthClientInformationFull, authorization_code: str
    ) -> UserCode | None:
        approved = await self._store.approved_code(hash_api_key_token(authorization_code), _now())
        if approved is None:
            return None
        structlog.contextvars.bind_contextvars(user_id=str(approved.user_id))
        params = _params_of(approved)
        return UserCode(
            code=authorization_code,
            scopes=_scopes_of(params),
            expires_at=approved.expires_at.timestamp(),
            client_id=approved.client_id,
            code_challenge=params.code_challenge,
            redirect_uri=params.redirect_uri,
            redirect_uri_provided_explicitly=params.redirect_uri_provided_explicitly,
            resource=self._resource,
            user_id=approved.user_id,
        )

    async def exchange_authorization_code(
        self, client: OAuthClientInformationFull, authorization_code: UserCode
    ) -> OAuthToken:
        now = _now()
        issued, tokens = self._issue(
            client_id=client.client_id,
            user_id=authorization_code.user_id,
            scopes=tuple(authorization_code.scopes),
            grant_id=uuid.uuid4(),
            now=now,
        )
        if not await self._store.redeem_code(
            hash_api_key_token(authorization_code.code), now, tokens
        ):
            raise TokenError("invalid_grant", "授权码已使用或已过期")
        return issued

    async def load_refresh_token(
        self, client: OAuthClientInformationFull, refresh_token: str
    ) -> UserRefreshToken | None:
        found = await self._store.token(hash_api_key_token(refresh_token), "refresh", _now())
        if found is None or not await self._usable(found.user_id):
            return None
        structlog.contextvars.bind_contextvars(user_id=str(found.user_id))
        return UserRefreshToken(
            token=refresh_token,
            client_id=found.client_id,
            scopes=list(found.scopes),
            expires_at=int(found.expires_at.timestamp()),
            resource=found.resource,
            user_id=found.user_id,
            grant_id=found.grant_id,
        )

    async def exchange_refresh_token(
        self,
        client: OAuthClientInformationFull,
        refresh_token: UserRefreshToken,
        scopes: list[str],
    ) -> OAuthToken:
        now = _now()
        issued, tokens = self._issue(
            client_id=client.client_id,
            user_id=refresh_token.user_id,
            scopes=tuple(scopes),
            grant_id=refresh_token.grant_id,
            now=now,
        )
        if not await self._store.rotate(hash_api_key_token(refresh_token.token), now, tokens):
            raise TokenError("invalid_grant", "刷新令牌已失效")
        return issued

    async def load_access_token(self, token: str) -> AccessToken | None:
        found = await self._store.token(hash_api_key_token(token), "access", _now())
        if found is None or not await self._usable(found.user_id):
            return None
        structlog.contextvars.bind_contextvars(
            client_id=found.client_id, user_id=str(found.user_id)
        )
        return AccessToken(
            token=token,
            client_id=found.client_id,
            scopes=list(found.scopes),
            expires_at=int(found.expires_at.timestamp()),
            resource=found.resource,
            subject=str(found.user_id),
        )

    async def consent(self, request_id: str) -> ConsentView:
        pending = await self._store.pending(request_id, _now())
        info = None if pending is None else await self._store.get_client(pending.client_id)
        if pending is None or info is None:
            raise NotFound(_REQUEST_GONE)
        redirect_uri = _params_of(pending).redirect_uri
        return ConsentView(
            client_name=OAuthClientInformationFull.model_validate(info).client_name,
            redirect_host=redirect_uri.host or redirect_uri.scheme,
            returns_to_this_device=redirect_uri.scheme == "http"
            and redirect_uri.host in _LOOPBACK_HOSTS,
        )

    async def approve(self, principal: Principal, request_id: str) -> str:
        _require_signed_in_user(principal)
        code = secrets.token_urlsafe(32)
        now = _now()
        approved = await self._store.approve(
            request_id,
            user_id=principal.user_id,
            code_hash=hash_api_key_token(code),
            expires_at=now + _PENDING_TTL,
            now=now,
        )
        if approved is None:
            raise NotFound(_REQUEST_GONE)
        params = _params_of(approved)
        return construct_redirect_uri(str(params.redirect_uri), code=code, state=params.state)

    async def deny(self, principal: Principal, request_id: str) -> str:
        _require_signed_in_user(principal)
        denied = await self._store.deny(request_id, _now())
        if denied is None:
            raise NotFound(_REQUEST_GONE)
        params = _params_of(denied)
        return construct_redirect_uri(
            str(params.redirect_uri), error="access_denied", state=params.state
        )

    async def _usable(self, user_id: uuid.UUID) -> bool:
        try:
            await self._principal_of(user_id)
        except (NotFound, AuthenticationFailed):
            return False
        return True

    def _issue(
        self,
        *,
        client_id: str,
        user_id: uuid.UUID,
        scopes: tuple[str, ...],
        grant_id: uuid.UUID,
        now: datetime,
    ) -> tuple[OAuthToken, tuple[GrantToken, ...]]:
        def stored(token: str, kind: TokenKind, lifetime: timedelta) -> GrantToken:
            return GrantToken(
                token_hash=hash_api_key_token(token),
                kind=kind,
                client_id=client_id,
                user_id=user_id,
                scopes=scopes,
                resource=self._resource,
                expires_at=now + lifetime,
                grant_id=grant_id,
            )

        access = secrets.token_urlsafe(32)
        refresh = secrets.token_urlsafe(32)
        tokens = (stored(access, "access", _ACCESS_TTL), stored(refresh, "refresh", _REFRESH_TTL))
        issued = OAuthToken(
            access_token=access,
            expires_in=int(_ACCESS_TTL.total_seconds()),
            scope=" ".join(scopes),
            refresh_token=refresh,
        )
        return issued, tokens


__all__ = ["CONSENT_PATH", "SCOPE", "AuthorizationServer", "PrincipalOf"]
