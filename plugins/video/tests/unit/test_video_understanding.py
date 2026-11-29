from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from agent_runtime.model_connections import ModelConnection

from iclip_video.video_document import video_doc_path
from iclip_video.video_understanding import (
    DECLARATION,
    MODEL,
    SYSTEM_PROMPT,
    ArkVideoUnderstanding,
    VideoUnderstandingError,
    VideoUnderstandingUnavailable,
)
from tests.helpers.model_connections import FakeModelConnections

VIDEO = "https://cdn.test/ref.mp4"
RELAY = ModelConnection(
    responses_url="https://relay.example/api/v3/responses", api_key="sk-test-ark"
)


def _ark(
    handler: Callable[[httpx.Request], httpx.Response],
    connections: FakeModelConnections | None = None,
) -> ArkVideoUnderstanding:
    return ArkVideoUnderstanding(
        httpx.AsyncClient(transport=httpx.MockTransport(handler)),
        connection=connections or FakeModelConnections({(DECLARATION, MODEL): RELAY}),
    )


def _body(status: str = "completed", text: str = "## 4、逐镜拉片表\n……") -> dict[str, Any]:
    return {
        "status": status,
        "output": [
            {"type": "reasoning", "content": []},
            {"type": "message", "content": [{"type": "output_text", "text": text}]},
        ],
    }


async def test_ark_understanding_sends_protocol_payload_and_resolves_connection_per_call() -> None:
    assert video_doc_path("https://a.test/ref.mp4") != video_doc_path("https://b.test/ref.mp4")

    sent: list[httpx.Request] = []

    def handler(req: httpx.Request) -> httpx.Response:
        sent.append(req)
        return httpx.Response(200, json=_body())

    conns = FakeModelConnections({(DECLARATION, MODEL): RELAY})
    understanding = _ark(handler, conns)
    assert await understanding.parse(VIDEO, model_group="mkt") == "## 4、逐镜拉片表\n……"

    assert conns.asked == [("volcengine", "doubao-seed-2-0-lite-260428", "mkt")]
    req = sent[0]
    assert (str(req.url), req.headers["Authorization"]) == (
        RELAY.responses_url,
        "Bearer sk-test-ark",
    )
    body = json.loads(req.content)
    assert (body["model"], body["reasoning"]) == (
        "doubao-seed-2-0-lite-260428",
        {"effort": "medium"},
    )
    assert body["input"][0]["content"][0]["text"] == SYSTEM_PROMPT
    assert body["input"][1]["content"][0] == {"type": "input_video", "video_url": VIDEO, "fps": 5}

    # Connection is looked up dynamically on each call
    moved = ModelConnection(responses_url="https://relay2.example/responses", api_key="sk-test-2")
    conns.connections[(DECLARATION, MODEL)] = moved
    await understanding.parse(VIDEO, model_group=None)
    assert [str(r.url) for r in sent] == [RELAY.responses_url, moved.responses_url]


async def test_ark_understanding_reports_incomplete_empty_http_non_json_and_unavailable_errors() -> (
    None
):
    for resp, match in (
        (httpx.Response(200, json=_body(status="incomplete")), "incomplete"),
        (httpx.Response(200, json=_body(status="in_progress")), "in_progress"),
        (httpx.Response(200, json=_body(status="failed")), "failed"),
        (httpx.Response(200, json={"status": "completed", "output": []}), "没给出正文"),
        (httpx.Response(400, json={"error": {"message": "video_url 取不到"}}), "400"),
        (httpx.Response(200, text="<html>502</html>"), "不是 JSON"),
    ):
        with pytest.raises(VideoUnderstandingError, match=match):
            await _ark(lambda _, r=resp: r).parse(VIDEO, model_group=None)

    sent: list[httpx.Request] = []
    with pytest.raises(VideoUnderstandingUnavailable, match=MODEL):
        await _ark(
            lambda r: (sent.append(r), httpx.Response(200, json=_body()))[1], FakeModelConnections()
        ).parse(VIDEO, model_group=None)
    assert sent == []
