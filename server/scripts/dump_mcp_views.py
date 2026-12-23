"""导出 MCP 卡片的契约样例到 ``contract/mcp-views/``，供卡片前端测试使用并发现两端漂移。

四份视图样例由后端真实的视图构建函数用内存里确定的需求单生成；``tools.json`` 是卡片可调用的工具及其入参与
输出 schema，取自真实构建出的 MCP 服务的工具声明。``--check`` 在文件与当前输出不一致时失败。
"""

from __future__ import annotations

import asyncio
import json
import sys
import uuid
from collections.abc import Sequence
from dataclasses import replace
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any, Final, cast

from mcp.server.auth.settings import AuthSettings
from pydantic import BaseModel

from iclip.common.colors import ANY_COLOR
from iclip.domains.identity.public import Principal, UserProfile
from iclip.domains.mcp_endpoint.resources import UI_DIR
from iclip.domains.mcp_endpoint.service import AuthorizationServer
from iclip.domains.mcp_endpoint.tools import build_mcp_server
from iclip.domains.mcp_endpoint.views import (
    drafts_view,
    style_view,
    task_detail_view,
    task_list_view,
)
from iclip.domains.tasks.public import (
    DeliveryVideo,
    ProductFacts,
    StyleColor,
    StyleLookup,
    Task,
    TaskBrand,
    TaskCt,
    TaskDelivery,
    TaskProduct,
    TaskReference,
    TaskService,
)

REPO_ROOT: Final = Path(__file__).resolve().parents[2]
OUTPUT_DIR: Final = REPO_ROOT / "contract" / "mcp-views"

CDN: Final = "https://cdn.example.test"
"""对象存储的公开地址：上传的产品图、转存的封面、参考视频与交付视频都在这里。"""
CATALOG: Final = "https://images.example.test"
"""商品库缩略图所在的源。"""

GENERATED_AT: Final = datetime(2026, 12, 18, 8, 0, tzinfo=UTC)
CREATED_AT: Final = datetime(2026, 12, 15, 2, 30, tzinfo=UTC)
SUBMITTED_AT: Final = datetime(2026, 12, 15, 3, 0, tzinfo=UTC)
CLAIMED_AT: Final = datetime(2026, 12, 15, 6, 0, tzinfo=UTC)
STARTED_AT: Final = datetime(2026, 12, 15, 7, 0, tzinfo=UTC)
DEADLINE: Final = date(2026, 12, 28)

ME: Final = uuid.UUID(int=1)
PRODUCER: Final = uuid.UUID(int=2)
PEOPLE: Final = {
    ME: UserProfile(id=ME, display_name="张三", avatar_url=None, departments=("内容中心",)),
    PRODUCER: UserProfile(
        id=PRODUCER, display_name="李四", avatar_url=None, departments=("视频制作部",)
    ),
}

CALLER: Final = Principal(
    kind="user",
    user_id=ME,
    permissions=frozenset({"tasks:read", "tasks:write"}),
    audit_label="user:1",
)

BRAND: Final = TaskBrand(id=2, name="DREAM PAIRS")
CT: Final = TaskCt(code="EXC", name="Example Comfort")


def _thumb(style_no: str, color: str) -> str:
    return f"{CATALOG}/catalog/{style_no}/{color.lower()}.webp?Expires=1797000000&Signature=fake"


def _colors(style_no: str, *names: str) -> tuple[StyleColor, ...]:
    return tuple(StyleColor(name=name, image_url=_thumb(style_no, name)) for name in names)


def _id(name: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_URL, f"mcp-views/{name}")


def _product(
    position: int,
    style_no: str,
    color: str,
    *,
    images: Sequence[str] = (),
    cover: str | None = None,
    stored: bool = False,
) -> TaskProduct:
    """``stored`` 为真时带上提交时存下的品牌与 CT。"""

    return TaskProduct(
        position=position,
        style_no=style_no,
        color=color,
        image_urls=tuple(images),
        brand=BRAND if stored else None,
        ct=CT if stored else None,
        cover_url=cover,
    )


_LINK: Final = TaskReference(
    id=_id("reference"),
    source_url=None,
    status="link",
    url=None,
    size_bytes=None,
    duration_ms=None,
    error=None,
    requested_at=None,
)

