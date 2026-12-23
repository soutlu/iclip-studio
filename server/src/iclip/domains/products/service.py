from __future__ import annotations

import asyncio
import uuid
from collections.abc import Collection, Sequence
from typing import Final, Literal, Protocol

import structlog

from iclip.common.colors import ANY_COLOR, same_color
from iclip.common.errors import Conflict, NotFound, ValidationFailed
from iclip.domains.identity.public import Principal
from iclip.domains.products.catalog_images import CatalogImage, CatalogImagesUnavailable
from iclip.domains.products.catalog_style import CatalogStyle, CatalogStyleUnavailable
from iclip.domains.products.models import StyleSnapshot

_logger = structlog.stdlib.get_logger(__name__)

# 商品图转存的上传编号按图片路径算：全局一份、不分用户，同一张图转存多少次都是同一条上传记录。
CATALOG_IMAGE_NAMESPACE: Final = uuid.UUID("5b0f6d1e-8a43-4c1f-9d2e-7f3a61c0b9d4")

# 款号快照同时在途的上游操作数（每个款号的资料查询与封面转存各算一个）与整体时间上限。
SNAPSHOT_CONCURRENCY: Final = 4
SNAPSHOT_DEADLINE_SECONDS: Final = 15.0
COVER_CONCURRENCY: Final = 4

# 不中断快照的上游故障：款号资料读不到的这款记为读不到，商品图读不到的这款没有封面；其余异常由
# ``snapshot`` 原样抛出。
_UPSTREAM_FAILURES: Final = (CatalogStyleUnavailable, CatalogImagesUnavailable)

SnapshotGap = Literal["unreadable", "missing"]
"""一款没有快照的原因：``unreadable`` 是读不到，``missing`` 是款号资料接口答商品库里没有这个款号。"""


def _style_not_found(style_no: str) -> str:
    return f"商品库里没有款号 {style_no}，请核对款号"


class CatalogImagesUnconfigured(Conflict):
    code = "catalog_images_unconfigured"


class CatalogStyleUnconfigured(Conflict):
    code = "catalog_style_unconfigured"


class CatalogStyleNotFound(NotFound):
    code = "catalog_style_not_found"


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
        return await self._import(principal, image)

    async def import_covers(
        self, principal: Principal, style_no: str, colors: Collection[str]
    ) -> dict[str, str]:
        """按款号原样查一次原图，为每个颜色把它的第一张图转存进本系统，返回颜色到本系统地址。

        「不限颜色」用这款的第一张；没有这个颜色的图时这个颜色不在返回里，不拿别的颜色代替。下载的文件不是
        受支持的图片时同样不在返回里，并记 warning。商品图接口读不到抛 ``CatalogImagesUnavailable``，其他故障
        原样抛出。
        """

        found = await self._source.images(style_no, original=True)
        chosen = {
            color: image for color in colors if (image := _image_of(found, color)) is not None
        }
        gate = asyncio.Semaphore(COVER_CONCURRENCY)

        async def stored(image: CatalogImage) -> str | None:
            async with gate:
                try:
                    return await self._import(principal, image)
                except ValidationFailed:
                    # 下载到的不是可用的图片：不属于商品图接口的故障，重试也不会好，只让封面为空
                    _logger.warning("封面转存失败，快照不含封面", style_no=style_no)
                    return None

        images = {image.path: image for image in chosen.values()}
        settled = await asyncio.gather(
            *(stored(image) for image in images.values()), return_exceptions=True
        )
        urls: dict[str, str | None] = {}
        for path, result in zip(images, settled, strict=True):
            if isinstance(result, BaseException):
                raise result
            urls[path] = result
        return {color: url for color, image in chosen.items() if (url := urls[image.path])}

    async def _import(self, principal: Principal, image: CatalogImage) -> str:
        return await self._store(
            principal, image.url, upload_id=uuid.uuid5(CATALOG_IMAGE_NAMESPACE, image.path)
        )


class CatalogStyleSource(Protocol):
    async def style(self, style_no: str) -> CatalogStyle | None: ...


class CatalogStyleService:
    def __init__(self, source: CatalogStyleSource) -> None:
        self._source = source

    async def find(self, style_no: str) -> tuple[str, CatalogStyle]:
        """按款号查品牌与 CT，返回实际查询的款号与查询结果。

        款号只去首尾空格、区分大小写，去空后为空 ``ValidationFailed``；商品库里没有这个款号
        ``CatalogStyleNotFound``。
        """

        key = _style_no(style_no)
        found = await self._source.style(key)
        if found is None:
            raise CatalogStyleNotFound(_style_not_found(key))
        return key, found


_SnapshotTask = asyncio.Task[CatalogStyle | None] | asyncio.Task[dict[str, str]]


class CoverSource(Protocol):
    async def import_covers(
        self, principal: Principal, style_no: str, colors: Collection[str]
    ) -> dict[str, str]: ...


