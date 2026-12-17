from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

import httpx

BUFFER_API_KEY = "buffer-test-key"

_POST_ID = re.compile(r'post\(input: \{ id: ("(?:[^"\\]|\\.)*") \}\)')


def stamp(moment: datetime) -> str:
    """照 Buffer 的写法：UTC、毫秒、以 Z 结尾。"""

    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def buffer_post(
    sent_at: datetime,
    metrics_updated_at: datetime | None,
    metrics: dict[str, float],
    *,
    status: str = "sent",
) -> dict[str, Any]:
    """一条帖子的答复；指标按 Buffer 的形态给出，互动率单位为 percentage，其余为 count。"""

    return {
        "status": status,
        "sentAt": stamp(sent_at),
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


@dataclass
class FakeBuffer:
    """Buffer 的 GraphQL 接口：按查询里的帖子 id 答 ``posts`` 里的那条；``failures`` 给了某个 id 就照它失败
    （``timeout``、``graphql``、``status``、``body``）。收到的请求记在 ``requests`` 里。"""

    posts: dict[str, dict[str, Any]] = field(default_factory=dict[str, dict[str, Any]])
    failures: dict[str, str] = field(default_factory=dict[str, str])
    requests: list[httpx.Request] = field(default_factory=list[httpx.Request])

    @property
    def asked(self) -> list[str]:
        return [post_id_of(request) for request in self.requests]

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        post_id = post_id_of(request)
        failure = self.failures.get(post_id)
        if failure == "timeout":
            raise httpx.ReadTimeout("timed out", request=request)
        if failure == "status":
            return httpx.Response(502, text="bad gateway")
        if failure == "body":
            return httpx.Response(200, text="<html>gateway</html>")
        if failure == "graphql" or post_id not in self.posts:
            return httpx.Response(200, json={"errors": [{"message": f"Post {post_id} not found"}]})
        return httpx.Response(200, json={"data": {"post": self.posts[post_id]}})


def post_id_of(request: httpx.Request) -> str:
    query = json.loads(request.content)["query"]
    found = _POST_ID.search(query)
    assert found is not None, query
    return json.loads(found.group(1))


__all__ = ["BUFFER_API_KEY", "FakeBuffer", "buffer_post", "post_id_of", "stamp"]
