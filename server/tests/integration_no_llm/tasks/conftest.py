from __future__ import annotations

from collections.abc import AsyncGenerator, Mapping

import pytest
from fastapi import FastAPI
from pydantic_ai.models import Model
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.helpers.agents import AgentSeed, model_builder, seed_agents
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.runtime_backed import config_services_of
from tests.helpers.task_deliveries import build_uploads_app
from tests.helpers.tasks import People, people_of


@pytest.fixture
def bucket() -> MemoryObjectStore:
    return MemoryObjectStore()


@pytest.fixture
async def app(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    bucket: MemoryObjectStore,
    agent_seeds: tuple[AgentSeed, ...],
    models: Mapping[str, Model],
) -> FastAPI:
    built = build_uploads_app(engine, monkeypatch, bucket, build_model=model_builder(models))
    if agent_seeds:
        await seed_agents(config_services_of(built), engine, agent_seeds)
    return built


@pytest.fixture
async def people(app: FastAPI, pg_url: str) -> AsyncGenerator[People]:
    async with people_of(app, pg_url) as found:
        yield found
