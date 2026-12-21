from __future__ import annotations

from dataclasses import dataclass, field
from io import BytesIO
from typing import Any

import httpx
from PIL import Image

CATALOG_IMAGES_URL = "https://catalog.example.test/images"
CATALOG_STYLE_URL = "https://catalog.example.test/catalog-style"


def preview_url(path: str, signature: int) -> str:
    return f"https://images.example.test{path}?x-oss-process=image%2Fresize%2Cw_640&Signature={signature}"


def original_url(path: str) -> str:
    return f"https://images.example.test{path}"


def picture() -> bytes:
    out = BytesIO()
    Image.new("RGB", (600, 800), "white").save(out, format="PNG")
    return out.getvalue()


def style_found(
    style: str, brand: dict[str, Any] | None, ct: dict[str, Any] | None
) -> dict[str, Any]:
    return {
        "style": style,
        "brand": brand,
        "ct": ct,
        "coverUrl": "https://images.example.test/cover.webp?Signature=1",
        "expiresAt": "2026-12-10T00:15:00Z",
    }


@dataclass
class FakeCatalog:
    """商品图接口：按款号原样查；默认答缩略图地址且每次签名不同，带 ``original=true`` 答原图地址，
    两者路径相同；``failure`` 给了就照它失败。"""

    styles: dict[str, list[tuple[str, str]]]
    failure: str | None = None
    requests: list[httpx.Request] = field(default_factory=list[httpx.Request])

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.failure == "timeout":
            raise httpx.ReadTimeout("timed out", request=request)
        if self.failure == "status":
            return httpx.Response(500, text="upstream down")
        if self.failure == "body":
            return httpx.Response(200, json={"items": [{"colorName": "BLACK"}]})
        original = request.url.params.get("original") == "true"
        items = [
            {
                "skcCode": "ignored",
                "colorCode": "01",
                "colorName": color,
                "category": {"name": "ignored"},
                "imageUrl": original_url(path)
                if original
                else preview_url(path, len(self.requests)),
                "expiresAt": "2026-12-10T00:15:00Z",
            }
            for path, color in self.styles.get(request.url.params["code"], [])
        ]
        return httpx.Response(200, json={"items": items})


@dataclass
class FakeCatalogStyle:
    """款号资料接口：按 ``style`` 原样精确匹配，查不到答 404 并带 ``CATALOG_STYLE_NOT_FOUND``；``failure``
    给了就照它失败（``route-404`` 是不带这个 code 的 404，如地址配错）。"""

    styles: dict[str, dict[str, Any]]
    failure: str | None = None
    requests: list[httpx.Request] = field(default_factory=list[httpx.Request])

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.failure == "timeout":
            raise httpx.ReadTimeout("timed out", request=request)
        if self.failure == "status":
            return httpx.Response(503, text="upstream down")
        if self.failure == "route-404":
            return httpx.Response(404, json={"message": "Not Found"})
        if self.failure == "not-json":
            return httpx.Response(200, text="<html>gateway</html>")
        if self.failure == "no-brand-name":
            return httpx.Response(200, json=style_found("A1001", {"id": 2}, None))
        if self.failure == "no-brand-key":
            return httpx.Response(200, json={"style": "A1001", "ct": None})
        body = self.styles.get(request.url.params["style"])
        if body is None:
            return httpx.Response(
                404,
                json={
                    "requestId": "req-1",
                    "code": "CATALOG_STYLE_NOT_FOUND",
                    "message": "Catalog style not found.",
                    "fieldErrors": [],
                    "retryable": False,
                },
            )
        return httpx.Response(200, json=body)


@dataclass
class RecordingFetch:
    body: bytes = field(default_factory=picture)
    calls: list[str] = field(default_factory=list[str])

    async def __call__(self, url: str, *, max_bytes: int) -> bytes:
        self.calls.append(url)
        return self.body


__all__ = [
    "CATALOG_IMAGES_URL",
    "CATALOG_STYLE_URL",
    "FakeCatalog",
    "FakeCatalogStyle",
    "RecordingFetch",
    "original_url",
    "picture",
    "preview_url",
    "style_found",
]
