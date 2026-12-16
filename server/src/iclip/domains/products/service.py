from __future__ import annotations

import uuid
from typing import Final, Protocol

from iclip.common.errors import Conflict, NotFound, ValidationFailed
from iclip.domains.identity.public import Principal
from iclip.domains.products.catalog_images import CatalogImage
from iclip.domains.products.catalog_style import CatalogStyle

# 商品图转存的上传编号按图片路径算：全局一份、不分用户，同一张图转存多少次都是同一条上传记录。
CATALOG_IMAGE_NAMESPACE: Final = uuid.UUID("5b0f6d1e-8a43-4c1f-9d2e-7f3a61c0b9d4")


class CatalogImagesUnconfigured(Conflict):
    code = "catalog_images_unconfigured"


class CatalogStyleUnconfigured(Conflict):
    code = "catalog_style_unconfigured"


class CatalogImageSource(Protocol):
    async def images(
        self, style_no: str, *, original: bool = False
    ) -> tuple[CatalogImage, ...]: ...


class StoreImage(Protocol):
    """把一张外部图片下载、校验后存进本系统，返回本系统地址；同一 ``upload_id`` 已存过直接返回那条。"""

    async def __call__(self, principal: Principal, url: str, *, upload_id: uuid.UUID) -> str: ...


class CatalogImageService:
    def __init__(self, source: CatalogImageSource, store: StoreImage) -> None:
        self._source = source
        self._store = store

    async def find(self, style_no: str) -> tuple[CatalogImage, ...]:
        """按款号查商品图，``url`` 是 640px 缩略图；款号只去首尾空格、区分大小写，去空后为空 ``ValidationFailed``。"""

        return await self._source.images(_style_no(style_no))

    async def import_image(self, principal: Principal, style_no: str, path: str) -> str:
        """按款号重新查一次原图，取 ``path`` 相同的那张转存，返回本系统地址；该款号下没有这张 ``NotFound``。"""

        found = await self._source.images(_style_no(style_no), original=True)
        image = next((candidate for candidate in found if candidate.path == path), None)
        if image is None:
            raise NotFound("该款号下没有这张商品图")
        return await self._store(
            principal, image.url, upload_id=uuid.uuid5(CATALOG_IMAGE_NAMESPACE, path)
        )


class CatalogStyleSource(Protocol):
    async def style(self, style_no: str) -> CatalogStyle | None: ...


class CatalogStyleService:
    def __init__(self, source: CatalogStyleSource) -> None:
        self._source = source

    async def find(self, style_no: str) -> tuple[str, CatalogStyle | None]:
        """按款号查品牌与 CT，返回实际查询的款号与查询结果，查不到时结果为 ``None``。

        款号只去首尾空格、区分大小写，去空后为空 ``ValidationFailed``。
        """

        key = _style_no(style_no)
        return key, await self._source.style(key)


def _style_no(raw: str) -> str:
    style_no = raw.strip()
    if not style_no:
        raise ValidationFailed("款号不能为空")
    return style_no


__all__ = [
    "CATALOG_IMAGE_NAMESPACE",
    "CatalogImageService",
    "CatalogImageSource",
    "CatalogImagesUnconfigured",
    "CatalogStyleService",
    "CatalogStyleSource",
    "CatalogStyleUnconfigured",
    "StoreImage",
]
