from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator, Collection, Mapping
from typing import Any

import httpx
import pytest

from iclip.domains.agent_config.api import create_agent_config_router
from iclip.domains.identity.public import Principal
from iclip.domains.model_providers.api import create_model_providers_router
from iclip.domains.skills.api import create_skills_router
from iclip.platform.runtime_api.client import RuntimeClient
from tests.helpers.app import app_with_principal, make_client

KEY = "runtime-admin-relay-test-key-0123456789"
SKILL = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
PROVIDER = uuid.UUID("00000000-0000-0000-0000-0000000000b2")


async def _names(_ids: Collection[uuid.UUID], /) -> Mapping[uuid.UUID, str]:
    return {}


@pytest.fixture
def reqs() -> list[httpx.Request]:
    return []


@pytest.fixture
async def client(reqs: list[httpx.Request]) -> AsyncIterator[httpx.AsyncClient]:
    def handle(req: httpx.Request) -> httpx.Response:
        reqs.append(req)
        return httpx.Response(404, json={"detail": "not found"})

    root = Principal(
        kind="user",
        user_id=uuid.uuid4(),
        permissions=frozenset({"agent:manage", "model:manage"}),
        audit_label="root",
    )
    app = app_with_principal(root)
    async with RuntimeClient(
        "http://runtime.test", KEY, transport=httpx.MockTransport(handle)
    ) as rt:
        app.include_router(create_skills_router(rt, _names))
        app.include_router(create_model_providers_router(rt, model_groups=()))
        app.include_router(create_agent_config_router(rt, _names))
        async with make_client(app) as http:
            yield http


@pytest.mark.parametrize(
    ("file_path", "relayed"),
    [
        pytest.param(
            "references/sub/指南 1.md",
            "references/sub/%E6%8C%87%E5%8D%97%201.md",
            id="non-ascii-and-space",
        ),
        pytest.param("references/%2E%2E/SKILL.md", "references/%2E%2E/SKILL.md", id="encoded-dots"),
    ],
)
async def test_path_parameters_are_forwarded_segment_by_segment(
    client: httpx.AsyncClient, reqs: list[httpx.Request], file_path: str, relayed: str
) -> None:
    await client.get(f"/skills/{SKILL}/draft/files/{file_path}")

    (req,) = reqs
    assert req.url.raw_path.decode() == f"/v1/admin/skills/{SKILL}/draft/files/{relayed}"


@pytest.mark.parametrize(
    "patch",
    [
        pytest.param({"enabled": False}, id="flag"),
        pytest.param({"contextSize": None}, id="cleared-field"),
    ],
)
async def test_an_update_forwards_only_the_fields_it_was_given(
    client: httpx.AsyncClient, reqs: list[httpx.Request], patch: dict[str, Any]
) -> None:
    await client.patch(f"/model-providers/{PROVIDER}/models/llm/qwen/qwen-max", json=patch)

    (req,) = reqs
    assert json.loads(req.read()) == patch


@pytest.mark.parametrize(
    ("tools", "relayed_settings"),
    [
        pytest.param([], {"thinking": "low"}, id="none-on"),
        pytest.param(
            ["web_search"], {"thinking": "low", "native_tools": ["web_search"]}, id="some-on"
        ),
    ],
)
async def test_a_draft_forwards_native_tools_only_when_some_are_on(
    client: httpx.AsyncClient,
    reqs: list[httpx.Request],
    tools: list[str],
    relayed_settings: dict[str, Any],
) -> None:
    await client.put(
        "/agents/director/draft",
        json={
            "config": {
                "schema_version": 1,
                "model": {
                    "provider": "b",
                    "name": "q",
                    "settings": {"thinking": "low", "native_tools": tools},
                },
            },
            "skillIds": [],
            "lockVersion": 0,
        },
    )

    (req,) = reqs
    assert json.loads(req.read())["config"]["model"]["settings"] == relayed_settings
