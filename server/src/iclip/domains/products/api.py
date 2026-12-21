from __future__ import annotations

from collections.abc import Generator
from contextlib import contextmanager
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query

from iclip.domains.identity.public import Principal, require_permission
from iclip.domains.products.catalog_images import CatalogImagesUnavailable
from iclip.domains.products.catalog_style import CatalogStyleUnavailable
from iclip.domains.products.schemas import (
    CatalogImageImportIn,
    CatalogImageImportOut,
    CatalogImagesOut,
    CatalogStyleOut,
    StyleNo,
    catalog_images_out,
    catalog_style_out,
)
from iclip.domains.products.service import (
    CatalogImageService,
    CatalogImagesUnconfigured,
    CatalogStyleService,
    CatalogStyleUnconfigured,
)


@contextmanager
def _unavailable_as_502() -> Generator[None]:
    try:
        yield
    except CatalogImagesUnavailable as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


def create_catalog_images_router(service: CatalogImageService | None) -> APIRouter:
    router = APIRouter(prefix="/catalog-images", tags=["catalog-images"])

    def configured() -> CatalogImageService:
        if service is None:
            raise CatalogImagesUnconfigured("未配置商品图查询")
        return service

    @router.get("", response_model=CatalogImagesOut)
    async def find_catalog_images(
        style_no: Annotated[StyleNo, Query(alias="styleNo")],
        _principal: Annotated[Principal, require_permission("uploads:write")],
    ) -> CatalogImagesOut:
        """按款号查商品图，顺序与商品图接口一致，``url`` 是 640px 缩略图；查不到 ``images`` 为空。

        款号去首尾空格后原样查（区分大小写），去空后为空 422。未配置商品图查询 409，商品图接口读不到 502。
        """

        with _unavailable_as_502():
            return catalog_images_out(await configured().find(style_no))

    @router.post(":import", response_model=CatalogImageImportOut)
    async def import_catalog_image(
        body: CatalogImageImportIn,
        principal: Annotated[Principal, require_permission("uploads:write")],
    ) -> CatalogImageImportOut:
        """把该款号下 ``path`` 对应的那张商品图取原图转存进本系统，答本系统地址。同一张图不论谁转存几次，
        都是同一条上传记录、同一个地址。

        该款号下没有这张图 404，下载的文件不是受支持的图片 422，未配置商品图查询 409，商品图接口读不到 502。
        """

        with _unavailable_as_502():
            url = await configured().import_image(principal, body.style_no, body.path)
        return CatalogImageImportOut(url=url)

    return router


def create_catalog_style_router(service: CatalogStyleService | None) -> APIRouter:
    router = APIRouter(prefix="/catalog-styles", tags=["catalog-styles"])

    def configured() -> CatalogStyleService:
        if service is None:
            raise CatalogStyleUnconfigured("未配置品牌与 CT 查询")
        return service

    @router.get("", response_model=CatalogStyleOut)
    async def find_catalog_style(
        style_no: Annotated[StyleNo, Query(alias="styleNo")],
        _principal: Annotated[Principal, require_permission("tasks:write")],
    ) -> CatalogStyleOut:
        """按款号查品牌与 CT；这款没有对应资料时 ``brand``、``ct`` 为 ``null``。

        款号去首尾空格后原样查（区分大小写），去空后为空 422。商品库里没有这个款号 404
        （``catalog_style_not_found``），未配置品牌与 CT 查询 409，款号资料接口读不到 502。
        """

        try:
            style_no_key, found = await configured().find(style_no)
        except CatalogStyleUnavailable as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return catalog_style_out(style_no_key, found)

    return router


__all__ = ["create_catalog_images_router", "create_catalog_style_router"]
