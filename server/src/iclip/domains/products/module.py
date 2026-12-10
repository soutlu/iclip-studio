from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from iclip.domains.products.api import create_catalog_images_router
from iclip.domains.products.service import CatalogImageService


@dataclass(frozen=True, slots=True)
class ProductsModule:
    routers: tuple[Any, ...]


def build_products_module(catalog_images: CatalogImageService | None) -> ProductsModule:
    """``catalog_images`` 为 ``None`` 表示未配置商品图查询：路由照挂，调用时明确报错。"""

    return ProductsModule(routers=(create_catalog_images_router(catalog_images),))


__all__ = ["ProductsModule", "build_products_module"]
