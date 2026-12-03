from __future__ import annotations

import json
from typing import Any, Final

from iclip.platform.runtime_api.client import RuntimeClient
from iclip.platform.video_breakdown.media import VIDEO_FPS, VIDEO_MAX_PIXELS
from iclip.platform.video_breakdown.model_call import TIMEOUT_SECONDS, call_model
from iclip.platform.video_breakdown.ports import BreakdownError
from iclip.platform.video_breakdown.prompt import SYSTEM_PROMPT, USER_MESSAGE

DECLARATION: Final = "bailian"

MODEL: Final = "qwen3.8-omni-flash"

_DELTA: Final = "response.output_text.delta"
_COMPLETED: Final = "response.completed"
_FAILED: Final = frozenset({"response.incomplete", "response.failed", "error"})


class QwenBreakdownModel:
    """经运行时调百炼的千问全模态模型，看静音视频、听音轨，写出拆解文档。"""

    def __init__(self, runtime: RuntimeClient) -> None:
        self._runtime = runtime

    async def breakdown(
        self, video_url: str, audio_url: str | None, *, model_group: str | None
    ) -> str:
        """``video_url`` / ``audio_url`` 须是模型读得到的公开地址；``model_group`` 是这次用哪个
        配置组的密钥，``None`` 即默认组。答拆解文档的 Markdown，失败抛 ``BreakdownError``。"""

        content = await call_model(
            self._runtime,
            declaration=DECLARATION,
            model=MODEL,
            payload=_payload(video_url, audio_url),
            model_group=model_group,
            timeout=TIMEOUT_SECONDS,
        )
        return _document(content)


def _payload(video_url: str, audio_url: str | None) -> dict[str, Any]:
    content: list[dict[str, Any]] = [
        {
            "type": "input_video",
            "video_url": video_url,
            "fps": float(VIDEO_FPS),
            "max_pixels": VIDEO_MAX_PIXELS,
        }
    ]
    if audio_url is not None:
        content.append({"type": "input_audio", "audio_url": audio_url, "format": "mp3"})
    content.append({"type": "input_text", "text": USER_MESSAGE})
    return {
        "model": MODEL,
        "stream": True,
        "temperature": 0.6,
        "top_p": 0.95,
        "top_k": 20,
        "reasoning": {"effort": "xhigh"},
        "max_output_tokens": 32_768,
        "input": [
            {"role": "system", "content": [{"type": "input_text", "text": SYSTEM_PROMPT}]},
            {"role": "user", "content": content},
        ],
    }


def _document(content: bytes) -> str:
    """把整包 SSE 里的正文增量按顺序拼起来；思考过程等别的事件一律不要。"""

    # 只按 \n 切：str.splitlines 还会在 U+2028 等字符处断行，而它们可以原样出现在 JSON 字符串里。
    stream = content.decode("utf-8", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    chunks: list[str] = []
    completed = False
    for block in stream.split("\n\n"):
        parsed = _event(block)
        if parsed is None:
            continue
        kind, event = parsed
        if kind == _DELTA:
            delta = event.get("delta")
            if isinstance(delta, str):
                chunks.append(delta)
        elif kind == _COMPLETED:
            completed = True
        elif kind in _FAILED:
            raise BreakdownError(f"视频拆解未正常完成（{kind}）：{_reason(event)}", retryable=True)
    if not completed:
        raise BreakdownError(
            f"视频拆解未正常完成：响应里没有等到结束标记 {_COMPLETED}", retryable=True
        )
    document = "".join(chunks).strip()
    if not document:
        raise BreakdownError("视频拆解接口未返回正文内容", retryable=True)
    return document


def _event(block: str) -> tuple[str | None, dict[str, Any]] | None:
    name: str | None = None
    data: list[str] = []
    for line in block.split("\n"):
        if line.startswith("event:"):
            name = line.removeprefix("event:").strip()
        elif line.startswith("data:"):
            data.append(line.removeprefix("data:").removeprefix(" "))
    raw = "\n".join(data)
    # 兼容接口可能在流末尾多发一行 [DONE]，它不是事件；结束仍只认 response.completed。
    if not data or raw.strip() == "[DONE]":
        return None
    try:
        event = json.loads(raw)
    except ValueError as exc:
        raise BreakdownError("视频拆解接口返回的流里有一条数据不是 JSON", retryable=True) from exc
    if not isinstance(event, dict):
        raise BreakdownError("视频拆解接口返回的流里有一条数据不是 JSON 对象", retryable=True)
    kind = event.get("type")
    return (kind if isinstance(kind, str) else name), event


def _reason(event: dict[str, Any]) -> object:
    response = event.get("response")
    if isinstance(response, dict):
        return response.get("incomplete_details") or response.get("error") or ""
    return event.get("error") or event.get("message") or ""


__all__ = ["QwenBreakdownModel"]
