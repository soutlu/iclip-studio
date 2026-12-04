from __future__ import annotations

import json
from typing import Any, Final

from iclip.platform.runtime_api.client import RuntimeClient
from iclip.platform.video_breakdown.model_call import TIMEOUT_SECONDS, call_model
from iclip.platform.video_breakdown.ports import BreakdownError

DECLARATION: Final = "volcengine"


class ArkTextModel:
    """经运行时调一个写定的火山方舟模型，一问一答纯文本。"""

    def __init__(self, runtime: RuntimeClient, *, model: str) -> None:
        self._runtime = runtime
        self._model = model

    async def ask_text(
        self,
        system: str,
        text: str,
        *,
        model_group: str | None,
        reasoning_effort: str,
        max_output_tokens: int,
        text_format: dict[str, Any] | None = None,
        timeout: float = TIMEOUT_SECONDS,
    ) -> str:
        """``model_group`` 是这次用哪个配置组的密钥，``None`` 即默认组；失败抛 ``BreakdownError``。"""

        payload: dict[str, Any] = {
            "model": self._model,
            "reasoning": {"effort": reasoning_effort},
            "max_output_tokens": max_output_tokens,
            "input": [
                {"role": "system", "content": [{"type": "input_text", "text": system}]},
                {"role": "user", "content": [{"type": "input_text", "text": text}]},
            ],
        }
        if text_format is not None:
            payload["text"] = {"format": text_format}
        content = await call_model(
            self._runtime,
            declaration=DECLARATION,
            model=self._model,
            payload=payload,
            model_group=model_group,
            timeout=timeout,
        )
        try:
            body = json.loads(content)
        except ValueError as exc:
            raise BreakdownError("模型调用接口返回的不是 JSON", retryable=True) from exc
        return _document(body)


def _document(body: object) -> str:
    if not isinstance(body, dict):
        raise BreakdownError("模型调用接口返回的顶层数据不是 JSON 对象", retryable=True)
    status = body.get("status")
    if status != "completed":
        detail = body.get("incomplete_details") or body.get("error") or ""
        raise BreakdownError(f"模型调用未正常完成（status={status!r}）：{detail}", retryable=True)
    chunks: list[str] = []
    output = body.get("output")
    for item in output if isinstance(output, list) else []:
        if not isinstance(item, dict):
            continue
        parts = item.get("content")
        for part in parts if isinstance(parts, list) else []:
            if isinstance(part, dict) and part.get("type") == "output_text":
                text = part.get("text")
                if isinstance(text, str):
                    chunks.append(text)
    document = "".join(chunks).strip()
    if not document:
        raise BreakdownError("模型调用接口未返回正文内容", retryable=True)
    return document


__all__ = ["ArkTextModel"]
