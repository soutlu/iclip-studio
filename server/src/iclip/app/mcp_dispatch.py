from __future__ import annotations

import structlog
from starlette.types import ASGIApp, Message, Receive, Scope, Send

_logger = structlog.stdlib.get_logger(__name__)


class McpEndpointDispatch:
    def __init__(
        self,
        app: ASGIApp,
        *,
        endpoint: ASGIApp,
        paths: frozenset[str],
        prefixes: tuple[str, ...],
    ) -> None:
        self._app = app
        self._endpoint = endpoint
        self._paths = paths
        self._prefixes = prefixes

    def _owns(self, path: str) -> bool:
        return path in self._paths or any(
            path == prefix or path.startswith(f"{prefix}/") for prefix in self._prefixes
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not self._owns(str(scope["path"])):
            await self._app(scope, receive, send)
            return
        structlog.contextvars.clear_contextvars()
        status: int | None = None

        async def send_status(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self._endpoint(scope, receive, send_status)
        finally:
            _logger.info("MCP 入口请求", method=scope["method"], path=scope["path"], status=status)


__all__ = ["McpEndpointDispatch"]
