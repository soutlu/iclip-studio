from __future__ import annotations

from iclip.domains.products.catalog_images import CatalogImagesUnavailable
from iclip.domains.products.service import CatalogImageService
from iclip.domains.tasks.public import StyleColor, StyleColorsUnavailable


class TaskStyleColors:
    """需求单的 ``StyleColors`` 接到商品图查询上：颜色是这款商品图上的颜色名，图是这个颜色的第一张缩略图。"""

    def __init__(self, images: CatalogImageService) -> None:
        self._images = images

    async def __call__(self, style_no: str) -> tuple[StyleColor, ...]:
        try:
            images = await self._images.find(style_no)
        except CatalogImagesUnavailable as exc:
            raise StyleColorsUnavailable(str(exc)) from exc
        first: dict[str, str] = {}
        for image in images:
            first.setdefault(image.color_name, image.url)
        return tuple(StyleColor(name=name, image_url=url) for name, url in first.items())


__all__ = ["TaskStyleColors"]
