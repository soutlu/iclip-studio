"""需求单与 MCP 工具入参、输出之间的转换：中文标签、状态三项、品牌与 CT 的展示。"""

from __future__ import annotations

import uuid
from collections.abc import Iterable, Mapping
from typing import Any, Final

from pydantic import ValidationError

from iclip.common.errors import ValidationFailed, validation_error_detail
from iclip.domains.mcp_endpoint.deliveries import SignedVideoUpload
from iclip.domains.mcp_endpoint.tool_schemas import (
    BusinessLineLabel,
    ChangesRequested,
    DeliveryAccepted,
    DeliveryLabel,
    DeliveryOut,
    DeliveryVideoOut,
    DraftCreated,
    DraftOut,
    DraftUpdated,
    MethodLabel,
    ProductOut,
    TaskDelivered,
    TaskDetail,
    TaskItem,
    TaskSubmitted,
    TasksWithdrawn,
    UploadOpened,
)
from iclip.domains.tasks.public import (
    BusinessLine,
    DeliveryOutcome,
    DeliveryType,
    ProductFacts,
    ProductionMethod,
    Task,
    TaskBrand,
    TaskCt,
    TaskDelivery,
    TaskDraft,
    TaskDraftIn,
    TaskStage,
)

_STAGE_LABELS: Final[Mapping[TaskStage, str]] = {
    "draft": "草稿",
    "submitted": "待认领",
    "claimed": "已认领",
    "producing": "制作中",
    "changes_requested": "待修改",
    "delivery_withdrawn": "待重交",
    "delivered": "待验收",
    "accepted": "已验收",
    "published": "已发布",
}

_PENDING_LABEL: Final = "待验收"
_OUTCOME_LABELS: Final[Mapping[DeliveryOutcome, str]] = {
    "accepted": "已验收",
    "changes_requested": "有修改意见",
    "withdrawn": "已撤回",
}

_DELIVERY_TYPE_LABELS: Final[Mapping[DeliveryType, DeliveryLabel]] = {
    "finished_video": "成片",
    "raw_footage": "素材",
    "remix": "混剪",
    "re_edit": "二次剪辑",
}
_DELIVERY_TYPES: Final[Mapping[DeliveryLabel, DeliveryType]] = {
    label: code for code, label in _DELIVERY_TYPE_LABELS.items()
}

_PRODUCTION_METHOD_LABELS: Final[Mapping[ProductionMethod, MethodLabel]] = {
    "ai": "AI",
    "live": "实拍",
}
_PRODUCTION_METHODS: Final[Mapping[MethodLabel, ProductionMethod]] = {
    label: code for code, label in _PRODUCTION_METHOD_LABELS.items()
}

_BUSINESS_LINE_LABELS: Final[Mapping[BusinessLine, BusinessLineLabel]] = {
    "mkt": "MKT",
    "amz": "AMZ",
    "jf": "JF",
}
_BUSINESS_LINES: Final[Mapping[BusinessLineLabel, BusinessLine]] = {
    label: code for code, label in _BUSINESS_LINE_LABELS.items()
}


def brand_name(brand: TaskBrand | None) -> str | None:
    return None if brand is None else brand.name


def ct_code(ct: TaskCt | None) -> str | None:
    """CT 编码；没有 CT 时为 ``None``。占位编码在读商品库时已按没有 CT 处理。"""

    return None if ct is None else ct.code


def delivery_type_label(task: Task) -> DeliveryLabel:
    return _DELIVERY_TYPE_LABELS[task.delivery_type]


def production_method_label(task: Task) -> MethodLabel:
    return _PRODUCTION_METHOD_LABELS[task.production_method]


def business_line_label(task: Task) -> BusinessLineLabel | None:
    return None if task.business_line is None else _BUSINESS_LINE_LABELS[task.business_line]


def _product(style_no: str, color: str, brand: TaskBrand | None, ct: TaskCt | None) -> ProductOut:
    return ProductOut(style_no=style_no, color=color, brand=brand_name(brand), ct=ct_code(ct))


