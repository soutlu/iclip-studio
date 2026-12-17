from __future__ import annotations

from dataclasses import dataclass

from iclip.domains.products.catalog_style import StyleBrand, StyleCt


@dataclass(frozen=True, slots=True)
class StyleGrouping:
    category_id: int
    brand_code: str


@dataclass(frozen=True, slots=True)
class StyleSnapshot:
    """提交时为一个款号留下的资料，各字段在来源未配置、读取失败或超时时为空。

    ``cover_url`` 是该款第一张原图转存进本系统后的地址；没要封面的款号为空。
    """

    brand: StyleBrand | None
    ct: StyleCt | None
    cover_url: str | None


__all__ = ["StyleGrouping", "StyleSnapshot"]
