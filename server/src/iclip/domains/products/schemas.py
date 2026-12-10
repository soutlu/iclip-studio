from __future__ import annotations

from typing import Annotated, Final

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from iclip.domains.products.catalog_images import CatalogImage

MAX_STYLE_NO_CHARS: Final = 64

MAX_PATH_CHARS: Final = 1024

StyleNo = Annotated[str, Field(min_length=1, max_length=MAX_STYLE_NO_CHARS)]


class CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel, populate_by_name=True, extra="forbid", frozen=True
    )


class CatalogImageOut(CamelModel):
    """一张商品图。``path`` 是这张图的固定标识；``url`` 是限时签名的预览图地址（640px 缩略图），约 15 分钟后失效。"""

    path: str
    url: str
    color_name: str


class CatalogImagesOut(CamelModel):
    images: list[CatalogImageOut]


class CatalogImageImportIn(CamelModel):
    style_no: StyleNo
    path: Annotated[str, Field(min_length=1, max_length=MAX_PATH_CHARS)]


class CatalogImageImportOut(CamelModel):
    url: str


def catalog_images_out(images: tuple[CatalogImage, ...]) -> CatalogImagesOut:
    return CatalogImagesOut(
        images=[
            CatalogImageOut(path=image.path, url=image.url, color_name=image.color_name)
            for image in images
        ]
    )


__all__ = [
    "CatalogImageImportIn",
    "CatalogImageImportOut",
    "CatalogImageOut",
    "CatalogImagesOut",
    "StyleNo",
    "catalog_images_out",
]
