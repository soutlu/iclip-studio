from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Final

import httpx
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError

from iclip.domains.publishing.models import METRIC_KEYS

BUFFER_API_URL: Final = "https://api.buffer.com"

REQUEST_TIMEOUT_SECONDS: Final = 15.0

READ_FAILED: Final = "Buffer 帖子数据读取失败"


class BufferUnavailable(Exception):
    """Buffer 连不上、超时、答复非 2xx、GraphQL 报错或答复不合预期。

    消息固定，不带答复内容；``error`` 是失败类别或异常类型名，``status`` 是答复的状态码（没有答复时为 None）。
    """

    def __init__(self, *, error: str, status: int | None = None) -> None:
        super().__init__(READ_FAILED)
        self.error = error
        self.status = status


@dataclass(frozen=True, slots=True)
class BufferPost:
    """一条帖子在 Buffer 的状态、发出时刻与数据。``metrics`` 按 Buffer 的指标 type 取值，数值为 null 的不收。"""

    status: str
    sent_at: datetime | None
    metrics_updated_at: datetime | None
    metrics: Mapping[str, float]


class _Metric(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: str
    value: float | None


class _Post(BaseModel):
    # 时刻字段必须出现（可为 null），免得缺字段的错误答复被当成「还没刷新」。
    model_config = ConfigDict(extra="ignore")

    status: str
    sent_at: AwareDatetime | None = Field(alias="sentAt")
    metrics_updated_at: AwareDatetime | None = Field(alias="metricsUpdatedAt")
    metrics: list[_Metric]


class _Data(BaseModel):
    model_config = ConfigDict(extra="ignore")

    post: _Post


class _Answer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    data: _Data | None = None
    errors: list[object] | None = None


def _post_query(post_id: str) -> str:
    # 帖子 id 按 JSON 字符串转义后写进查询（GraphQL 字符串字面量的转义与 JSON 相同），与实测过的写法一致；
    # 没改用 GraphQL 变量，因为输入类型名未核实。
    return (
        f"query {{ post(input: {{ id: {json.dumps(post_id)} }}) "
        "{ status sentAt metricsUpdatedAt metrics { type value unit } } }"
    )


class BufferClient:
    """只读的 Buffer 接口客户端，只按帖子 id 查数据，不调用任何写接口。"""

    def __init__(self, api_key: str, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._client = httpx.AsyncClient(
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=REQUEST_TIMEOUT_SECONDS,
            transport=transport,
        )

    async def post(self, post_id: str) -> BufferPost:
        """按帖子 id 查状态、发出时刻、数据刷新时刻与各项指标。失败抛 ``BufferUnavailable``。"""

        try:
            response = await self._client.post(BUFFER_API_URL, json={"query": _post_query(post_id)})
        except httpx.HTTPError as exc:
            raise BufferUnavailable(error=type(exc).__name__) from exc
        status = response.status_code
        if not response.is_success:
            raise BufferUnavailable(error="HTTPStatus", status=status)
        try:
            answer = _Answer.model_validate_json(response.content)
        except ValidationError:
            # 不串上校验异常：它的消息里带着答复内容
            raise BufferUnavailable(error="InvalidBody", status=status) from None
        if answer.errors:
            raise BufferUnavailable(error="GraphQLError", status=status)
        if answer.data is None:
            raise BufferUnavailable(error="InvalidBody", status=status)
        found = answer.data.post
        return BufferPost(
            status=found.status,
            sent_at=found.sent_at,
            metrics_updated_at=found.metrics_updated_at,
            metrics={
                metric.type: metric.value for metric in found.metrics if metric.value is not None
            },
        )

    async def aclose(self) -> None:
        await self._client.aclose()


def snapshot_metrics(metrics: Mapping[str, float]) -> dict[str, float]:
    """把 Buffer 的指标换成快照的指标键：只收认识的键，不认识的 type 忽略；整数指标由记快照时取整。

    Buffer 的 type 与指标键同名；观看总时长按分钟、平均观看时长按秒，是由一条帖子的数值推断的。
    """

    values = {key: metrics[key] for key in METRIC_KEYS if key in metrics}
    # 触达是看过的人数，有播放就不可能是 0；TikTok 帖子有播放时触达仍给 0，这个 0 是没有数据。
    if values.get("views", 0) > 0 and values.get("reach") == 0:
        del values["reach"]
    return values


__all__ = [
    "BUFFER_API_URL",
    "READ_FAILED",
    "BufferClient",
    "BufferPost",
    "BufferUnavailable",
    "snapshot_metrics",
]
