from __future__ import annotations

import json
import logging
import re
from typing import Final
from urllib.parse import parse_qs, urlsplit

import structlog
from starlette.datastructures import Headers
from starlette.types import ASGIApp, Message, Receive, Scope, Send

_logger = structlog.stdlib.get_logger(__name__)

_ERROR_BODY_LIMIT: Final = 4096
_OAUTH_ERROR: Final = re.compile(r"[a-z_]{1,40}")


def _is_json(content_type: str | None) -> bool:
    return (
        content_type is not None
        and content_type.partition(";")[0].strip().lower() == "application/json"
    )


def _error_code(value: object) -> str | None:
    return value if isinstance(value, str) and _OAUTH_ERROR.fullmatch(value) else None


def _body_error(body: bytearray) -> str | None:
    try:
        document = json.loads(body)
    except ValueError:
        return None
    return _error_code(document.get("error")) if isinstance(document, dict) else None


def _location_error(location: str) -> str | None:
    try:
        query = urlsplit(location).query
    except ValueError:
        return None
    errors = parse_qs(query).get("error")
    return _error_code(errors[0]) if errors else None


class McpEndpointDispatch:
    def __init__(
        self,
        app: ASGIApp,
        *,
        endpoint: ASGIApp,
        paths: frozenset[str],
        prefixes: tuple[str, ...],
        oauth_paths: frozenset[str],
        authorization_path: str,
    ) -> None:
        self._app = app
        self._endpoint = endpoint
        self._paths = paths
        self._prefixes = prefixes
        self._oauth_paths = oauth_paths
        self._authorization_path = authorization_path

    def _owns(self, path: str) -> bool:
        return path in self._paths or any(
            path == prefix or path.startswith(f"{prefix}/") for prefix in self._prefixes
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not self._owns(str(scope["path"])):
            await self._app(scope, receive, send)
            return
        path = str(scope["path"])
        structlog.contextvars.clear_contextvars()
        status: int | None = None
        location: str | None = None
        error_body: bytearray | None = None

        async def tap(message: Message) -> None:
            nonlocal status, location, error_body
            if message["type"] == "http.response.start":
                status = message["status"]
                headers = Headers(raw=message.get("headers", []))
                location = headers.get("location")
                if message["status"] >= 400 and _is_json(headers.get("content-type")):
                    error_body = bytearray()
            elif message["type"] == "http.response.body" and error_body is not None:
                chunk = message.get("body", b"")
                if len(error_body) + len(chunk) > _ERROR_BODY_LIMIT:
                    error_body = None
                else:
                    error_body += chunk
            await send(message)

        try:
            await self._endpoint(scope, receive, tap)
        finally:
            fields: dict[str, object] = {"method": scope["method"], "path": path, "status": status}
            oauth_error = self._oauth_error(path, status, location, error_body)
            if oauth_error is not None:
                fields["oauth_error"] = oauth_error
            _logger.log(self._level(path, status), "MCP 入口请求", **fields)

    def _oauth_error(
        self, path: str, status: int | None, location: str | None, error_body: bytearray | None
    ) -> str | None:
        if error_body is not None:
            return _body_error(error_body)
        if (
            path == self._authorization_path
            and status is not None
            and 300 <= status < 400
            and location is not None
        ):
            return _location_error(location)
        return None

    def _level(self, path: str, status: int | None) -> int:
        if status is None or status >= 500:
            return logging.ERROR
        if status >= 400 and path in self._oauth_paths:
            return logging.WARNING
        return logging.INFO


__all__ = ["McpEndpointDispatch"]
