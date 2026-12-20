"""本地开发时按顺序启动后端和运行时，任一服务退出时一并停止。"""

from __future__ import annotations

import os
import signal
import subprocess
import sys
import time
from contextlib import suppress
from types import FrameType
from typing import Final

import httpx

START_TIMEOUT: Final = 60
STOP_TIMEOUT: Final = 5


def _start(module: str, config: str, source: str) -> subprocess.Popen[bytes]:
    # 隔离终端和 make 的进程组，避免 Ctrl-C 和外层清理信号重复送到 Uvicorn。
    return subprocess.Popen(
        [
            sys.executable,
            "-m",
            module,
            "--config",
            config,
            "--reload",
            "--reload-dir",
            source,
            "--reload-dir",
            "../plugins/video/src",
        ],
        start_new_session=True,
        stdin=subprocess.DEVNULL,
    )


def _stop(services: list[subprocess.Popen[bytes]]) -> None:
    # 只通知热重载父进程，由它停止自己的 worker。超时后才清理整组，包括父进程先退出留下的子进程。
    for service in services:
        service.terminate()
    deadline = time.monotonic() + STOP_TIMEOUT
    for service in services:
        with suppress(ProcessLookupError):
            while True:
                service.poll()
                os.killpg(service.pid, 0)
                if time.monotonic() >= deadline:
                    print(f"进程组 {service.pid} 未按时退出，强制停止", file=sys.stderr)
                    os.killpg(service.pid, signal.SIGKILL)
                    break
                time.sleep(0.1)
        service.wait()


def _ready(port: int) -> bool:
    try:
        url = f"http://localhost:{port}/healthz"
        return httpx.get(url, timeout=1, trust_env=False).is_success
    except httpx.TransportError:
        return False


def main() -> int:
    stopping = False
    services: list[subprocess.Popen[bytes]] = []

    def request_stop(signum: int, frame: FrameType | None) -> None:
        nonlocal stopping
        stopping = True

    def running() -> bool:
        return not stopping and all(service.poll() is None for service in services)

    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, request_stop)

    try:
        # 运行时启动时要向后端核对插件服务。重载父进程存活并不代表工作进程已经就绪。
        for name, port, module, config, source in (
            ("后端", 7788, "iclip.main", "configs/config.yaml", "src"),
            ("运行时", 7790, "agent_runtime.main", "configs/runtime.yaml", "../runtime/src"),
        ):
            if not running():
                break
            services.append(_start(module, config, source))
            deadline = time.monotonic() + START_TIMEOUT
            while running() and not _ready(port):
                if time.monotonic() >= deadline:
                    print(f"{name} {START_TIMEOUT} 秒内没能通过 /healthz", file=sys.stderr)
                    return 1
                time.sleep(0.5)
        while running():
            time.sleep(0.25)
        return 0 if stopping else 1
    finally:
        _stop(services)


if __name__ == "__main__":
    sys.exit(main())