def products_out(task: Task, facts: Mapping[str, ProductFacts]) -> list[ProductOut]:
    """草稿用 ``facts`` 里此刻商品库的品牌与 CT（须含草稿的各款），已提交的单用提交时存下的。"""

    if task.status == "draft":
        return [
            _product(
                product.style_no,
                product.color,
                facts[product.style_no].brand,
                facts[product.style_no].ct,
            )
            for product in task.products
        ]
    return [
        _product(product.style_no, product.color, product.brand, product.ct)
        for product in task.products
    ]


def draft_style_nos(tasks: Iterable[Task]) -> list[str]:
    """这些单里草稿的全部款号，供一次取实时的品牌与 CT。"""

    return [
        product.style_no for task in tasks if task.status == "draft" for product in task.products
    ]


def head(task: Task) -> dict[str, Any]:
    """``TaskHead`` 的四个字段。"""

    return {
        "number": task.number,
        "status": task.status,
        "stage": task.stage,
        "stage_label": _STAGE_LABELS[task.stage],
    }


def pending_version(task: Task) -> int | None:
    """待验收的交付版本号，只在需求单待验收时有。"""

    pending = task.pending_delivery
    return None if pending is None else pending.version


def draft_created(task: Task, facts: Mapping[str, ProductFacts]) -> DraftCreated:
    return DraftCreated(**head(task), products=products_out(task, facts))


def draft_out(task: Task, facts: Mapping[str, ProductFacts]) -> DraftOut:
    return DraftOut(
        **head(task),
        title=task.title,
        products=products_out(task, facts),
        delivery_type=delivery_type_label(task),
        production_method=production_method_label(task),
        business_line=business_line_label(task),
        deadline=task.deadline,
        description=task.description,
        country=task.country,
        platform=task.platform,
        duration_seconds=task.duration_seconds,
        reference_urls=list(task.reference_urls),
        created_at=task.created_at,
    )


def draft_updated(task: Task, facts: Mapping[str, ProductFacts] | None) -> DraftUpdated:
    """``facts`` 只在这次修改了商品时给出，这时输出带上商品。"""

    if facts is None:
        return DraftUpdated(**head(task))
    return DraftUpdated(**head(task), products=products_out(task, facts))


def tasks_withdrawn(tasks: Iterable[Task]) -> TasksWithdrawn:
    return TasksWithdrawn.model_validate({"drafts": [head(task) for task in tasks]})


def _style_nos(task: Task) -> list[str]:
    return [product.style_no for product in task.products]


def _producer(task: Task, names: Mapping[uuid.UUID, str]) -> str | None:
    return None if task.producer_user_id is None else names[task.producer_user_id]


def task_submitted(task: Task) -> TaskSubmitted:
    # 刚提交的单，标题在这次提交里生成
    title = task.title
    assert title is not None
    return TaskSubmitted(**head(task), title=title, style_nos=_style_nos(task))


def task_item(task: Task, names: Mapping[uuid.UUID, str]) -> TaskItem:
    """一张已提交的单；``names`` 须含下单人与制作人的显示名。"""

    return TaskItem(
        **head(task),
        title=task.title,
        style_nos=_style_nos(task),
        creator=names[task.creator_user_id],
        producer=_producer(task, names),
        delivery_type=delivery_type_label(task),
        deadline=task.deadline,
        version=pending_version(task),
        submitted_at=task.submitted_at,
    )


def delivery_out(task: Task, delivery: TaskDelivery) -> DeliveryOut:
    pending = task.pending_delivery
    video = delivery.video
    if delivery.outcome is not None:
        label: str | None = _OUTCOME_LABELS[delivery.outcome]
    elif pending is not None and pending.id == delivery.id:
        label = _PENDING_LABEL
    else:
        label = None
    return DeliveryOut(
        version=delivery.version,
        delivered_at=delivery.delivered_at,
        delivery_url=delivery.url,
        video=None
        if video is None
        else DeliveryVideoOut(
            file_name=video.file_name,
            url=video.url,
            size_bytes=video.size_bytes,
            duration_ms=video.duration_ms,
        ),
        outcome=delivery.outcome,
        outcome_label=label,
        feedback=delivery.feedback,
    )


