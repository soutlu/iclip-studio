from __future__ import annotations

from dataclasses import dataclass

from iclip.domains.products.catalog_style import StyleBrand, StyleCt


@dataclass(frozen=True, slots=True)
class StyleGrouping:
    category_id: int
    brand_code: str


@dataclass(frozen=True, slots=True)
class StyleSnapshot:
    """提交时为一个款号留下的资料，各字段在来源未配置或商品库里没有对应资料时为空。

    ``covers`` 是要封面的各个颜色转存进本系统后的地址；没要封面、没有这个颜色的图、商品图读不到或转存失败的
    颜色不在其中。
    """

    brand: StyleBrand | None
    ct: StyleCt | None
    covers: dict[str, str]


__all__ = ["StyleGrouping", "StyleSnapshot"]
