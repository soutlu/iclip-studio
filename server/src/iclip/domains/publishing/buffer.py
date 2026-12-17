from __future__ import annotations

import asyncio
import base64
import json
from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Final, TypeVar

import httpx
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError

from iclip.domains.publishing.models import METRIC_KEYS

BUFFER_API_URL: Final = "https://api.buffer.com"
BUFFER_UPLOAD_URL: Final = "https://uploads.buffer.com/uploads"

REQUEST_TIMEOUT_SECONDS: Final = 15.0

# 一次请求带完整文件，实测 39 MB 用了 81 秒；按 100 MB 估，单次读写最长等 10 分钟。
UPLOAD_TIMEOUT: Final = httpx.Timeout(600.0, connect=REQUEST_TIMEOUT_SECONDS)

_UPLOAD_CHUNK: Final = 1024 * 1024

UNAVAILABLE: Final = "Buffer 暂时无法访问，请稍后再试"
NO_ANSWER: Final = "Buffer 没有答复这次操作的结果"
POST_MISSING: Final = "Buffer 中没有这条帖子"

_NOT_FOUND: Final = "NOT_FOUND"

_CREATE_ERRORS: Final = (
    "NotFoundError",
    "UnauthorizedError",
    "UnexpectedError",
    "RestProxyError",
    "LimitReachedError",
    "InvalidInputError",
)


class BufferFailure(Exception):
    """调用 Buffer 没有成功。消息是固定的书面中文，不带密钥与答复内容（``BufferRejected`` 另带 Buffer 给的
    说明）；``error`` 是失败类别或异常类型名，``status`` 是答复的状态码（没有答复时为 None）。"""

    def __init__(self, message: str, *, error: str, status: int | None = None) -> None:
        super().__init__(message)
        self.error = error
        self.status = status


class BufferUnavailable(BufferFailure):
    """请求没有发出（没连上），或读请求、上传没有得到可用的答复：可以当作 Buffer 那边什么也没发生。"""

    def __init__(self, *, error: str, status: int | None = None) -> None:
        super().__init__(UNAVAILABLE, error=error, status=status)


class BufferNoAnswer(BufferFailure):
    """建帖或删帖的请求已经发出，但没有得到确定的答复，不知道 Buffer 是否已照办；不能重试。"""

    def __init__(self, *, error: str, status: int | None = None) -> None:
        super().__init__(NO_ANSWER, error=error, status=status)


class BufferRejected(BufferFailure):
    """Buffer 明确没有照办建帖或删帖；``reason`` 是 Buffer 给的说明。"""

    def __init__(self, reason: str, *, error: str, status: int | None = None) -> None:
        super().__init__(f"Buffer 未接受这次操作：{reason}", error=error, status=status)
        self.reason = reason


class BufferPostMissing(BufferFailure):
    """Buffer 中没有这条帖子（已被删除或 id 不对）。"""

    def __init__(self, *, status: int | None = None) -> None:
        super().__init__(POST_MISSING, error=_NOT_FOUND, status=status)


@dataclass(frozen=True, slots=True)
class BufferPost:
    """一条帖子在 Buffer 的状态与数据。``status`` 取 ``draft / error / needs_approval / scheduled / sending /
    sent``；``error`` 是状态为 error 时 Buffer 给的说明；``metrics`` 按 Buffer 的指标 type 取值，数值为 null
    的不收。"""

    status: str
    due_at: datetime | None
    sent_at: datetime | None
    external_link: str | None
    error: str | None
    metrics_updated_at: datetime | None
    metrics: Mapping[str, float]


@dataclass(frozen=True, slots=True)
class BufferChannel:
    id: str
    name: str
    display_name: str | None
    service: str
    is_disconnected: bool
    is_locked: bool
    avatar: str | None

    @property
    def shown_name(self) -> str:
        return self.display_name or self.name


@dataclass(frozen=True, slots=True)
class BufferCreatedPost:
    id: str
    status: str
    due_at: datetime | None


class _Model(BaseModel):
    model_config = ConfigDict(extra="ignore")


