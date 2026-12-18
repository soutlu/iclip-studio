from __future__ import annotations

from iclip.domains.products.catalog_images import CatalogImagesUnavailable
from iclip.domains.products.service import CatalogImageService
from iclip.domains.tasks.public import StyleColorsUnavailable


class TaskStyleColors:
    """需求单的 ``StyleColors`` 接到商品图查询上：颜色是这款商品图上的颜色名。"""

    def __init__(self, images: CatalogImageService) -> None:
        self._images = images

    async def __call__(self, style_no: str) -> tuple[str, ...]:
        try:
            return await self._images.colors(style_no)
        except CatalogImagesUnavailable as exc:
            raise StyleColorsUnavailable(str(exc)) from exc


__all__ = ["TaskStyleColors"]
