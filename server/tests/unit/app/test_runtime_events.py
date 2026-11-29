from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, Iterator
from contextlib import asynccontextmanager
from typing import Any, Self, cast

import pytest
from structlog.testing import capture_logs

from iclip.app.runtime_events import RuntimeEvents
from iclip.domains.agents.transcript_api import LiveConnections
from iclip.platform.runtime_api.client import (
    EventStream,
    RuntimeClient,
    RuntimeUnavailable,
    StreamClosed,
)


class _Dropping:
    def __aiter__(self) -> Self:
        return self

    async def __anext__(self) -> Any:
        raise StreamClosed(1012, "测试里断开")


Step = RuntimeUnavailable | _Dropping


class _ScriptedClient(RuntimeClient):
    def __init__(self, steps: list[Step]) -> None:
        super().__init__("http://runtime.test", "test-key")
        self._steps: Iterator[Step] = iter(steps)
        self.exhausted = asyncio.Event()

    @asynccontextmanager
    async def connect_events(self) -> AsyncGenerator[EventStream]:
        step = next(self._steps, None)
        if step is None:
            self.exhausted.set()
            await asyncio.Event().wait()
        if isinstance(step, RuntimeUnavailable):
            raise step
        yield cast(EventStream, step)


async def _logs_of(
    steps: list[Step], *, retry_seconds: float = 0.01, startup_grace_seconds: float = 60.0
) -> list[tuple[str, str]]:
    async with _ScriptedClient(steps) as client:
        events = RuntimeEvents(
            client,
            LiveConnections(),
            first_retry_seconds=retry_seconds,
            max_retry_seconds=retry_seconds,
            startup_grace_seconds=startup_grace_seconds,
        )
        with capture_logs() as logs:
            events.start()
            try:
                await asyncio.wait_for(client.exhausted.wait(), 5)
            finally:
                await events.stop()
    for entry in logs:
        if entry["log_level"] == "warning":
            assert entry["reason"] and entry["retry_seconds"] > 0
    return [(entry["log_level"], entry["event"]) for entry in logs]


def _refused() -> RuntimeUnavailable:
    return RuntimeUnavailable("连不上运行时服务")


WAITING = ("info", "运行时还没起来，起来后自动连上事件流")
CONNECTED = ("info", "运行时事件流已连上")
DROPPED = ("warning", "运行时事件流断了，关掉全部订阅连接后重连")
NEVER = ("warning", "运行时事件流自启动起一直连不上，关掉全部订阅连接后重连")


@pytest.mark.parametrize(
    ("steps", "retry_seconds", "startup_grace_seconds", "expected"),
    [
        pytest.param(
            [_refused(), _refused(), _refused(), _Dropping()],
            0.01,
            60.0,
            [WAITING, CONNECTED, DROPPED],
            id="startup-failures-log-one-info-until-connected",
        ),
        pytest.param(
            [_refused(), _refused(), _refused()],
            0.1,
            0.05,
            [WAITING, NEVER, NEVER],
            id="failures-past-the-startup-grace-are-warnings",
        ),
        pytest.param(
            [_Dropping(), _refused()],
            0.01,
            60.0,
            [CONNECTED, DROPPED, DROPPED],
            id="failures-after-a-connection-are-warnings",
        ),
    ],
)
async def test_reconnect_logs_stay_quiet_only_during_the_startup_grace(
    steps: list[Step],
    retry_seconds: float,
    startup_grace_seconds: float,
    expected: list[tuple[str, str]],
) -> None:
    assert (
        await _logs_of(
            steps, retry_seconds=retry_seconds, startup_grace_seconds=startup_grace_seconds
        )
        == expected
    )