class _Error(_Model):
    message: str | None = None
    extensions: dict[str, object] | None = None


class _Metric(_Model):
    type: str
    value: float | None


class _PostError(_Model):
    message: str | None = None


class _Post(_Model):
    # 查询里要的字段都必须出现（可为 null），免得缺字段的错误答复被当成「还没刷新」。
    status: str
    due_at: AwareDatetime | None = Field(alias="dueAt")
    sent_at: AwareDatetime | None = Field(alias="sentAt")
    external_link: str | None = Field(alias="externalLink")
    error: _PostError | None
    metrics_updated_at: AwareDatetime | None = Field(alias="metricsUpdatedAt")
    metrics: list[_Metric]


class _PostData(_Model):
    post: _Post | None


class _PostAnswer(_Model):
    data: _PostData | None = None
    errors: list[_Error] | None = None


class _Channel(_Model):
    id: str
    name: str
    display_name: str | None = Field(alias="displayName")
    service: str
    is_disconnected: bool = Field(alias="isDisconnected")
    is_locked: bool = Field(alias="isLocked")
    avatar: str | None


class _ChannelsData(_Model):
    channels: list[_Channel]


class _ChannelsAnswer(_Model):
    data: _ChannelsData | None = None
    errors: list[_Error] | None = None


class _CreatedPost(_Model):
    id: str
    status: str
    due_at: AwareDatetime | None = Field(alias="dueAt")


class _CreateResult(_Model):
    typename: str = Field(alias="__typename")
    post: _CreatedPost | None = None
    message: str | None = None


class _CreateData(_Model):
    create_post: _CreateResult = Field(alias="createPost")


class _CreateAnswer(_Model):
    data: _CreateData | None = None
    errors: list[_Error] | None = None


class _DeleteResult(_Model):
    typename: str = Field(alias="__typename")
    message: str | None = None


class _DeleteData(_Model):
    delete_post: _DeleteResult = Field(alias="deletePost")


class _DeleteAnswer(_Model):
    data: _DeleteData | None = None
    errors: list[_Error] | None = None


class _Upload(_Model):
    id: str
    status: str


_M = TypeVar("_M", bound=BaseModel)


def _literal(value: str) -> str:
    # 参数按 JSON 字符串转义后写进查询（GraphQL 字符串字面量的转义与 JSON 相同），与实测过的写法一致；没改用
    # GraphQL 变量，因为输入类型名未全部核实。非 ASCII 字符原样写出，不拆成 \u 代理对。
    return json.dumps(value, ensure_ascii=False)


def buffer_time(moment: datetime) -> str:
    """Buffer 接受的时刻写法：UTC、到秒、以 Z 结尾。"""

    return moment.astimezone(UTC).replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")


def _post_query(post_id: str) -> str:
    return (
        f"query {{ post(input: {{ id: {_literal(post_id)} }}) "
        "{ status dueAt sentAt externalLink error { message } metricsUpdatedAt "
        "metrics { type value unit } } }"
    )


def _channels_query(organization_id: str) -> str:
    return (
        f"query {{ channels(input: {{ organizationId: {_literal(organization_id)} }}) "
        "{ id name displayName service isDisconnected isLocked avatar } }"
    )


def _create_post_mutation(
    *, channel_id: str, text: str, asset_id: str, ai_generated: bool, due_at: datetime | None
) -> str:
    timing = (
        "mode: shareNow"
        if due_at is None
        else f"mode: customScheduled, dueAt: {_literal(buffer_time(due_at))}"
    )
    errors = " ".join(f"... on {name} {{ message }}" for name in _CREATE_ERRORS)
    return (
        "mutation { createPost(input: { "
        f"text: {_literal(text)}, channelId: {_literal(channel_id)}, schedulingType: automatic, "
        f"{timing}, "
        f"metadata: {{ tiktok: {{ isAiGenerated: {'true' if ai_generated else 'false'} }} }}, "
        f"assets: [{{ video: {{ id: {_literal(asset_id)} }} }}] "
        "}) { __typename ... on PostActionSuccess { post { id status dueAt sentAt } } "
        f"{errors} }} }}"
    )


