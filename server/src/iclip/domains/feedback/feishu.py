from __future__ import annotations

import base64
import hashlib
import hmac
import time
from collections.abc import Mapping, Sequence
from typing import Final

import httpx

from iclip.common.time import BUSINESS_TIMEZONE
from iclip.domains.feedback.models import TAG_LABELS, Feedback

OPEN_API_URL: Final = "https://open.feishu.cn/open-apis"
REQUEST_TIMEOUT_SECONDS: Final = 5.0
UPLOAD_TIMEOUT_SECONDS: Final = 30.0
MAX_IMAGE_BYTES: Final = 10 * 1024 * 1024
"""飞书单张图片的大小上限。"""

CARD_TITLE: Final = "iClip 问题反馈"
CARD_TEMPLATE: Final = "green"
MAX_CARD_ERROR_CHARS: Final = 500
IMAGE_LAYOUTS: Final[Mapping[int, str]] = {2: "double", 3: "triple", 4: "bisect"}
"""多图混排的方式，按张数取。"""


class FeishuFailure(Exception):
    """飞书没有收下请求。消息只带失败类别、HTTP 状态码与飞书答复的 code，不带 Webhook 地址、密钥与请求内容；
    ``error`` 是失败类别或异常类型名，``status`` 与 ``code`` 没有时为 None。"""

    def __init__(self, *, error: str, status: int | None = None, code: int | None = None) -> None:
        super().__init__(f"飞书请求失败：{error}，HTTP 状态码 {status}，飞书 code {code}")
        self.error = error
        self.status = status
        self.code = code


def sign(timestamp: str, secret: str) -> str:
    """自定义机器人的签名：以 ``timestamp + "\\n" + secret`` 为密钥对空串做 HMAC-SHA256，再 Base64。"""

    key = f"{timestamp}\n{secret}".encode()
    return base64.b64encode(hmac.new(key, b"", hashlib.sha256).digest()).decode("ascii")


def _text(content: str) -> dict[str, str]:
    return {"tag": "plain_text", "content": content}


def _images(keys: Sequence[str]) -> list[dict[str, object]]:
    if not keys:
        return []
    if len(keys) == 1:
        return [
            {
                "tag": "img",
                "img_key": keys[0],
                "alt": _text(""),
                "scale_type": "crop_top",
                "size": "stretch",
                "preview": True,
            }
        ]
    return [
        {
            "tag": "img_combination",
            "combination_mode": IMAGE_LAYOUTS[len(keys)],
            "img_list": [{"img_key": key} for key in keys],
        }
    ]


def feedback_card(
    feedback: Feedback, *, reporter: str, title: str, image_keys: Sequence[str | None] = ()
) -> dict[str, object]:
    """一条反馈的消息卡片（卡片 JSON 1.0 结构）。用户写的内容一律用纯文本，不会被解析成 @ 或链接。

    ``image_keys`` 与反馈的图片一一对应：单图直接展开，多图排成缩略图；为 None 的那张没能传到飞书，写明是第几张
    并附链接。
    """

    content = feedback.content
    lines = [f"反馈人：{reporter}", f"任务：{title}（第 {feedback.turn} 轮）"]
    if content.tags:
        lines.append(f"标签：{'、'.join(TAG_LABELS[tag] for tag in content.tags)}")
    if content.comment:
        lines.append(f"说明：{content.comment}")
    if feedback.error:
        lines.append(f"报错：{feedback.error[:MAX_CARD_ERROR_CHARS]}")
    texts = [_text(line) for line in lines]
    for at, (url, key) in enumerate(zip(content.images, image_keys, strict=True), start=1):
        if key is None:
            texts.append(
                {"tag": "lark_md", "content": f"第 {at} 张图片未能显示，[打开图片]({url})"}
            )
    shown_at = feedback.updated_at.astimezone(BUSINESS_TIMEZONE).strftime("%Y-%m-%d %H:%M")
    return {
        "header": {"template": CARD_TEMPLATE, "title": _text(CARD_TITLE)},
        "elements": [
            *({"tag": "div", "text": text} for text in texts),
            *_images([key for key in image_keys if key is not None]),
            {"tag": "note", "elements": [_text(f"{shown_at} · 对话 {feedback.conversation_id}")]},
        ],
    }


async def _call(client: httpx.AsyncClient, request: httpx.Request) -> dict[str, object]:
    """发一次请求并交回答复。HTTP 2xx 且答复的 ``code`` 为 0 才算收下，否则抛 ``FeishuFailure``；不重试。"""

    try:
        response = await client.send(request)
    except httpx.HTTPError as exc:
        # httpx 的异常文本带请求地址，地址里可能有 Webhook 令牌，不能串上原异常。
        raise FeishuFailure(error=type(exc).__name__) from None
    try:
        answer = response.json()
    except ValueError:
        answer = None
    code = answer.get("code") if isinstance(answer, dict) else None
    if not isinstance(code, int):
        code = None
    if not response.is_success:
        raise FeishuFailure(error="HTTPStatus", status=response.status_code, code=code)
    if not isinstance(answer, dict):
        raise FeishuFailure(error="InvalidBody", status=response.status_code)
    if code != 0:
        raise FeishuFailure(error="Rejected", status=response.status_code, code=code)
    return answer


class FeishuWebhook:
    """飞书群自定义机器人：带签名发消息卡片，没被收下时抛 ``FeishuFailure``。"""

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
        await _call(self._client, self._client.build_request("POST", self._url, json=payload))

    async def aclose(self) -> None:
        await self._client.aclose()


class FeishuApp:
    """飞书企业自建应用，用来上传卡片里的图片；应用须开启机器人能力，并有上传图片的权限。"""

    def __init__(
        self, app_id: str, app_secret: str, *, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self._app_id = app_id
        self._app_secret = app_secret
        self._client = httpx.AsyncClient(timeout=UPLOAD_TIMEOUT_SECONDS, transport=transport)

    async def upload_image(self, content: bytes) -> str:
        """上传一张不超过 ``MAX_IMAGE_BYTES`` 的图片，交回卡片用的 image_key；失败抛 ``FeishuFailure``。"""

        request = self._client.build_request(
            "POST",
            f"{OPEN_API_URL}/im/v1/images",
            headers={"Authorization": f"Bearer {await self._token()}"},
            data={"image_type": "message"},
            files={"image": ("image", content)},
        )
        data = (await _call(self._client, request)).get("data")
        key = data.get("image_key") if isinstance(data, dict) else None
        if not isinstance(key, str):
            raise FeishuFailure(error="InvalidBody")
        return key

    async def _token(self) -> str:
        # 有效期内飞书交回的是同一个 token，用时现取，不另外缓存。
        request = self._client.build_request(
            "POST",
            f"{OPEN_API_URL}/auth/v3/tenant_access_token/internal",
            json={"app_id": self._app_id, "app_secret": self._app_secret},
        )
        token = (await _call(self._client, request)).get("tenant_access_token")
        if not isinstance(token, str):
            raise FeishuFailure(error="InvalidBody")
        return token

    async def aclose(self) -> None:
        await self._client.aclose()


__all__ = [
    "CARD_TEMPLATE",
    "CARD_TITLE",
    "IMAGE_LAYOUTS",
    "MAX_CARD_ERROR_CHARS",
    "MAX_IMAGE_BYTES",
    "OPEN_API_URL",
    "FeishuApp",
    "FeishuFailure",
    "FeishuWebhook",
    "feedback_card",
    "sign",
]
