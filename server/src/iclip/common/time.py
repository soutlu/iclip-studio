from __future__ import annotations

from datetime import UTC, date, datetime, timedelta, timezone
from typing import Annotated, Final

from pydantic import AfterValidator, AwareDatetime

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


def _to_utc(moment: datetime) -> datetime:
    return moment.astimezone(UTC)


UtcDatetime = Annotated[AwareDatetime, AfterValidator(_to_utc)]
"""接口入参的时间点：必须带时区，不带时 422；校验后换成 UTC。"""


__all__ = ["BUSINESS_TIMEZONE", "UtcDatetime", "business_date", "business_today", "utc_isoformat"]
