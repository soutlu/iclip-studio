from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from iclip.domains.products.api import create_catalog_images_router, create_catalog_style_router
from iclip.domains.products.service import (
    CatalogImageService,
    CatalogStyleService,
    StyleSnapshotService,
)


@dataclass(frozen=True, slots=True)
class ProductsModule:
    routers: tuple[Any, ...]
    style_snapshots: StyleSnapshotService


def build_products_module(
    catalog_images: CatalogImageService | None,
    catalog_style: CatalogStyleService | None,
    style_snapshots: StyleSnapshotService,
) -> ProductsModule:
    """``catalog_images`` / ``catalog_style`` 为 ``None`` 表示未配置商品图 / 品牌与 CT 查询：路由照挂，调用时明确报错。"""

    return ProductsModule(
        routers=(
            create_catalog_images_router(catalog_images),
            create_catalog_style_router(catalog_style),
        ),
        style_snapshots=style_snapshots,
    )


__all__ = ["ProductsModule", "build_products_module"]
