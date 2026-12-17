from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

import httpx

from iclip.domains.publishing.buffer import BUFFER_UPLOAD_URL

BUFFER_API_KEY = "buffer-test-key"
BUFFER_ORGANIZATION_ID = "org-fake-1"

_POST_ID = re.compile(r'post\(input: \{ id: ("(?:[^"\\]|\\.)*") \}\)')
_DUE_AT = re.compile(r'dueAt: ("(?:[^"\\]|\\.)*")')

NOT_FOUND_ANSWER: dict[str, Any] = {
    "data": {"post": None},
    "errors": [{"message": "Post not found", "extensions": {"code": "NOT_FOUND"}}],
}
"""帖子不存在时 Buffer 的答复（删除后实测）。"""


def stamp(moment: datetime) -> str:
    """照 Buffer 的写法：UTC、毫秒、以 Z 结尾。"""

    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def buffer_post(
    sent_at: datetime | None,
    metrics_updated_at: datetime | None,
    metrics: dict[str, float],
    *,
    status: str = "sent",
    due_at: datetime | None = None,
    external_link: str | None = None,
    error: str | None = None,
) -> dict[str, Any]:
    """一条帖子的答复；指标按 Buffer 的形态给出，互动率单位为 percentage，其余为 count。"""

    return {
        "status": status,
        "dueAt": None if due_at is None else stamp(due_at),
        "sentAt": None if sent_at is None else stamp(sent_at),
        "externalLink": external_link,
        "error": None if error is None else {"message": error},
        "metricsUpdatedAt": None if metrics_updated_at is None else stamp(metrics_updated_at),
        "metrics": [
            {
                "type": key,
                "value": value,
                "unit": "percentage" if key == "engagementRate" else "count",
            }
            for key, value in metrics.items()
        ],
    }


def buffer_channel(
    channel_id: str,
    *,
    name: str,
    display_name: str | None = None,
    service: str = "tiktok",
    disconnected: bool = False,
    avatar: str | None = None,
) -> dict[str, Any]:
    return {
        "id": channel_id,
        "name": name,
        "displayName": display_name,
        "service": service,
        "isDisconnected": disconnected,
        "isLocked": False,
        "avatar": avatar,
    }


def _raise_for(failure: str | None, request: httpx.Request) -> None:
    if failure == "connect":
        raise httpx.ConnectError("connection refused", request=request)
    if failure == "timeout":
        raise httpx.ReadTimeout("timed out", request=request)