def _delete_post_mutation(post_id: str) -> str:
    return (
        f"mutation {{ deletePost(input: {{ id: {_literal(post_id)} }}) "
        "{ __typename ... on DeletePostSuccess { id } ... on VoidMutationError { message } } }"
    )


def _base64(value: str) -> str:
    return base64.b64encode(value.encode("utf-8")).decode("ascii")


def _not_found(errors: list[_Error] | None) -> bool:
    return any((error.extensions or {}).get("code") == _NOT_FOUND for error in errors or ())


async def _file_chunks(path: Path) -> AsyncIterator[bytes]:
    with path.open("rb") as handle:
        while chunk := await asyncio.to_thread(handle.read, _UPLOAD_CHUNK):
            yield chunk


class BufferClient:
    """Buffer 接口客户端：查帖子与账号、上传视频、建帖与删帖。

    读请求与上传失败抛 ``BufferUnavailable``；建帖与删帖没连上抛 ``BufferUnavailable``，发出后没有确定答复抛
    ``BufferNoAnswer``，被明确拒绝抛 ``BufferRejected``。客户端从不重试。
    """

    def __init__(self, api_key: str, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._client = httpx.AsyncClient(
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=REQUEST_TIMEOUT_SECONDS,
            transport=transport,
        )

    async def post(self, post_id: str) -> BufferPost:
        """按帖子 id 查状态、排期与发出时刻、链接、错误说明与各项指标。帖子不存在抛 ``BufferPostMissing``。"""

        response = await self._send(_post_query(post_id), write=False)
        answer = self._parsed(_PostAnswer, response, write=False)
        if answer.errors:
            if _not_found(answer.errors):
                raise BufferPostMissing(status=response.status_code)
            raise BufferUnavailable(error="GraphQLError", status=response.status_code)
        if answer.data is None or answer.data.post is None:
            raise BufferUnavailable(error="InvalidBody", status=response.status_code)
        found = answer.data.post
        return BufferPost(
            status=found.status,
            due_at=found.due_at,
            sent_at=found.sent_at,
            external_link=found.external_link,
            error=None if found.error is None else found.error.message,
            metrics_updated_at=found.metrics_updated_at,
            metrics={
                metric.type: metric.value for metric in found.metrics if metric.value is not None
            },
        )

    async def channels(self, organization_id: str) -> tuple[BufferChannel, ...]:
        """组织下的全部频道，不做筛选。"""

        response = await self._send(_channels_query(organization_id), write=False)
        answer = self._parsed(_ChannelsAnswer, response, write=False)
        if answer.errors:
            raise BufferUnavailable(error="GraphQLError", status=response.status_code)
        if answer.data is None:
            raise BufferUnavailable(error="InvalidBody", status=response.status_code)
        return tuple(
            BufferChannel(
                id=channel.id,
                name=channel.name,
                display_name=channel.display_name,
                service=channel.service,
                is_disconnected=channel.is_disconnected,
                is_locked=channel.is_locked,
                avatar=channel.avatar,
            )
            for channel in answer.data.channels
        )

    async def upload_video(self, path: Path, *, file_name: str, organization_id: str) -> str:
        """把整个文件一次传给 Buffer，返回素材 id。从文件流式发送，显式带 ``Content-Length``，不用分块编码。

        任何失败（含答复的素材状态不是 ready）都抛 ``BufferUnavailable``：上传不会产生帖子，可以当作没发生。
        """

        size = path.stat().st_size
        headers = {
            "Tus-Resumable": "1.0.0",
            "Content-Type": "application/offset+octet-stream",
            "Content-Length": str(size),
            "Upload-Length": str(size),
            "Upload-Metadata": (
                f"filename {_base64(file_name)},organizationId {_base64(organization_id)}"
            ),
        }
        try:
            response = await self._client.post(
                BUFFER_UPLOAD_URL,
                content=_file_chunks(path),
                headers=headers,
                timeout=UPLOAD_TIMEOUT,
            )
        except httpx.HTTPError as exc:
            raise BufferUnavailable(error=type(exc).__name__) from exc
        if not response.is_success:
            raise BufferUnavailable(error="HTTPStatus", status=response.status_code)
        uploaded = self._parsed(_Upload, response, write=False)
        if uploaded.status != "ready":
            raise BufferUnavailable(error="NotReady", status=response.status_code)
        return uploaded.id

    async def create_post(
        self,
        *,
        channel_id: str,
        text: str,
        asset_id: str,
        ai_generated: bool,
        due_at: datetime | None,
    ) -> BufferCreatedPost:
        """建一条带视频的帖子：``due_at`` 为空立即发布，否则按 Buffer 的定时到点发布（时刻取到秒）。"""

        mutation = _create_post_mutation(
            channel_id=channel_id,
            text=text,
            asset_id=asset_id,
            ai_generated=ai_generated,
            due_at=due_at,
        )
        response = await self._send(mutation, write=True)
        answer = self._parsed(_CreateAnswer, response, write=True)
        if answer.errors or answer.data is None:
            raise BufferNoAnswer(error="GraphQLError", status=response.status_code)
        result = answer.data.create_post
        if result.typename == "PostActionSuccess" and result.post is not None:
            return BufferCreatedPost(
                id=result.post.id, status=result.post.status, due_at=result.post.due_at
            )
        if result.typename in _CREATE_ERRORS:
            raise BufferRejected(
                result.message or result.typename,
                error=result.typename,
                status=response.status_code,
            )
        raise BufferNoAnswer(error="InvalidBody", status=response.status_code)

    async def delete_post(self, post_id: str) -> None:
        """删掉一条帖子。帖子不存在抛 ``BufferPostMissing``。"""

        response = await self._send(_delete_post_mutation(post_id), write=True)
        answer = self._parsed(_DeleteAnswer, response, write=True)
        if answer.errors:
            if _not_found(answer.errors):
                raise BufferPostMissing(status=response.status_code)
            raise BufferNoAnswer(error="GraphQLError", status=response.status_code)
        if answer.data is None:
            raise BufferNoAnswer(error="InvalidBody", status=response.status_code)
        result = answer.data.delete_post
        if result.typename == "DeletePostSuccess":
            return
        if result.typename == "VoidMutationError":
            raise BufferRejected(
                result.message or result.typename,
                error=result.typename,
                status=response.status_code,
            )
        raise BufferNoAnswer(error="InvalidBody", status=response.status_code)

    async def _send(self, query: str, *, write: bool) -> httpx.Response:
        try:
            response = await self._client.post(BUFFER_API_URL, json={"query": query})
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            raise BufferUnavailable(error=type(exc).__name__) from exc
        except httpx.HTTPError as exc:
            if write:
                raise BufferNoAnswer(error=type(exc).__name__) from exc
            raise BufferUnavailable(error=type(exc).__name__) from exc
        status = response.status_code
        if response.is_success:
            return response
        # 写请求答 4xx 是 Buffer 前面就拒绝了，没有照办；5xx 不知道处理到哪一步。
        if write and status < 500:
            raise BufferRejected(f"HTTP {status}", error="HTTPStatus", status=status)
        if write:
            raise BufferNoAnswer(error="HTTPStatus", status=status)
        raise BufferUnavailable(error="HTTPStatus", status=status)

    @staticmethod
    def _parsed(model: type[_M], response: httpx.Response, *, write: bool) -> _M:
        try:
            return model.model_validate_json(response.content)
        except ValidationError:
            # 不串上校验异常：它的消息里带着答复内容
            if write:
                raise BufferNoAnswer(error="InvalidBody", status=response.status_code) from None
            raise BufferUnavailable(error="InvalidBody", status=response.status_code) from None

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
    "BUFFER_UPLOAD_URL",
    "NO_ANSWER",
    "POST_MISSING",
    "UNAVAILABLE",
    "BufferChannel",
    "BufferClient",
    "BufferCreatedPost",
    "BufferFailure",
    "BufferNoAnswer",
    "BufferPost",
    "BufferPostMissing",
    "BufferRejected",
    "BufferUnavailable",
    "buffer_time",
    "snapshot_metrics",
]
