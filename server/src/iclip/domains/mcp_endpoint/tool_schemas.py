"""MCP 工具的入参与输出模型。入参声明类型、数量、长度与范围（数值取自需求单领域的常量）；款号去重、链接格式、
颜色与期望交付日等规则由需求单领域校验。"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Annotated, Any, Final, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from iclip.domains.tasks.public import (
    DEFAULT_COUNTRY,
    MAX_BATCH,
    MAX_COLOR_CHARS,
    MAX_DESCRIPTION_CHARS,
    MAX_DURATION_SECONDS,
    MAX_FEEDBACK_CHARS,
    MAX_PLATFORM_CHARS,
    MAX_PRODUCTS,
    MAX_STYLE_NO_CHARS,
    MAX_URL_CHARS,
    MAX_URLS,
    MIN_DURATION_SECONDS,
    TIKTOK_MAX_VIDEO_BYTES,
    DeliveryOutcome,
    TaskStage,
    TaskStatus,
)

DeliveryLabel = Literal["成片", "素材", "混剪", "二次剪辑"]
MethodLabel = Literal["AI", "实拍"]
BusinessLineLabel = Literal["MKT", "AMZ", "JF"]
StatusFilter = Literal["all", "submitted", "producing", "delivered", "accepted"]
TaskRole = Literal["creator", "producer"]
VideoContentType = Literal["video/mp4", "video/quicktime"]
DEFAULT_LIMIT: Final = 20

_PositiveInt = Annotated[int, Field(strict=True, ge=1)]
_NumberList = Annotated[
    list[_PositiveInt],
    Field(min_length=1, max_length=MAX_BATCH, json_schema_extra={"uniqueItems": True}),
]
_StyleNo = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_STYLE_NO_CHARS)
]

TaskNumber = Annotated[_PositiveInt, Field(description="需求单编号，不带 # 的正整数。")]
DraftNumber = Annotated[_PositiveInt, Field(description="草稿编号，不带 # 的正整数。")]
ExpectedVersion = Annotated[
    _PositiveInt,
    Field(
        description="用户实际查看过的交付版本号，即 get_video_task 或 list_video_tasks 返回的 version。"
    ),
]
QueryNumbers = Annotated[
    _NumberList | None,
    Field(
        description=f"需求单编号，1～{MAX_BATCH} 个不重复的正整数。指定时按给定顺序返回、不分页，"
        "不能与 cursor 同时传。"
    ),
]
SubmitNumbers = Annotated[
    _NumberList, Field(description=f"要提交的草稿编号，1～{MAX_BATCH} 个不重复的正整数。")
]
WithdrawNumbers = Annotated[
    _NumberList, Field(description=f"要撤回的需求单编号，1～{MAX_BATCH} 个不重复的正整数。")
]
DeleteNumbers = Annotated[
    _NumberList,
    Field(description=f"要删除的需求单或草稿编号，1～{MAX_BATCH} 个不重复的正整数。"),
]
UploadContentType = Annotated[
    VideoContentType,
    Field(description="视频文件的类型：.mp4 文件为 video/mp4，.mov 文件为 video/quicktime。"),
]
UploadSize = Annotated[
    _PositiveInt,
    Field(
        description="视频文件的实际大小（字节），从文件读取，不估算。最大 512 MB，投放平台为 TikTok 的需求单最大 "
        f"{TIKTOK_MAX_VIDEO_BYTES // (1024 * 1024)} MB。"
    ),
]
UploadId = Annotated[
    uuid.UUID,
    Field(
        description="为这张需求单调用 create_video_task_upload 时返回的 upload_id，视频须已上传完成。"
    ),
]
Cursor = Annotated[
    str | None,
    Field(
        description="翻页游标，传上一页返回的 next_cursor，翻页时须保持其他筛选条件不变；不传从第一页开始。"
    ),
]
RoleParam = Annotated[
    TaskRole,
    Field(
        description="当前账号在需求单中的身份：creator 查询提交的需求单，producer 查询认领制作的需求单。"
        "待认领的需求单没有制作人，查询 producer 时不会包含。"
    ),
]
StatusParam = Annotated[
    StatusFilter,
    Field(
        description="按主状态筛选：all 全部，submitted 待认领，producing 进行中（含已认领、制作中、待修改、"
        "待重交），delivered 待验收，accepted 已验收（含已发布）。"
    ),
]
_SearchText = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=MAX_STYLE_NO_CHARS)
]
SearchTerm = Annotated[
    _SearchText | None,
    Field(
        description="按商品款号、CT 编码、人名或需求单编号搜索（如 SDSN2408W、DPC、10042）。款号、CT 编码与人名为"
        "不区分大小写的包含匹配，人名匹配下单人、制作人与交付人；需求单编号为不带 # 的精确匹配。勿传入交付类型、"
        "状态或需求描述。"
    ),
]
ListLimit = Annotated[int, Field(strict=True, ge=1, le=50, description="每页条数。")]
LookupStyleNo = Annotated[_StyleNo, Field(description="商品款号，去掉首尾空格并转为大写后查询。")]
Feedback = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_FEEDBACK_CHARS),
    Field(description=f"修改意见，去掉首尾空白后 1～{MAX_FEEDBACK_CHARS} 个字符。"),
]

_NOT_GIVEN: Any = None


class ProductIn(BaseModel):
    """一款商品：款号与颜色。"""

    # 多传的字段（如产品图）直接拒绝；默认会丢掉它们并照常处理。
    model_config = ConfigDict(extra="forbid")

    style_no: Annotated[
        _StyleNo,
        Field(
            description="商品款号，须是商品库里已有的款号，去掉首尾空格并转为大写，"
            f"最长 {MAX_STYLE_NO_CHARS} 个字符；同一款要多个颜色时每个颜色写一项。"
        ),
    ]
    color: Annotated[
        str,
        Field(
            max_length=MAX_COLOR_CHARS,
            description="颜色，每项只写一个。商品库里有这个颜色时用商品库的名称，没有时按用户说的填写；"
            "用户明确表示不限颜色时填「不限颜色」。",
        ),
    ]


_Products = Annotated[list[ProductIn], Field(min_length=1, max_length=MAX_PRODUCTS)]
_DeliveryTypeIn = Annotated[DeliveryLabel, Field(description="交付类型。")]
_DeadlineIn = Annotated[
    date, Field(description="期望交付日，格式 YYYY-MM-DD，不能早于 UTC+8 的今天。")
]
_DescriptionIn = Annotated[
    str,
    Field(
        max_length=MAX_DESCRIPTION_CHARS,
        description=f"需求描述，最长 {MAX_DESCRIPTION_CHARS} 个字符。",
    ),
]
_Country = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Z]{2}$")]
_COUNTRY: Final = "投放国家的两位大写字母代码，如 US、GB"
_Platform = Annotated[str, StringConstraints(max_length=MAX_PLATFORM_CHARS)]
_Duration = Annotated[int, Field(strict=True, ge=MIN_DURATION_SECONDS, le=MAX_DURATION_SECONDS)]
_DURATION: Final = f"期望时长（秒），{MIN_DURATION_SECONDS}～{MAX_DURATION_SECONDS} 的整数"
_ReferenceUrl = Annotated[str, StringConstraints(strip_whitespace=True, max_length=MAX_URL_CHARS)]


class DraftIn(BaseModel):
    """一张草稿的内容。"""

    model_config = ConfigDict(extra="forbid")

    products: Annotated[_Products, Field(description=f"商品，1～{MAX_PRODUCTS} 款。")]
    delivery_type: _DeliveryTypeIn
    business_line: Annotated[
        BusinessLineLabel, Field(description="业务线：MKT、AMZ 或 JF，由用户指定。")
    ]
    deadline: _DeadlineIn
    description: _DescriptionIn
    production_method: Annotated[MethodLabel, Field(description="制作方式，默认 AI。")] = "AI"
    country: Annotated[_Country, Field(description=f"{_COUNTRY}，默认 {DEFAULT_COUNTRY}。")] = (
        DEFAULT_COUNTRY
    )
    platform: Annotated[
        _Platform | None,
        Field(description=f"投放平台，如 TikTok，最长 {MAX_PLATFORM_CHARS} 个字符。"),
    ] = None
    duration_seconds: Annotated[_Duration | None, Field(description=f"{_DURATION}。")] = None
    reference_urls: Annotated[
        list[_ReferenceUrl],
        Field(
            description=f"参考链接，http:// 或 https:// 地址，每个最长 {MAX_URL_CHARS} 个字符；"
            f"重复的只保留一个，去重后最多 {MAX_URLS} 个。"
        ),
    ] = Field(default_factory=list[str])


def _changes_schema(schema: dict[str, Any]) -> None:
    # 占位的默认值不写进 schema，免得读到 "default": null 以为可以传 null；可清空的字段（含 null）照常保留
    for field in schema["properties"].values():
        if "default" in field and field["default"] is None and "anyOf" not in field:
            del field["default"]
    schema["minProperties"] = 1


class DraftChanges(BaseModel):
    """草稿要修改的字段。"""

    model_config = ConfigDict(extra="forbid", json_schema_extra=_changes_schema)

    # 不能清空的字段：类型不含 null，传 null 由入参校验拒绝；默认值不参与校验，只占位表示「没传」，
    # 是否传过看 model_fields_set。
    products: Annotated[
        _Products,
        Field(
            description="整体替换商品列表，只传 style_no 和 color；款号和颜色都相同的商品保留已上传的产品图。"
        ),
    ] = _NOT_GIVEN
    delivery_type: _DeliveryTypeIn = _NOT_GIVEN
    business_line: Annotated[BusinessLineLabel, Field(description="业务线。")] = _NOT_GIVEN
    deadline: _DeadlineIn = _NOT_GIVEN
    description: _DescriptionIn = _NOT_GIVEN
    production_method: Annotated[MethodLabel, Field(description="制作方式。")] = _NOT_GIVEN
    country: Annotated[_Country, Field(description=f"{_COUNTRY}。")] = _NOT_GIVEN
    platform: Annotated[
        _Platform | None,
        Field(description=f"投放平台，最长 {MAX_PLATFORM_CHARS} 个字符；传 null 清空。"),
    ] = None
    duration_seconds: Annotated[
        _Duration | None, Field(description=f"{_DURATION}；传 null 清空。")
    ] = None
    reference_urls: Annotated[
        list[_ReferenceUrl], Field(description="整体替换参考链接，传 [] 清空。")
    ] = _NOT_GIVEN


ChangesParam = Annotated[
    DraftChanges, Field(description="要修改的字段，至少一项；没传的字段保持原值。")
]
DraftsParam = Annotated[
    list[DraftIn],
    Field(min_length=1, max_length=MAX_BATCH, description=f"要创建的草稿，1～{MAX_BATCH} 张。"),
]

_STATUS: Final = "主状态，用于筛选和业务判断。"
_STAGE: Final = "细分状态，表示当前的具体进度。"
_STAGE_LABEL: Final = "细分状态的中文名称，用于向用户展示。"

_Number = Annotated[int, Field(description="需求单编号。")]
_StyleNos = Annotated[list[str], Field(description="全部商品款号，按商品顺序。")]
_Producer = Annotated[str | None, Field(description="制作人的显示名；未认领为空。")]
_ReferenceUrlsOut = Annotated[
    list[str], Field(description="当前可使用的参考地址，已完成转存的返回转存地址。")
]
_ResolvedVersion = Annotated[int, Field(description="下结论的交付版本号。")]
_BusinessLineOut = Annotated[BusinessLineLabel | None, Field(description="业务线；未选择为空。")]


class TaskHead(BaseModel):
    """需求单编号与状态。"""

    number: _Number
    status: Annotated[TaskStatus, Field(description=_STATUS)]
    stage: Annotated[TaskStage, Field(description=_STAGE)]
    stage_label: Annotated[str, Field(description=_STAGE_LABEL)]


class ProductOut(BaseModel):
    style_no: Annotated[str, Field(description="标准化后的商品款号。")]
    color: str
    brand: Annotated[str | None, Field(description="品牌名；为空表示未取得对应资料。")]
    ct: Annotated[str | None, Field(description="CT 编码；为空表示未取得对应资料。")]


class StyleOut(BaseModel):
    style_no: Annotated[str, Field(description="标准化后的商品款号。")]
    brand: Annotated[
        str | None,
        Field(description="品牌名；为空表示商品库里这款没有这项资料。"),
    ]
    ct: Annotated[
        str | None,
        Field(description="CT 编码；为空表示商品库里这款没有这项资料。"),
    ]
    colors: Annotated[
        list[str] | None,
        Field(
            description="商品库里这款已有的颜色名称，供填写时参考；"
            "空数组表示商品库里还没有颜色，null 表示颜色读取失败，这两种情况按用户说的填写。"
        ),
    ]


class _DraftHead(BaseModel):
    number: _Number
    status: Annotated[Literal["draft"], Field(description=_STATUS)]
    stage: Annotated[Literal["draft"], Field(description=_STAGE)]
    stage_label: Annotated[Literal["草稿"], Field(description=_STAGE_LABEL)]


class DraftCreated(_DraftHead):
    products: list[ProductOut]


class DraftsCreated(BaseModel):
    drafts: list[DraftCreated]


class DraftOut(TaskHead):
    title: Annotated[str | None, Field(description="需求单标题，提交时生成，草稿为空。")]
    products: Annotated[
        list[ProductOut],
        Field(description="各款商品；草稿取商品库此刻的品牌与 CT，已提交的取提交时存下的。"),
    ]
    delivery_type: DeliveryLabel
    production_method: MethodLabel
    business_line: _BusinessLineOut
    deadline: Annotated[date | None, Field(description="期望交付日；为空表示尚未填写。")]
    description: str
    country: str
    platform: str | None
    duration_seconds: int | None
    reference_urls: _ReferenceUrlsOut
    created_at: datetime


class DraftsOut(BaseModel):
    drafts: Annotated[
        list[DraftOut],
        Field(description="按编号查询时可能包含已提交的需求单，以各自的状态为准。"),
    ]
    next_cursor: Annotated[
        str | None,
        Field(description="下一页的翻页游标；为空表示没有下一页，或当前为指定编号查询。"),
    ]


class DraftUpdated(_DraftHead):
    products: Annotated[
        list[ProductOut] | None, Field(description="只在这次修改了商品时返回。")
    ] = None


class TasksDeleted(BaseModel):
    numbers: Annotated[list[int], Field(description="已删除的需求单编号。")]
    deleted: Literal[True]


class TasksWithdrawn(BaseModel):
    drafts: Annotated[
        list[_DraftHead], Field(description="撤回后的草稿，编号与撤回前相同，按传入顺序返回。")
    ]


class TaskSubmitted(BaseModel):
    number: _Number
    title: Annotated[str, Field(description="提交时生成的需求单标题。")]
    style_nos: _StyleNos
    status: Annotated[Literal["submitted"], Field(description=_STATUS)]
    stage: Annotated[Literal["submitted"], Field(description=_STAGE)]
    stage_label: Annotated[Literal["待认领"], Field(description=_STAGE_LABEL)]


class TasksSubmitted(BaseModel):
    tasks: list[TaskSubmitted]


class TaskItem(BaseModel):
    number: _Number
    # 标题与提交时间由提交时写入，库里没有非空约束，照实给出
    title: str | None
    style_nos: _StyleNos
    creator: Annotated[str, Field(description="下单人的显示名。")]
    producer: _Producer
    delivery_type: DeliveryLabel
    status: Annotated[TaskStatus, Field(description=_STATUS)]
    stage: Annotated[TaskStage, Field(description=_STAGE)]
    stage_label: Annotated[str, Field(description=_STAGE_LABEL)]
    deadline: date | None
    version: Annotated[
        int | None,
        Field(
            description="当前待验收的交付版本号。仅在需求单处于待验收状态时有值，验收或提交修改意见时须使用"
            "用户实际查看过的版本号。"
        ),
    ]
    submitted_at: datetime | None


class TaskList(BaseModel):
    account: Annotated[str, Field(description="当前账号的显示名。")]
    tasks: list[TaskItem]
    next_cursor: Annotated[str | None, Field(description="下一页的翻页游标；为空表示没有下一页。")]


class DeliveryVideoOut(BaseModel):
    file_name: str
    url: str
    size_bytes: Annotated[int, Field(description="文件大小（字节）。")]
    duration_ms: Annotated[int | None, Field(description="视频时长（毫秒）；没有记录为空。")]


class DeliveryOut(BaseModel):
    version: int
    delivered_at: datetime
    delivery_url: Annotated[str | None, Field(description="交付链接；没填为空。")]
    video: Annotated[DeliveryVideoOut | None, Field(description="交付的视频；没传视频为空。")]
    outcome: Annotated[
        DeliveryOutcome | None,
        Field(
            description="这一版的结论：accepted 已验收，changes_requested 有修改意见，withdrawn 已撤回；"
            "为空表示还没有结论。"
        ),
    ]
    outcome_label: Annotated[
        str | None,
        Field(
            description="结论的中文名称；当前待验收的版本为「待验收」，没有结论且不是当前待验收版本时为空。"
        ),
    ]
    feedback: Annotated[str | None, Field(description="修改意见；只在有修改意见时有值。")]


class TaskDetail(TaskHead):
    title: str | None
    creator: Annotated[str, Field(description="下单人的显示名。")]
    producer: _Producer
    products: list[ProductOut]
    delivery_type: DeliveryLabel
    production_method: MethodLabel
    business_line: _BusinessLineOut
    deadline: date | None
    description: str
    country: str
    platform: str | None
    duration_seconds: int | None
    reference_urls: _ReferenceUrlsOut
    version: Annotated[
        int | None,
        Field(
            description="当前待验收的交付版本号，其他状态为空，不代表没有历史交付。验收或提交修改意见时须使用"
            "用户实际查看过的版本号。"
        ),
    ]
    deliveries: Annotated[
        list[DeliveryOut],
        Field(description="历次交付记录，按版本号升序排列；没有交付过为空数组。"),
    ]
    created_at: datetime
    submitted_at: datetime | None
    claimed_at: Annotated[datetime | None, Field(description="认领时间；未认领为空。")]


class UploadOpened(BaseModel):
    upload_id: Annotated[
        uuid.UUID, Field(description="这次上传的编号，上传完成后传给 deliver_video_task。")
    ]
    method: Literal["PUT"]
    url: Annotated[str, Field(description="上传地址，须完整使用，不改动其中的任何字符。")]
    headers: Annotated[
        dict[str, str], Field(description="上传请求须原样带上的全部请求头，缺少或改动会被拒绝。")
    ]
    expires_at: Annotated[datetime, Field(description="上传地址的失效时间，过期后须重新申请。")]


class TaskDelivered(TaskHead):
    version: Annotated[int, Field(description="这个视频所在的交付版本号。")]


class DeliveryAccepted(BaseModel):
    number: _Number
    status: Annotated[Literal["accepted"], Field(description=_STATUS)]
    stage: Annotated[Literal["accepted"], Field(description=_STAGE)]
    stage_label: Annotated[Literal["已验收"], Field(description=_STAGE_LABEL)]
    version: _ResolvedVersion
    outcome: Literal["accepted"]


class ChangesRequested(BaseModel):
    number: _Number
    status: Annotated[Literal["producing"], Field(description=_STATUS)]
    stage: Annotated[Literal["changes_requested"], Field(description=_STAGE)]
    stage_label: Annotated[Literal["待修改"], Field(description=_STAGE_LABEL)]
    version: _ResolvedVersion
    outcome: Literal["changes_requested"]


__all__ = [
    "DEFAULT_LIMIT",
    "BusinessLineLabel",
    "ChangesParam",
    "ChangesRequested",
    "Cursor",
    "DeleteNumbers",
    "DeliveryAccepted",
    "DeliveryLabel",
    "DeliveryOut",
    "DeliveryVideoOut",
    "DraftChanges",
    "DraftCreated",
    "DraftIn",
    "DraftNumber",
    "DraftOut",
    "DraftUpdated",
    "DraftsCreated",
    "DraftsOut",
    "DraftsParam",
    "ExpectedVersion",
    "Feedback",
    "ListLimit",
    "LookupStyleNo",
    "MethodLabel",
    "ProductIn",
    "ProductOut",
    "QueryNumbers",
    "RoleParam",
    "SearchTerm",
    "StatusFilter",
    "StatusParam",
    "StyleOut",
    "SubmitNumbers",
    "TaskDelivered",
    "TaskDetail",
    "TaskHead",
    "TaskItem",
    "TaskList",
    "TaskNumber",
    "TaskRole",
    "TaskSubmitted",
    "TasksDeleted",
    "TasksSubmitted",
    "TasksWithdrawn",
    "UploadContentType",
    "UploadId",
    "UploadOpened",
    "UploadSize",
    "WithdrawNumbers",
]