_DELIVERY: Final = TaskDelivery(
    id=_id("delivery"),
    version=1,
    producer_user_id=PRODUCER,
    delivered_at=datetime(2026, 12, 17, 9, 0, tzinfo=UTC),
    url=None,
    video=None,
    outcome=None,
    feedback=None,
    resolved_by=None,
    resolved_at=None,
)

_DRAFT: Final = Task(
    id=_id("task"),
    number=0,
    status="draft",
    title=None,
    creator_user_id=ME,
    producer_user_id=None,
    products=(_product(0, "A1001", "BLACK"),),
    delivery_type="finished_video",
    production_method="ai",
    business_line="mkt",
    deadline=DEADLINE,
    description="三十秒的上身效果，突出鞋底的缓震。",
    country="US",
    platform=None,
    duration_seconds=None,
    references=(),
    deliveries=(),
    created_at=CREATED_AT,
    updated_at=CREATED_AT,
    submitted_at=None,
    claimed_at=None,
    started_at=None,
    published=False,
)


def _reference(name: str, **fields: Any) -> TaskReference:
    return replace(_LINK, id=_id(f"reference-{name}"), **fields)


def _delivery(version: int, **fields: Any) -> TaskDelivery:
    return replace(
        _DELIVERY,
        id=_id(f"delivery-{version}"),
        version=version,
        delivered_at=datetime(2026, 12, 16 + version, 9, 0, tzinfo=UTC),
        **fields,
    )


def _task(number: int, **fields: Any) -> Task:
    return replace(_DRAFT, id=_id(f"task-{number}"), number=number, **fields)


def _title(number: int) -> str:
    return f"20261215_DREAM PAIRS_A1001_TikTok_{number}_US"


def _submitted(number: int, **fields: Any) -> Task:
    """一张已提交的单：第一款有转存的封面。"""

    cover = f"{CDN}/iclip/agent/uploads/cover-{number}.png"
    submitted: dict[str, Any] = {
        "status": "submitted",
        "title": _title(number),
        "products": (_product(0, "A1001", "BLACK", cover=cover, stored=True),),
        "platform": "TikTok",
        "submitted_at": SUBMITTED_AT,
    }
    return _task(number, **(submitted | fields))


def _claimed(number: int, status: str, **fields: Any) -> Task:
    """一张有制作人的单，除非另给 ``started_at``，都已开始制作。"""

    claimed: dict[str, Any] = {
        "status": status,
        "producer_user_id": PRODUCER,
        "claimed_at": CLAIMED_AT,
        "started_at": STARTED_AT,
    }
    return _submitted(number, **(claimed | fields))


def drafts_sample() -> BaseModel:
    references = (
        _reference("link", source_url="https://brief.example.test/brief.pdf"),
        _reference(
            "pending", source_url="https://video.example.test/@shop/video/1001", status="pending"
        ),
        _reference(
            "ready",
            source_url="https://video.example.test/@shop/video/1002",
            status="ready",
            url=f"{CDN}/iclip/agent/task-references/ready.mp4",
            size_bytes=4_200_000,
            duration_ms=15_000,
        ),
        _reference(
            "failed",
            source_url="https://video.example.test/@shop/video/1003",
            status="failed",
            error="链接已失效或不是视频",
        ),
    )
    two_products = _task(
        1205,
        products=(
            _product(0, "A1001", "BLACK"),
            _product(1, "B2002", ANY_COLOR),
        ),
        delivery_type="remix",
        business_line="amz",
        platform="TikTok",
        duration_seconds=30,
        references=references,
    )
    unreadable = _task(
        1204,
        products=(_product(0, "C3003", "RED"),),
        production_method="live",
        business_line="jf",
    )
    # 加业务线之前提交的单，这一项为空
    submitted = _submitted(1203, business_line=None)
    facts = {
        "A1001": ProductFacts(brand=BRAND, ct=CT, covers={}),
        "B2002": ProductFacts(brand=None, ct=None, covers={}),
        "C3003": ProductFacts(brand=None, ct=None, covers={}),
    }
    colors = {
        "A1001": _colors("A1001", "BLACK", "WHITE", "NAVY", "BEIGE"),
        "B2002": _colors("B2002", "GREY", "BROWN"),
        "C3003": None,
    }
    return drafts_view(
        [two_products, unreadable, submitted],
        facts,
        colors,
        offset=0,
        previous_cursor=None,
        next_cursor=f"new|{DEADLINE.isoformat()}|1204",
        people=PEOPLE,
        can_write=True,
        generated_at=GENERATED_AT,
    )


