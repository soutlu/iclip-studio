from __future__ import annotations

import json
import uuid
from collections.abc import Collection, Mapping

import httpx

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


async def test_relay_url_encoding_sparse_patch_and_empty_native_tools_stripping() -> None:
    reqs: list[httpx.Request] = []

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
        async with make_client(app) as client:
            await client.get(f"/skills/{SKILL}/draft/files/references/sub/指南 1.md")
            await client.get(f"/skills/{SKILL}/draft/files/references/%2E%2E/SKILL.md")
            await client.patch(
                f"/model-providers/{PROVIDER}/models/llm/qwen/qwen-max", json={"enabled": False}
            )
            await client.patch(
                f"/model-providers/{PROVIDER}/models/llm/qwen/qwen-max", json={"contextSize": None}
            )
            for tools in ([], ["web_search"]):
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

    enc, dots, flag, cleared, empty_tools, with_tools = reqs
    assert (enc.url.raw_path.decode(), dots.url.raw_path.decode()) == (
        f"/v1/admin/skills/{SKILL}/draft/files/references/sub/%E6%8C%87%E5%8D%97%201.md",
        f"/v1/admin/skills/{SKILL}/draft/files/references/%2E%2E/SKILL.md",
    )
    assert (json.loads(flag.read()), json.loads(cleared.read())) == (
        {"enabled": False},
        {"contextSize": None},
    )
    assert [
        json.loads(r.read())["config"]["model"]["settings"] for r in (empty_tools, with_tools)
    ] == [
        {"thinking": "low"},
        {"thinking": "low", "native_tools": ["web_search"]},
    ]
