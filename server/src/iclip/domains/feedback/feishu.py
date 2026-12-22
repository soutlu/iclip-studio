from __future__ import annotations

import base64
import hashlib
import hmac
import time
from collections.abc import Mapping
from typing import Final

import httpx

from iclip.common.time import BUSINESS_TIMEZONE
from iclip.domains.feedback.models import TAG_LABELS, Feedback

REQUEST_TIMEOUT_SECONDS: Final = 5.0

CARD_TITLE: Final = "iClip 问题反馈"
CARD_TEMPLATE: Final = "green"
MAX_CARD_ERROR_CHARS: Final = 500


class FeishuFailure(Exception):
    """飞书没有收下这条消息。消息只带失败类别、HTTP 状态码与飞书答复的 code，不带 Webhook 地址、密钥与消息内容；
    ``error`` 是失败类别或异常类型名，``status`` 与 ``code`` 没有时为 None。"""

    def __init__(self, *, error: str, status: int | None = None, code: int | None = None) -> None:
        super().__init__(f"飞书推送失败：{error}，HTTP 状态码 {status}，飞书 code {code}")
        self.error = error
        self.status = status
        self.code = code


def sign(timestamp: str, secret: str) -> str:
    """自定义机器人的签名：以 ``timestamp + "\\n" + secret`` 为密钥对空串做 HMAC-SHA256，再 Base64。"""

    key = f"{timestamp}\n{secret}".encode()
    return base64.b64encode(hmac.new(key, b"", hashlib.sha256).digest()).decode("ascii")


def _text(content: str) -> dict[str, str]:
    return {"tag": "plain_text", "content": content}


def feedback_card(feedback: Feedback, *, reporter: str, title: str) -> dict[str, object]:
    """一条反馈的消息卡片（卡片 JSON 1.0 结构）。用户写的内容一律用纯文本，不会被解析成 @ 或链接；图片列成可点开的
    链接。"""

    content = feedback.content
    lines = [f"反馈人：{reporter}", f"任务：{title}（第 {feedback.turn} 轮）"]
    if content.tags:
        lines.append(f"标签：{'、'.join(TAG_LABELS[tag] for tag in content.tags)}")
    if content.comment:
        lines.append(f"说明：{content.comment}")
    if feedback.error:
        lines.append(f"报错：{feedback.error[:MAX_CARD_ERROR_CHARS]}")
    texts = [_text(line) for line in lines]
    if content.images:
        links = "　".join(f"[图 {at}]({url})" for at, url in enumerate(content.images, start=1))
        texts.append({"tag": "lark_md", "content": f"图片：{links}"})
    shown_at = feedback.updated_at.astimezone(BUSINESS_TIMEZONE).strftime("%Y-%m-%d %H:%M")
    return {
        "header": {"template": CARD_TEMPLATE, "title": _text(CARD_TITLE)},
        "elements": [
            *({"tag": "div", "text": text} for text in texts),
            {"tag": "note", "elements": [_text(f"{shown_at} · 对话 {feedback.conversation_id}")]},
        ],
    }


class FeishuWebhook:
    """飞书群自定义机器人：带签名发消息卡片。HTTP 2xx 且答复的 ``code`` 为 0 才算收下，否则抛
    ``FeishuFailure``；不重试。"""

    def __init__(
        self, url: str, secret: str, *, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self._url = url
        self._secret = secret
        self._client = httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS, transport=transport)

    async def send(self, card: Mapping[str, object]) -> None:
        timestamp = str(int(time.time()))
        payload = {
            "timestamp": timestamp,
            "sign": sign(timestamp, self._secret),
            "msg_type": "interactive",
            "card": card,
        }
        try:
            response = await self._client.post(self._url, json=payload)
        except httpx.HTTPError as exc:
            # httpx 的异常文本带请求地址，地址里有 Webhook 令牌，不能串上原异常。
            raise FeishuFailure(error=type(exc).__name__) from None
        if not response.is_success:
            raise FeishuFailure(error="HTTPStatus", status=response.status_code)
        try:
            answer = response.json()
        except ValueError:
            raise FeishuFailure(error="InvalidBody", status=response.status_code) from None
        code = answer.get("code") if isinstance(answer, dict) else None
        if code != 0:
            raise FeishuFailure(
                error="Rejected",
                status=response.status_code,
                code=code if isinstance(code, int) else None,
            )

    async def aclose(self) -> None:
        await self._client.aclose()


__all__ = [
    "CARD_TEMPLATE",
    "CARD_TITLE",
    "MAX_CARD_ERROR_CHARS",
    "FeishuFailure",
    "FeishuWebhook",
    "feedback_card",
    "sign",
]
