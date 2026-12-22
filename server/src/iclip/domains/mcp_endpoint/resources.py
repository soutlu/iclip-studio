"""MCP 卡片页面：三个 ``ui://`` 资源，页面文件由卡片前端构建到 ``UI_DIR``，每次读取资源时现读文件。"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from mcp.server.apps import Apps, ResourceCsp, ResourcePermissions
from mcp.server.mcpserver.exceptions import ResourceError
from mcp.server.mcpserver.resources.types import FileResource

UI_DIR: Final = Path(__file__).resolve().parent / "ui"
"""卡片页面的默认目录（包内，构建产物不进仓库）。"""

DRAFTS_CARD: Final = "ui://video-tasks/drafts.html"
TASK_LIST_CARD: Final = "ui://video-tasks/task-list.html"
TASK_REVIEW_CARD: Final = "ui://video-tasks/task-review.html"


@dataclass(frozen=True, slots=True)
class _Card:
    uri: str
    file: str
    name: str
    description: str


_CARDS: Final = (
    _Card(
        DRAFTS_CARD,
        "drafts.html",
        "需求草稿卡",
        "展示需求单草稿的商品、颜色、参考视频等内容，供用户核对、修改、删除并提交草稿。",
    ),
    _Card(
        TASK_LIST_CARD,
        "task-list.html",
        "需求查询卡",
        "展示当前账号已提交的需求单列表及制作进度，可按状态筛选与翻页。",
    ),
    _Card(
        TASK_REVIEW_CARD,
        "task-review.html",
        "需求详情及验收反馈卡",
        "展示一张已提交需求单的详情与历次交付视频，供用户验收通过或提出修改意见。",
    ),
)


class _CardPage(FileResource):
    async def read(self) -> str | bytes:
        try:
            return await super().read()
        except FileNotFoundError as exc:
            raise ResourceError(f"卡片页面「{self.name}」尚未构建，暂时无法显示") from exc


def missing_card_pages(ui_dir: Path) -> list[str]:
    """``ui_dir`` 里缺少的卡片页面文件名。"""

    return [card.file for card in _CARDS if not (ui_dir / card.file).is_file()]


def add_card_pages(apps: Apps, ui_dir: Path, resource_domains: Sequence[str]) -> None:
    """登记三张卡片页面；页面只放行 ``resource_domains`` 里的源加载图片与视频，不放行任何网络请求，另向宿主
    申请写剪贴板（复制需求单名称）。

    ``ui_dir`` 须是绝对路径。卡片自己画底色与边框，所以不要宿主加边框。
    """

    ui = {
        "csp": ResourceCsp(resource_domains=list(resource_domains)).model_dump(
            by_alias=True, exclude_none=True
        ),
        "permissions": ResourcePermissions(clipboard_write={}).model_dump(
            by_alias=True, exclude_none=True
        ),
        "prefersBorder": False,
    }
    for card in _CARDS:
        apps.add_resource(
            _CardPage(
                uri=card.uri,
                name=card.name,
                description=card.description,
                meta={"ui": ui},
                path=ui_dir / card.file,
            )
        )


__all__ = [
    "DRAFTS_CARD",
    "TASK_LIST_CARD",
    "TASK_REVIEW_CARD",
    "UI_DIR",
    "add_card_pages",
    "missing_card_pages",
]