def _video(number: int, version: int) -> DeliveryVideo:
    """第 ``version`` 版交付的视频，文件名按交付时的规则生成。"""

    return DeliveryVideo(
        upload_id=_id(f"video-{number}-{version}"),
        url=f"{CDN}/iclip/agent/uploads/final-{number}-v{version}.mp4",
        file_name=f"{_title(number)}_V{version}.mp4",
        size_bytes=9_000_000,
        duration_ms=30_000,
    )


def task_list_sample() -> BaseModel:
    # 五款商品，行上只带第一款的封面；最近一版交付已撤回，版本号仍算它
    many_products = _claimed(
        1104,
        "producing",
        products=(
            _product(
                0, "A1001", "BLACK", cover=f"{CDN}/iclip/agent/uploads/cover-1104.png", stored=True
            ),
            _product(1, "B2002", ANY_COLOR),
            _product(
                2,
                "C3003",
                "RED",
                images=(
                    f"{CDN}/iclip/agent/uploads/c3003-front.png",
                    f"{CDN}/iclip/agent/uploads/c3003-side.png",
                ),
            ),
            _product(3, "D4004", "WHITE", cover=f"{CDN}/iclip/agent/uploads/d4004.png"),
            _product(4, "E5005", "NAVY", cover=f"{CDN}/iclip/agent/uploads/e5005.png"),
        ),
        deliveries=(
            _delivery(
                1,
                video=_video(1104, 1),
                outcome="changes_requested",
                feedback="换一双模特的鞋码再拍一次。",
                resolved_by=ME,
                resolved_at=datetime(2026, 12, 17, 12, 0, tzinfo=UTC),
            ),
            _delivery(
                2,
                video=_video(1104, 2),
                outcome="withdrawn",
                resolved_by=PRODUCER,
                resolved_at=datetime(2026, 12, 18, 10, 0, tzinfo=UTC),
            ),
        ),
    )
    tasks = [
        _submitted(1112, products=(_product(0, "A1001", "BLACK", stored=True),)),
        _claimed(1111, "producing"),
        _claimed(
            1110,
            "producing",
            deliveries=(_delivery(1, outcome="changes_requested", feedback="背景换成白色"),),
        ),
        _claimed(1109, "producing", deliveries=(_delivery(1, outcome="withdrawn"),)),
        _claimed(1108, "delivered", deliveries=(_delivery(1, video=_video(1108, 1)),)),
        _claimed(1107, "accepted", deliveries=(_delivery(1, outcome="accepted"),)),
        _claimed(1106, "accepted", deliveries=(_delivery(1, outcome="accepted"),), published=True),
        _claimed(1105, "producing", started_at=None, platform=None),
        many_products,
    ]
    return task_list_view(
        CALLER,
        tasks,
        PEOPLE,
        offset=0,
        previous_cursor=None,
        next_cursor="new|2026-12-28|1104",
        generated_at=GENERATED_AT,
    )


def task_detail_sample() -> BaseModel:
    task = _claimed(
        1101,
        "delivered",
        products=(
            _product(
                0,
                "A1001",
                "BLACK",
                images=(
                    f"{CDN}/iclip/agent/uploads/a1001-front.png",
                    f"{CDN}/iclip/agent/uploads/a1001-side.png",
                    f"{CDN}/iclip/agent/uploads/a1001-sole.png",
                ),
                stored=True,
            ),
            _product(1, "B2002", ANY_COLOR, cover=f"{CDN}/iclip/agent/uploads/b2002.png"),
        ),
        duration_seconds=30,
        references=(
            _reference(
                "ready",
                source_url="https://video.example.test/@shop/video/1002",
                status="ready",
                url=f"{CDN}/iclip/agent/task-references/ready.mp4",
                size_bytes=4_200_000,
                duration_ms=15_000,
            ),
            _reference("link", source_url="https://brief.example.test/brief.pdf"),
        ),
        deliveries=(
            _delivery(
                1,
                video=DeliveryVideo(
                    upload_id=_id("v1"),
                    url=f"{CDN}/iclip/agent/uploads/v1.mp4",
                    file_name=f"{_title(1101)}_V1.mp4",
                    size_bytes=9_000_000,
                    duration_ms=30_000,
                ),
                outcome="changes_requested",
                feedback="背景换成白色，结尾加上品牌标识。",
                resolved_by=ME,
                resolved_at=datetime(2026, 12, 17, 12, 0, tzinfo=UTC),
            ),
            _delivery(
                2,
                url="https://drive.example.test/share/v2",
                video=DeliveryVideo(
                    upload_id=_id("v2"),
                    url=f"{CDN}/iclip/agent/uploads/v2.mp4",
                    file_name=f"{_title(1101)}_V2.mp4",
                    size_bytes=9_500_000,
                    duration_ms=None,
                ),
            ),
        ),
    )
    return task_detail_view(
        task, PEOPLE, can_take_back=False, can_resolve=True, generated_at=GENERATED_AT
    )


