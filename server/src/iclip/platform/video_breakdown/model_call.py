from __future__ import annotations

from typing import Any, Final

import httpx

from iclip.common.errors import ModelUnavailable
from iclip.platform.runtime_api.app_wire import MODEL_CALL_TIMEOUT_SECONDS, ModelCallIn
from iclip.platform.runtime_api.client import (
    AppRejected,
    ModelCallTimedOut,
    RuntimeClient,
    RuntimeUnavailable,
)
from iclip.platform.video_breakdown.ports import BreakdownError, BreakdownModelUnavailable

TIMEOUT_SECONDS: Final = 900.0

_RUNTIME_MARGIN_SECONDS: Final = 60.0

_RUNTIME_CONNECT_SECONDS: Final = 5.0


async def call_model(
    runtime: RuntimeClient,
    *,
    declaration: str,
    model: str,
    payload: dict[str, Any],
    model_group: str | None,
    timeout: float,
) -> bytes:
    """经运行时的模型调用接口调一个写定的模型，答上游 2xx 的响应体。

    ``model_group`` 是这次用哪个配置组的密钥，``None`` 即默认组。运行时或上游的失败一律抛
    ``BreakdownError``（模型没启用时是 ``BreakdownModelUnavailable``），``retryable`` 说明值不值得再试。
    """

    try:
        response = await runtime.model_call(
            ModelCallIn(
                declaration=declaration, model=model, payload=payload, model_group=model_group
            ),
            timeout=_runtime_timeout(timeout),
        )
    except ModelUnavailable as exc:
        raise BreakdownModelUnavailable(str(exc)) from exc
    except ModelCallTimedOut as exc:
        raise BreakdownError(f"视频拆解接口超时（{exc}）", retryable=False) from exc
    except AppRejected as exc:
        raise BreakdownError(f"视频拆解接口被拒（{exc}）", retryable=False) from exc
    except RuntimeUnavailable as exc:
        raise BreakdownError(f"无法连接到视频拆解接口（{exc}）", retryable=True) from exc
    status = response.status_code
    if not 200 <= status < 300:
        raise BreakdownError(
            f"视频拆解接口返回 {status}: {_excerpt(response.content)}",
            retryable=status == 429 or status >= 500,
        )
    return response.content


def _runtime_timeout(seconds: float) -> httpx.Timeout:
    if seconds < MODEL_CALL_TIMEOUT_SECONDS:
        return httpx.Timeout(seconds, connect=_RUNTIME_CONNECT_SECONDS)
    return httpx.Timeout(
        MODEL_CALL_TIMEOUT_SECONDS + _RUNTIME_MARGIN_SECONDS, connect=_RUNTIME_CONNECT_SECONDS
    )


def _excerpt(content: bytes, limit: int = 300) -> str:
    return content.decode("utf-8", errors="replace")[:limit]


__all__ = ["TIMEOUT_SECONDS", "call_model"]
