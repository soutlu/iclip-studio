from __future__ import annotations

from dataclasses import dataclass
from typing import Final

import httpx
import structlog
from pydantic import BaseModel, ConfigDict, Field, ValidationError

_logger = structlog.stdlib.get_logger(__name__)

REQUEST_TIMEOUT_SECONDS: Final = 10.0

READ_FAILED: Final = "品牌与 CT 读取失败"

# 商品库用这些编码表示没有 CT
_NO_CT: Final = frozenset({"", "EMPTY", "/"})

# 款号资料接口答 404 时正文里表示商品库没有这个款号的 code
_STYLE_NOT_FOUND: Final = "CATALOG_STYLE_NOT_FOUND"


class CatalogStyleUnavailable(Exception):
    """款号资料接口连不上、答复不合法，或答复既不是 2xx 也不是表示没有这个款号的 404。"""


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


class _Failure(BaseModel):
    model_config = ConfigDict(extra="ignore")

    code: str


def _says_style_not_found(content: bytes) -> bool:
    try:
        return _Failure.model_validate_json(content).code == _STYLE_NOT_FOUND
    except ValidationError:
        return False


def _style_ct(ct: _Ct | None) -> StyleCt | None:
    if ct is None:
        return None
    code = ct.code.strip()
    return None if code in _NO_CT else StyleCt(code=code, name=ct.name)


class CatalogStyleClient:
    """调款号资料接口：地址是运维配置的可信地址，可能在内网，所以不走出站防内网访问的那层。"""

    def __init__(self, url: str, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._url = url
        self._client = httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS, transport=transport)

    async def style(self, style_no: str) -> CatalogStyle | None:
        """按款号原样查品牌与 CT（精确匹配、区分大小写）；商品库里没有这个款号返回 ``None``。失败抛
        ``CatalogStyleUnavailable``。

        只有答 404 且正文 ``code`` 为 ``CATALOG_STYLE_NOT_FOUND`` 才算没有这个款号；别的 404（地址配错、网关
        路由变了）按读不到处理。CT 编码去掉首尾空白后保存；去掉后为空、``EMPTY`` 或 ``/`` 时按没有 CT 处理
        （``ct`` 为 ``None``）。
        """

        try:
            response = await self._client.get(self._url, params={"style": style_no})
        except httpx.HTTPError as exc:
            _logger.warning("款号资料接口请求失败", error=type(exc).__name__)
            raise CatalogStyleUnavailable(READ_FAILED) from exc
        if response.status_code == 404:
            if _says_style_not_found(response.content):
                return None
            _logger.warning("款号资料接口答 404，但正文不是没有这个款号")
            raise CatalogStyleUnavailable(READ_FAILED)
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
            ct=_style_ct(found.ct),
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
