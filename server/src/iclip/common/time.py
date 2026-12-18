from __future__ import annotations

import re
from datetime import UTC, date, datetime, timedelta, timezone
from typing import Annotated, Final

from pydantic import AwareDatetime, ValidationError, ValidatorFunctionWrapHandler, WrapValidator

BUSINESS_TIMEZONE: Final = timezone(timedelta(hours=8))
"""业务日期的时区 UTC+8：需求单标题日期与截止日、审计统计、发布数据归日。"""


def business_date(moment: datetime) -> date:
    """``moment`` 在 UTC+8 的日期。"""

    return moment.astimezone(BUSINESS_TIMEZONE).date()


def business_today() -> date:
    """UTC+8 的今天。"""

    return business_date(datetime.now(UTC))


def utc_isoformat(moment: datetime) -> str:
    """时间点的 ISO 8601 文本，换到 UTC、以 ``Z`` 结尾，与接口模型输出的写法一致。"""

    return f"{moment.astimezone(UTC).isoformat().removesuffix('+00:00')}Z"


_NOT_ISO: Final = "时间须为带时区的 ISO 8601 格式，如 2026-12-18T08:30:00Z"

_OUT_OF_RANGE: Final = "时间超出范围，换算成 UTC 须在 0001-01-01 至 9999-12-31 之间"

# 先认出 ISO 日期时间的开头，Pydantic 会把数字和纯数字字符串当成 Unix 时间戳解析
_ISO_DATETIME: Final = re.compile(r"\d{4}-\d{2}-\d{2}[Tt ]")


def _parse_utc(value: object, handler: ValidatorFunctionWrapHandler) -> datetime:
    if not isinstance(value, datetime) and not (
        isinstance(value, str) and _ISO_DATETIME.match(value)
    ):
        raise ValueError(_NOT_ISO)
    try:
        moment: datetime = handler(value)
    except ValidationError:
        raise ValueError(_NOT_ISO) from None
    try:
        return moment.astimezone(UTC)
    except OverflowError:
        raise ValueError(_OUT_OF_RANGE) from None


UtcDatetime = Annotated[AwareDatetime, WrapValidator(_parse_utc)]
"""接口入参的时间点：只收带时区的 ISO 8601 字符串或带时区的 ``datetime``，其余 422；校验后换成 UTC。"""


__all__ = ["BUSINESS_TIMEZONE", "UtcDatetime", "business_date", "business_today", "utc_isoformat"]
