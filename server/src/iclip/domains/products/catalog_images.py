from __future__ import annotations

from dataclasses import dataclass
from typing import Final
from urllib.parse import urlsplit

import httpx
import structlog
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

_logger = structlog.stdlib.get_logger(__name__)

REQUEST_TIMEOUT_SECONDS: Final = 10.0

READ_FAILED: Final = "商品图读取失败"

# 签名地址不能增删参数，否则对方报 SignatureDoesNotMatch；原图靠查询时带 original=true，地址原样使用。
_FIXED_PARAMS: Final = {"type": "ERP", "original": "true"}


class CatalogImagesUnavailable(Exception):
    """商品图接口连不上、答复不是 2xx 或答复不合法。"""


@dataclass(frozen=True, slots=True)
class CatalogImage:
    """一张商品图。``path`` 是签名地址去掉查询串后的路径，同一张图永远不变；``url`` 是限时签名的原图地址。"""

    path: str
    url: str
    color_name: str


class _Item(BaseModel):
    model_config = ConfigDict(extra="ignore")

    color_name: str = Field(alias="colorName")
    image_url: str = Field(alias="imageUrl")

    @field_validator("image_url")
    @classmethod
    def _signed_http_url(cls, value: str) -> str:
        parts = urlsplit(value)
        if parts.scheme not in {"http", "https"} or not parts.netloc or parts.path in {"", "/"}:
            raise ValueError("imageUrl 不是带路径的 http(s) 地址")
        return value


class _Page(BaseModel):
    model_config = ConfigDict(extra="ignore")

    items: list[_Item]


class CatalogImageClient:
    """调商品图接口：地址是运维配置的可信地址，可能在内网，所以不走出站防内网访问的那层。"""

    def __init__(self, url: str, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._url = url
        self._client = httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS, transport=transport)

    async def images(self, style_no: str) -> tuple[CatalogImage, ...]:
        """按款号原样查商品图，顺序与接口一致；查不到返回空。失败抛 ``CatalogImagesUnavailable``。"""

        try:
            response = await self._client.get(self._url, params={**_FIXED_PARAMS, "code": style_no})
        except httpx.HTTPError as exc:
            _logger.warning("商品图接口请求失败", error=type(exc).__name__)
            raise CatalogImagesUnavailable(READ_FAILED) from exc
        if not response.is_success:
            _logger.warning("商品图接口答复异常", status=response.status_code)
            raise CatalogImagesUnavailable(READ_FAILED)
        try:
            page = _Page.model_validate_json(response.content)
        except ValidationError as exc:
            _logger.warning("商品图接口答复不合法", errors=exc.error_count())
            raise CatalogImagesUnavailable(READ_FAILED) from exc
        return tuple(
            CatalogImage(
                path=urlsplit(item.image_url).path, url=item.image_url, color_name=item.color_name
            )
            for item in page.items
        )

    async def aclose(self) -> None:
        await self._client.aclose()


__all__ = [
    "READ_FAILED",
    "CatalogImage",
    "CatalogImageClient",
    "CatalogImagesUnavailable",
]
