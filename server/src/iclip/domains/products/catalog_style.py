from __future__ import annotations

from dataclasses import dataclass
from typing import Final

import httpx
import structlog
from pydantic import BaseModel, ConfigDict, Field, ValidationError

_logger = structlog.stdlib.get_logger(__name__)

REQUEST_TIMEOUT_SECONDS: Final = 10.0

READ_FAILED: Final = "品牌与 CT 读取失败"


class CatalogStyleUnavailable(Exception):
    """款号资料接口连不上、答复既不是 2xx 也不是 404，或答复不合法。"""


@dataclass(frozen=True, slots=True)
class StyleBrand:
    id: int
    name: str


@dataclass(frozen=True, slots=True)
class StyleCt:
    code: str
    name: str


@dataclass(frozen=True, slots=True)
class CatalogStyle:
    """一个款号的品牌与 CT，两者都可能为空。"""

    brand: StyleBrand | None
    ct: StyleCt | None


class _Brand(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: int
    brand_name: str = Field(alias="brandName")


class _Ct(BaseModel):
    model_config = ConfigDict(extra="ignore")

    code: str
    name: str


class _Style(BaseModel):
    # brand、ct 必须出现（可为 null），否则 {} 一类的错误答复会被当成「查到但都为空」。
    model_config = ConfigDict(extra="ignore")

    brand: _Brand | None
    ct: _Ct | None


class CatalogStyleClient:
    """调款号资料接口：地址是运维配置的可信地址，可能在内网，所以不走出站防内网访问的那层。"""

    def __init__(self, url: str, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._url = url
        self._client = httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS, transport=transport)

    async def style(self, style_no: str) -> CatalogStyle | None:
        """按款号原样查品牌与 CT（精确匹配、区分大小写）；查不到返回 ``None``。失败抛 ``CatalogStyleUnavailable``。"""

        try:
            response = await self._client.get(self._url, params={"style": style_no})
        except httpx.HTTPError as exc:
            _logger.warning("款号资料接口请求失败", error=type(exc).__name__)
            raise CatalogStyleUnavailable(READ_FAILED) from exc
        if response.status_code == 404:
            return None
        if not response.is_success:
            _logger.warning("款号资料接口答复异常", status=response.status_code)
            raise CatalogStyleUnavailable(READ_FAILED)
        try:
            found = _Style.model_validate_json(response.content)
        except ValidationError as exc:
            _logger.warning("款号资料接口答复不合法", errors=exc.error_count())
            raise CatalogStyleUnavailable(READ_FAILED) from exc
        return CatalogStyle(
            brand=None
            if found.brand is None
            else StyleBrand(id=found.brand.id, name=found.brand.brand_name),
            ct=None if found.ct is None else StyleCt(code=found.ct.code, name=found.ct.name),
        )

    async def aclose(self) -> None:
        await self._client.aclose()


__all__ = [
    "READ_FAILED",
    "CatalogStyle",
    "CatalogStyleClient",
    "CatalogStyleUnavailable",
    "StyleBrand",
    "StyleCt",
]
