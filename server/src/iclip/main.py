from __future__ import annotations

import argparse
import os
from typing import Final

import uvicorn

from iclip.app.logging import configure_logging

_REQUEST_DRAIN_SECONDS: Final = 10
"""关停时等在途请求收尾的秒数，超过就中止；期间不接新请求，所以不能无限等。"""


def main() -> None:
    parser = argparse.ArgumentParser(description="iclip-studio server")
    parser.add_argument("--config", default="configs/config.yaml")
    parser.add_argument("--host", default="localhost")
    parser.add_argument("--port", type=int, default=7788)
    parser.add_argument("--reload", action="store_true")
    parser.add_argument("--reload-dir", action="append", dest="reload_dirs")
    parser.add_argument("--workers", type=int, default=1)
    args = parser.parse_args()

    if args.workers < 1:
        parser.error("--workers 必须 ≥ 1")
    if args.reload and args.workers > 1:
        parser.error("--reload 与多 worker 互斥")

    os.environ["CONFIG_FILE"] = args.config
    configure_logging("INFO", "console")
    uvicorn.run(
        "iclip.asgi:app",
        host=args.host,
        port=args.port,
        reload=args.reload,
        reload_dirs=args.reload_dirs,
        workers=args.workers if not args.reload else 1,
        # 缺省的 auto 会把中间件在启动时抛出的异常当成应用不支持 lifespan，跳过初始化照常对外服务。
        lifespan="on",
        timeout_graceful_shutdown=_REQUEST_DRAIN_SECONDS,
        log_config=None,
    )


if __name__ == "__main__":
    main()