class StyleSnapshotService:
    """为需求单提交批量留下款号资料：品牌、CT 与转存后的封面。"""

    def __init__(
        self,
        styles: CatalogStyleSource | None,
        covers: CoverSource | None,
        *,
        deadline_seconds: float = SNAPSHOT_DEADLINE_SECONDS,
    ) -> None:
        """``styles`` / ``covers`` 为 ``None`` 表示未配置款号资料 / 商品图查询，对应字段一律为空。"""

        self._styles = styles
        self._covers = covers
        self._deadline_seconds = deadline_seconds

    async def snapshot(
        self,
        principal: Principal,
        style_nos: Sequence[str],
        *,
        cover_for: Collection[tuple[str, str]],
    ) -> dict[str, StyleSnapshot | SnapshotGap]:
        """按款号原样查品牌与 CT，重复的款号只查一次，返回的键是传入的款号；没有快照的款号给出原因。

        ``cover_for`` 是要封面的 ``(款号, 颜色)``：只为其中的款号查商品图（同一款号只查一次），按颜色取图并以
        ``principal`` 的名义转存（见 ``CatalogImageService.import_covers``）；其余款号 ``covers`` 为空且不查
        商品图。

        款号资料接口答商品库里没有这个款号时为 ``"missing"``；读不到，或到整体时限还没答复，为
        ``"unreadable"``。商品图接口读不到或到时限没完成时只是这款的 ``covers`` 为空。以上读不到都记 warning，
        不影响其余款号。款号资料查询未配置时不会是 ``"missing"``，品牌与 CT 为空；商品库里这款没有某项资料、
        没有这个颜色的图时对应字段为空；封面下载失败或不是受支持的图片时 ``covers`` 里没有这个颜色并记
        warning。写入本系统对象存储失败等其他故障原样抛出。
        """

        unique = tuple(dict.fromkeys(style_nos))
        if not unique:
            return {}
        wanted: dict[str, list[str]] = {}
        for style_no, color in cover_for:
            wanted.setdefault(style_no, []).append(color)
        gate = asyncio.Semaphore(SNAPSHOT_CONCURRENCY)
        styles: dict[str, asyncio.Task[CatalogStyle | None]] = {}
        covers: dict[str, asyncio.Task[dict[str, str]]] = {}
        if self._styles is None:
            _logger.warning("未配置款号资料查询，快照不含品牌与 CT")
        else:
            styles = {
                style_no: asyncio.create_task(_style_of(self._styles, gate, style_no))
                for style_no in unique
            }
        if wanted and self._covers is None:
            _logger.warning("未配置商品图查询，快照不含封面")
        elif self._covers is not None:
            covers = {
                style_no: asyncio.create_task(
                    _covers_of(self._covers, gate, principal, style_no, colors)
                )
                for style_no, colors in wanted.items()
            }
        tasks: list[_SnapshotTask] = [
            *styles.values(),
            *covers.values(),
        ]
        if tasks:
            await self._settle(tasks)
        for task in tasks:
            failure = None if task.cancelled() else task.exception()
            if failure is not None and not isinstance(failure, _UPSTREAM_FAILURES):
                raise failure
        return {
            style_no: _snapshot(styles.get(style_no), covers.get(style_no)) for style_no in unique
        }

    async def _settle(self, tasks: Sequence[_SnapshotTask]) -> None:
        try:
            _, pending = await asyncio.wait(tasks, timeout=self._deadline_seconds)
        finally:
            # 调用方被取消时也不留下在跑的上游请求；对已完成的任务是空操作。
            for task in tasks:
                task.cancel()
        if pending:
            _logger.warning("款号快照超时，未完成的查询记为读不到", pending=len(pending))
            await asyncio.wait(pending)


def _done(task: _SnapshotTask) -> bool:
    return not task.cancelled() and task.exception() is None


def _snapshot(
    style: asyncio.Task[CatalogStyle | None] | None,
    covers: asyncio.Task[dict[str, str]] | None,
) -> StyleSnapshot | SnapshotGap:
    """一款的快照；``None`` 的任务表示没查这一项，对应字段为空。

    款号资料查询答没有这个款号时为 ``"missing"``，超时被取消或读不到时为 ``"unreadable"``；封面查询超时或
    读不到时 ``covers`` 为空。
    """

    found = None
    if style is not None:
        if not _done(style):
            return "unreadable"
        found = style.result()
        if found is None:
            return "missing"
    return StyleSnapshot(
        brand=None if found is None else found.brand,
        ct=None if found is None else found.ct,
        covers=covers.result() if covers is not None and _done(covers) else {},
    )


async def _style_of(
    source: CatalogStyleSource, gate: asyncio.Semaphore, style_no: str
) -> CatalogStyle | None:
    async with gate:
        try:
            return await source.style(style_no)
        except CatalogStyleUnavailable:
            _logger.warning("款号资料读取失败，这款记为读不到", style_no=style_no)
            raise


async def _covers_of(
    covers: CoverSource,
    gate: asyncio.Semaphore,
    principal: Principal,
    style_no: str,
    colors: Collection[str],
) -> dict[str, str]:
    async with gate:
        try:
            return await covers.import_covers(principal, style_no, colors)
        except CatalogImagesUnavailable:
            _logger.warning("商品图读取失败，快照不含封面", style_no=style_no)
            raise


def _image_of(images: Sequence[CatalogImage], color: str) -> CatalogImage | None:
    if same_color(color, ANY_COLOR):
        return images[0] if images else None
    return next((image for image in images if same_color(image.color_name, color)), None)


def _style_no(raw: str) -> str:
    style_no = raw.strip()
    if not style_no:
        raise ValidationFailed("款号不能为空")
    return style_no


__all__ = [
    "CATALOG_IMAGE_NAMESPACE",
    "SNAPSHOT_CONCURRENCY",
    "SNAPSHOT_DEADLINE_SECONDS",
    "CatalogImageService",
    "CatalogImageSource",
    "CatalogImagesUnconfigured",
    "CatalogStyleNotFound",
    "CatalogStyleService",
    "CatalogStyleSource",
    "CatalogStyleUnconfigured",
    "CoverSource",
    "SnapshotGap",
    "StoreImage",
    "StyleSnapshotService",
]