def style_sample() -> BaseModel:
    return style_view(
        StyleLookup(
            style_no="A1001",
            brand=BRAND,
            ct=CT,
            colors=_colors("A1001", "BLACK", "WHITE", "NAVY", "BEIGE"),
        )
    )


async def card_tools() -> list[dict[str, Any]]:
    """卡片可调用（可见性含 app）的工具名与入参、输出 schema，按工具名排。

    只为取工具声明构建服务：鉴权与需求单服务用占位对象，不触网、不连库，也不会被调用。
    """

    server = build_mcp_server(
        cast(AuthorizationServer, object()),
        auth=AuthSettings.model_validate(
            {
                "issuer_url": "https://placeholder.invalid",
                "resource_server_url": "https://placeholder.invalid/api/mcp",
                "validate_token_resource": True,
            }
        ),
        tasks=cast(TaskService, object()),
        principal_of=_unused_principal_of,
        profiles=_unused_profiles,
        uploads=None,
        ui_dir=UI_DIR,
        media_origins=(),
    )
    tools = [
        {"name": tool.name, "inputSchema": tool.input_schema, "outputSchema": tool.output_schema}
        for tool in await server.list_tools()
        if "app" in (tool.meta or {}).get("ui", {}).get("visibility", ())
    ]
    return sorted(tools, key=lambda tool: tool["name"])


async def _unused_principal_of(user_id: uuid.UUID) -> Any:
    raise AssertionError("导出工具声明时不会调用工具")


async def _unused_profiles(user_ids: Any) -> Any:
    raise AssertionError("导出工具声明时不会调用工具")


def _json(data: object, *, sort_keys: bool = False) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2, sort_keys=sort_keys) + "\n"


def render() -> dict[str, str]:
    """文件名到内容；视图按模型的字段顺序输出，工具清单按键排序。"""

    views = {
        "drafts.json": drafts_sample(),
        "task-list.json": task_list_sample(),
        "task-detail.json": task_detail_sample(),
        "style.json": style_sample(),
    }
    rendered = {name: _json(view.model_dump(mode="json")) for name, view in views.items()}
    rendered["tools.json"] = _json(asyncio.run(card_tools()), sort_keys=True)
    return rendered


def main(argv: Sequence[str]) -> int:
    rendered = render()
    relative = OUTPUT_DIR.relative_to(REPO_ROOT)
    expected = {path.name for path in OUTPUT_DIR.glob("*.json")} if OUTPUT_DIR.exists() else set()

    if "--check" in argv:
        stale = sorted(
            name
            for name, content in rendered.items()
            if not (OUTPUT_DIR / name).exists()
            or (OUTPUT_DIR / name).read_text(encoding="utf-8") != content
        )
        stale += sorted(expected - rendered.keys())
        if stale:
            print(
                f"[contract] {relative} 与后端当前输出不一致（{'、'.join(stale)}），"
                "请执行 make contract（或 make contract-sync）重新导出"
            )
            return 1
        print(f"[contract] {relative} 与后端一致")
        return 0

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    for name in expected - rendered.keys():
        (OUTPUT_DIR / name).unlink()
    for name, content in rendered.items():
        (OUTPUT_DIR / name).write_text(content, encoding="utf-8")
    print(f"[contract] 已写入 {relative}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