def task_detail(task: Task, names: Mapping[uuid.UUID, str]) -> TaskDetail:
    """一张已提交的单；``names`` 须含下单人与制作人的显示名。"""

    return TaskDetail(
        **head(task),
        title=task.title,
        creator=names[task.creator_user_id],
        producer=_producer(task, names),
        products=products_out(task, {}),
        delivery_type=delivery_type_label(task),
        production_method=production_method_label(task),
        business_line=business_line_label(task),
        deadline=task.deadline,
        description=task.description,
        country=task.country,
        platform=task.platform,
        duration_seconds=task.duration_seconds,
        reference_urls=list(task.reference_urls),
        version=pending_version(task),
        deliveries=[delivery_out(task, delivery) for delivery in task.deliveries],
        created_at=task.created_at,
        submitted_at=task.submitted_at,
        claimed_at=task.claimed_at,
    )


def upload_opened(upload: SignedVideoUpload) -> UploadOpened:
    return UploadOpened(
        upload_id=upload.upload_id,
        method="PUT",
        url=upload.url,
        headers=dict(upload.headers),
        expires_at=upload.expires_at,
    )


def task_delivered(task: Task, version: int) -> TaskDelivered:
    return TaskDelivered(**head(task), version=version)


def delivery_accepted(task: Task) -> DeliveryAccepted:
    """刚验收通过的单：``version`` 是下结论的那一版，即版本号最大的一版。"""

    return DeliveryAccepted(**head(task), version=task.deliveries[-1].version, outcome="accepted")


def changes_requested(task: Task) -> ChangesRequested:
    """刚提了修改意见的单：``version`` 是下结论的那一版，即版本号最大的一版。"""

    return ChangesRequested(
        **head(task), version=task.deliveries[-1].version, outcome="changes_requested"
    )


def draft_fields(task: Task) -> dict[str, Any]:
    """一张单现有的内容，形状同 ``TaskDraftIn`` 的入参；参考项给对外的地址，原样写回不会重新转存。"""

    return {
        "products": [
            {
                "style_no": product.style_no,
                "color": product.color,
                "image_urls": list(product.image_urls),
            }
            for product in task.products
        ],
        "delivery_type": task.delivery_type,
        "production_method": task.production_method,
        "business_line": task.business_line,
        "deadline": task.deadline,
        "description": task.description,
        "country": task.country,
        "platform": task.platform,
        "duration_seconds": task.duration_seconds,
        "reference_urls": list(task.reference_urls),
    }


def coded(fields: Mapping[str, Any]) -> dict[str, Any]:
    """把入参里交付类型、制作方式与业务线的标签换成代码，其余字段原样。"""

    converted = dict(fields)
    if "delivery_type" in converted:
        converted["delivery_type"] = _DELIVERY_TYPES[converted["delivery_type"]]
    if "production_method" in converted:
        converted["production_method"] = _PRODUCTION_METHODS[converted["production_method"]]
    if "business_line" in converted:
        converted["business_line"] = _BUSINESS_LINES[converted["business_line"]]
    return converted


def to_draft(fields: Mapping[str, Any]) -> TaskDraft:
    """按 ``TaskDraftIn`` 的规则校验草稿内容，不合格时 ``ValidationFailed`` 给出第一条问题。"""

    try:
        return TaskDraftIn.model_validate(fields).to_draft()
    except ValidationError as exc:
        raise ValidationFailed(validation_error_detail(exc.errors())) from exc


__all__ = [
    "brand_name",
    "business_line_label",
    "changes_requested",
    "coded",
    "ct_code",
    "delivery_accepted",
    "delivery_out",
    "delivery_type_label",
    "draft_created",
    "draft_fields",
    "draft_out",
    "draft_style_nos",
    "draft_updated",
    "head",
    "pending_version",
    "production_method_label",
    "products_out",
    "task_detail",
    "task_item",
    "task_submitted",
    "tasks_withdrawn",
    "to_draft",
]
