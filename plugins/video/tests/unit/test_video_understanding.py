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


def _recording() -> tuple[list[httpx.Request], Callable[[httpx.Request], httpx.Response]]:
    sent: list[httpx.Request] = []

    def handler(req: httpx.Request) -> httpx.Response:
        sent.append(req)
        return httpx.Response(200, json=_body())

    return sent, handler


def test_document_path_survives_two_videos_of_the_same_name() -> None:
    assert video_doc_path("https://a.test/ref.mp4") != video_doc_path("https://b.test/ref.mp4")


async def test_parser_takes_the_output_text_and_skips_reasoning() -> None:
    _, handler = _recording()

    assert await _ark(handler).parse(VIDEO, model_group="mkt") == "## 4、逐镜拉片表\n……"


async def test_parser_sends_the_written_model_thinking_and_fps_to_the_resolved_connection() -> None:
    sent, handler = _recording()
    conns = FakeModelConnections({(DECLARATION, MODEL): RELAY})

    await _ark(handler, conns).parse(VIDEO, model_group="mkt")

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


async def test_the_connection_is_looked_up_on_every_call() -> None:
    sent, handler = _recording()
    conns = FakeModelConnections({(DECLARATION, MODEL): RELAY})
    understanding = _ark(handler, conns)
    await understanding.parse(VIDEO, model_group="mkt")
    moved = ModelConnection(responses_url="https://relay2.example/responses", api_key="sk-test-2")
    conns.connections[(DECLARATION, MODEL)] = moved

    await understanding.parse(VIDEO, model_group=None)

    assert [str(r.url) for r in sent] == [RELAY.responses_url, moved.responses_url]


@pytest.mark.parametrize(
    ("resp", "match"),
    (
        pytest.param(
            httpx.Response(200, json=_body(status="incomplete")), "incomplete", id="incomplete"
        ),
        pytest.param(
            httpx.Response(200, json=_body(status="in_progress")), "in_progress", id="in-progress"
        ),
        pytest.param(httpx.Response(200, json=_body(status="failed")), "failed", id="failed"),
        pytest.param(
            httpx.Response(200, json={"status": "completed", "output": []}),
            "没给出正文",
            id="empty-document",
        ),
        pytest.param(
            httpx.Response(400, json={"error": {"message": "video_url 取不到"}}),
            "400",
            id="upstream-error",
        ),
        pytest.param(httpx.Response(200, text="<html>502</html>"), "不是 JSON", id="non-json"),
    ),
)
async def test_parser_refuses_an_answer_it_cannot_use(resp: httpx.Response, match: str) -> None:
    with pytest.raises(VideoUnderstandingError, match=match):
        await _ark(lambda _: resp).parse(VIDEO, model_group=None)


async def test_an_unavailable_model_is_its_own_failure_and_nothing_is_sent() -> None:
    sent: list[httpx.Request] = []

    with pytest.raises(VideoUnderstandingUnavailable, match=MODEL):
        await _ark(
            lambda r: (sent.append(r), httpx.Response(200, json=_body()))[1], FakeModelConnections()
        ).parse(VIDEO, model_group=None)
    assert sent == []
