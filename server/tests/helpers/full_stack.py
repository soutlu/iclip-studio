"""给浏览器全链路端到端用的服务端：后端、运行时和 Postgres 都是真的，只有模型的回答是写定的。

``python -m tests.helpers.full_stack --port 端口 --site 前端地址`` 启动，连 ``TEST_DATABASE_URL`` 指向的库，没有时
起一个临时的 Postgres 容器。每次启动都清空这个库，再放好 ``USERS`` 里的编辑者账号和一个能对话的 Agent。上传的
文件存在内存里，经前端的 ``/api`` 代理直传到 ``BUCKET_PATH``。
"""

from __future__ import annotations

import argparse
import asyncio
import os
import secrets
from collections.abc import Generator
from contextlib import contextmanager
from typing import Final

import uvicorn
from fastapi import FastAPI, Request
from pydantic_ai import models as pydantic_ai_models
from pydantic_ai.models.test import TestModel

from iclip.platform.db.engine import build_engine
from tests.helpers.agents import AgentSeed, model_builder, seed_agents
from tests.helpers.app import (
    OBJECT_STORE_KEYS,
    TEST_CREDENTIAL_KEY,
    TEST_MODEL_NAME,
    TEST_OBJECT_STORE,
    make_client,
    make_runtime_config,
)
from tests.helpers.auth import login_as_editor, set_display_name_in_db
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.model_providers import GOOD_KEY, KeyCheckingProbe
from tests.helpers.pg import reset_database, run_migrations
from tests.helpers.runtime_backed import (
    RUNTIME_APP_KEY,
    RUNTIME_INTERNAL_TOKEN,
    build_backed_app,
    config_services_of,
)

USERS: Final = {"requester": "下单人", "producer": "制作人"}
"""用户名到显示名；密码都是 ``register_and_login`` 的默认密码。"""

REPLY: Final = "已收到，开始为这双鞋写分镜。"

BUCKET_PATH: Final = "/test-bucket"


@contextmanager
def _database() -> Generator[str]:
    explicit = os.environ.get("TEST_DATABASE_URL", "").strip()
    if explicit:
        yield explicit
        return
    from testcontainers.community.postgres import PostgresContainer

    with PostgresContainer("postgres:16", driver="asyncpg").with_tmpfs_mount(
        "/var/lib/postgresql/data"
    ) as container:
        yield container.get_connection_url()


def _serve_bucket(app: FastAPI, bucket: MemoryObjectStore) -> None:
    @app.put(f"{BUCKET_PATH}/{{object_key:path}}")
    async def put_object(object_key: str, request: Request) -> None:
        await bucket.put_public_object(
            object_key=object_key,
            content=await request.body(),
            content_type=request.headers["content-type"],
        )


async def _serve(url: str, port: int, site: str) -> None:
    engine = build_engine(url)
    try:
        async with engine.begin() as conn:
            await reset_database(conn)
        bucket = MemoryObjectStore(base=f"{site}/api{BUCKET_PATH}")
        app = build_backed_app(
            make_runtime_config(object_store=TEST_OBJECT_STORE),
            engine=engine,
            object_store=bucket,
            build_model=model_builder(
                {TEST_MODEL_NAME: TestModel(call_tools=[], custom_output_text=REPLY)}
            ),
            credential_probe=KeyCheckingProbe({GOOD_KEY}),
        )
        _serve_bucket(app, bucket)
        await seed_agents(config_services_of(app), engine, (AgentSeed("storyboard"),))
        for username, display_name in USERS.items():
            async with make_client(app) as client:
                await login_as_editor(client, url, username=username)
            await set_display_name_in_db(url, f"{username}@example.com", display_name)
        config = uvicorn.Config(app, host="127.0.0.1", port=port, log_config=None)
        await uvicorn.Server(config).serve()
    finally:
        await engine.dispose()


def main() -> None:
    parser = argparse.ArgumentParser(description="全链路端到端的服务端")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--site", required=True)
    args = parser.parse_args()

    pydantic_ai_models.ALLOW_MODEL_REQUESTS = False
    with _database() as url:
        os.environ.update(
            DATABASE_URL=url,
            AUTH_SECRET=secrets.token_urlsafe(32),
            CREDENTIAL_ENCRYPTION_KEYS=TEST_CREDENTIAL_KEY,
            RUNTIME_APP_KEY=RUNTIME_APP_KEY,
            RUNTIME_INTERNAL_TOKEN=RUNTIME_INTERNAL_TOKEN,
            **OBJECT_STORE_KEYS,
        )
        run_migrations(url)
        asyncio.run(_serve(url, args.port, args.site))


if __name__ == "__main__":
    main()
