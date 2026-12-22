"""后台任务 worker 的启动与停止，各业务的任务队列共用。"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from typing import Final

import procrastinate
import structlog

_logger = structlog.stdlib.get_logger(__name__)

STALLED_WORKER_SECONDS: Final = 30
"""worker 多少秒没有心跳算失联。"""

_HEARTBEAT_SECONDS: Final = 10
_STOP_MARGIN_SECONDS: Final = 5


class QueueWorkers:
    """一个 procrastinate 应用的后台 worker。``queues`` 是队列名到并发数，每个队列一个 worker，成功的任务做完即删。"""

    def __init__(
        self,
        app: procrastinate.App,
        queues: Mapping[str, int],
        *,
        shutdown_grace_seconds: int = 15,
    ) -> None:
        self._app = app
        self._queues = dict(queues)
        self._shutdown_grace_seconds = shutdown_grace_seconds
        self._running: tuple[asyncio.Task[None], ...] = ()

    def start(self) -> None:
        """启动全部 worker；已经启动时不做任何事。"""

        if self._running:
            return
        self._running = tuple(
            asyncio.create_task(
                self._app.run_worker_async(
                    queues=[queue],
                    name=queue,
                    concurrency=concurrency,
                    shutdown_graceful_timeout=self._shutdown_grace_seconds,
                    update_heartbeat_interval=_HEARTBEAT_SECONDS,
                    stalled_worker_timeout=STALLED_WORKER_SECONDS,
                    install_signal_handlers=False,
                    delete_jobs="successful",
                ),
                name=f"{queue}-worker",
            )
            for queue, concurrency in self._queues.items()
        )

    async def stop(self) -> None:
        """停止全部 worker：不再取新任务，在做的任务最多等 ``shutdown_grace_seconds`` 秒，过后中止。

        中止后仍没结束的 worker 不再等，各记一条警告。没有启动时不做任何事。"""

        if not self._running:
            return
        workers, self._running = self._running, ()
        for worker in workers:
            worker.cancel()
        _, pending = await asyncio.wait(
            workers, timeout=self._shutdown_grace_seconds + _STOP_MARGIN_SECONDS
        )
        for worker in pending:
            _logger.warning(
                "后台任务 worker 没在关停宽限期内收干净，不再等它", worker=worker.get_name()
            )


__all__ = ["STALLED_WORKER_SECONDS", "QueueWorkers"]