@dataclass
class FakeBuffer:
    """Buffer 的 GraphQL 与上传接口。

    查帖子按 id 答 ``posts`` 里的那条，没有的答实测的「帖子不存在」；``failures`` 给了某个 id 就照它失败
    （``timeout``、``graphql``、``status``、``body``）。建帖成功时帖子 id 依次为 ``post-fake-1``…，定时的状态
    为 scheduled、立即发布的为 sending，并记进 ``posts``；删帖把它从 ``posts`` 里拿掉。``*_failure`` 让对应
    操作失败：``connect``（没连上）、``timeout``（发出后读超时）、``status``（答 5xx）、``rejected``（明确拒绝）、
    ``not_ready``（上传答复的素材状态不是 ready）、``crash``（建帖请求已收下，发帖的进程随即中断）。收到的请求按到达顺序记在 ``requests`` 里，上传的字节在
    ``uploaded`` 里。
    """

    posts: dict[str, dict[str, Any]] = field(default_factory=dict[str, dict[str, Any]])
    failures: dict[str, str] = field(default_factory=dict[str, str])
    channels: list[dict[str, Any]] = field(default_factory=list[dict[str, Any]])
    channels_failure: str | None = None
    upload_failure: str | None = None
    create_failure: str | None = None
    delete_failure: str | None = None
    requests: list[httpx.Request] = field(default_factory=list[httpx.Request])
    uploaded: list[bytes] = field(default_factory=list[bytes])
    created: int = 0

    @property
    def asked(self) -> list[str]:
        """查过的帖子 id，按顺序。"""

        return [post_id_of(request) for request in self.requests if _operation(request) == "post"]

    @property
    def creates(self) -> list[str]:
        """收到的建帖请求的查询文本。"""

        return [query_of(request) for request in self.requests if _operation(request) == "create"]

    @property
    def deletes(self) -> list[str]:
        return [query_of(request) for request in self.requests if _operation(request) == "delete"]

    @property
    def uploads(self) -> list[httpx.Request]:
        return [request for request in self.requests if _operation(request) == "upload"]

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        operation = _operation(request)
        if operation == "upload":
            return self._upload(request)
        if operation == "create":
            return self._create(request)
        if operation == "delete":
            return self._delete(request)
        if operation == "channels":
            return self._channels(request)
        return self._post(request)

    def _post(self, request: httpx.Request) -> httpx.Response:
        post_id = post_id_of(request)
        failure = self.failures.get(post_id)
        _raise_for(failure, request)
        if failure == "status":
            return httpx.Response(502, text="bad gateway")
        if failure == "body":
            return httpx.Response(200, text="<html>gateway</html>")
        if failure == "graphql":
            return httpx.Response(200, json={"errors": [{"message": f"Post {post_id} failed"}]})
        if post_id not in self.posts:
            return httpx.Response(200, json=NOT_FOUND_ANSWER)
        return httpx.Response(200, json={"data": {"post": self.posts[post_id]}})

    def _channels(self, request: httpx.Request) -> httpx.Response:
        _raise_for(self.channels_failure, request)
        if self.channels_failure == "status":
            return httpx.Response(502, text="bad gateway")
        return httpx.Response(200, json={"data": {"channels": self.channels}})

    def _upload(self, request: httpx.Request) -> httpx.Response:
        _raise_for(self.upload_failure, request)
        if self.upload_failure == "status":
            return httpx.Response(500, text="upload failed")
        self.uploaded.append(request.content)
        status = "processing" if self.upload_failure == "not_ready" else "ready"
        return httpx.Response(
            201,
            json={
                "id": f"asset-fake-{len(self.uploaded)}",
                "type": "video",
                "mimeType": "video/mp4",
                "size": len(request.content),
                "status": status,
                "source": "https://buffer.example.test/asset.mp4",
                "thumbnail": "https://buffer.example.test/asset.jpg",
                "video": {"width": 1080, "height": 1920, "durationMs": 5000},
            },
        )

    def _create(self, request: httpx.Request) -> httpx.Response:
        _raise_for(self.create_failure, request)
        if self.create_failure == "crash":
            raise RuntimeError("进程在建帖请求途中中断")
        if self.create_failure == "status":
            return httpx.Response(502, text="bad gateway")
        if self.create_failure == "rejected":
            result: dict[str, Any] = {
                "__typename": "InvalidInputError",
                "message": "Video is too long for this channel",
            }
            return httpx.Response(200, json={"data": {"createPost": result}})
        query = query_of(request)
        self.created += 1
        post_id = f"post-fake-{self.created}"
        due = _DUE_AT.search(query)
        due_at = None if due is None else json.loads(due.group(1))
        status = "scheduled" if "mode: customScheduled" in query else "sending"
        self.posts[post_id] = {
            **buffer_post(None, None, {}, status=status),
            "dueAt": due_at,
        }
        post = {"id": post_id, "status": status, "dueAt": due_at, "sentAt": None}
        return httpx.Response(
            200, json={"data": {"createPost": {"__typename": "PostActionSuccess", "post": post}}}
        )

    def _delete(self, request: httpx.Request) -> httpx.Response:
        _raise_for(self.delete_failure, request)
        if self.delete_failure == "rejected":
            result: dict[str, Any] = {"__typename": "VoidMutationError", "message": "Not allowed"}
            return httpx.Response(200, json={"data": {"deletePost": result}})
        post_id = post_id_of(request)
        if self.posts.pop(post_id, None) is None:
            return httpx.Response(200, json={**NOT_FOUND_ANSWER, "data": None})
        result = {"__typename": "DeletePostSuccess", "id": post_id}
        return httpx.Response(200, json={"data": {"deletePost": result}})


def _operation(request: httpx.Request) -> str:
    if str(request.url) == BUFFER_UPLOAD_URL:
        return "upload"
    query = query_of(request)
    if query.startswith("mutation { createPost"):
        return "create"
    if query.startswith("mutation { deletePost"):
        return "delete"
    if query.startswith("query { channels"):
        return "channels"
    return "post"


def query_of(request: httpx.Request) -> str:
    return str(json.loads(request.content)["query"])


def post_id_of(request: httpx.Request) -> str:
    query = query_of(request)
    found = _POST_ID.search(query) or re.search(
        r'deletePost\(input: \{ id: ("(?:[^"\\]|\\.)*") \}\)', query
    )
    assert found is not None, query
    return json.loads(found.group(1))


__all__ = [
    "BUFFER_API_KEY",
    "BUFFER_ORGANIZATION_ID",
    "NOT_FOUND_ANSWER",
    "FakeBuffer",
    "buffer_channel",
    "buffer_post",
    "post_id_of",
    "query_of",
    "stamp",
]
