from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.helpers.app import make_client
from tests.helpers.auth import (
    login_as_editor,
    register_and_login,
    set_direct_permissions_in_db,
    set_roles_in_db,
)
from tests.helpers.model_providers import (
    BAD_KEY,
    GOOD_KEY,
    OTHER_KEY,
    add_credential,
    connect_bailian,
)
from tests.helpers.runtime_service import add_model

SECRETS = (GOOD_KEY, OTHER_KEY, BAD_KEY)
DEFAULT_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1"
BAILIAN_NATIVE_TOOLS = ["web_search", "web_extractor", "image_search"]
NATIVE_TOOLS = [*BAILIAN_NATIVE_TOOLS, "deepseek_web_search"]


@pytest.fixture
async def root(
    engine: AsyncEngine, app: FastAPI, migrated_pg: str
) -> AsyncGenerator[httpx.AsyncClient]:
    async with make_client(app) as client:
        await register_and_login(client, username="root", email="root@example.com")
        await set_roles_in_db(migrated_pg, "root@example.com", ["root"])
        yield client


def assert_no_plaintext(response: httpx.Response) -> None:
    for secret in SECRETS:
        assert secret not in response.text, f"{response.request.url} 答复里有明文"


ENDPOINTS: tuple[tuple[str, str, dict[str, Any] | None], ...] = (
    ("GET", "/model-providers/declarations", None),
    ("GET", "/model-providers/groups", None),
    ("GET", "/model-providers", None),
    ("POST", "/model-providers", {"name": "x", "provider": "bailian", "label": "x"}),
    ("PATCH", "/model-providers/{pid}", {"label": "x"}),
    ("DELETE", "/model-providers/{pid}", None),
    ("POST", "/model-providers/{pid}/credentials", {"name": "x", "fields": {"api_key": GOOD_KEY}}),
    ("POST", "/model-providers/{pid}/credentials/test", {"fields": {"api_key": GOOD_KEY}}),
    ("PATCH", "/model-providers/{pid}/credentials/{cid}", {"name": "x"}),
    ("DELETE", "/model-providers/{pid}/credentials/{cid}", None),
    ("POST", "/model-providers/{pid}/models", {"name": "m", "type": "llm", "api": "chat"}),
    ("POST", "/model-providers/{pid}/models/test", {"name": "qwen3.8-flash", "type": "llm"}),
    ("PATCH", "/model-providers/{pid}/models/llm/ZHIPU/GLM-5.3-Flash", {"enabled": False}),
    ("DELETE", "/model-providers/{pid}/models/llm/custom-1", None),
    ("GET", "/default-models", None),
    ("PUT", "/default-models/llm", {"providerId": "{pid}", "modelName": "qwen3.8-flash"}),
)


async def test_only_model_managers_reach_any_endpoint(
    app: FastAPI, root: httpx.AsyncClient, migrated_pg: str
) -> None:
    provider = await connect_bailian(root)
    credential = await add_credential(root, provider["id"])
    async with make_client(app) as editor:
        await login_as_editor(editor, migrated_pg)
        for method, template, body in ENDPOINTS:
            path = template.format(pid=provider["id"], cid=credential["id"])
            payload = (
                json.loads(json.dumps(body).replace("{pid}", provider["id"]))
                if body is not None
                else None
            )
            response = await editor.request(method, path, json=payload)
            assert response.status_code == 403, (method, path, response.text)

    assert (await root.get("/model-providers/declarations")).status_code == 200
    assert (await root.get("/default-models")).status_code == 200


async def test_model_provider_admin_relays_crud_and_masks_secrets(
    root: httpx.AsyncClient,
) -> None:
    provider = await connect_bailian(root)
    base = f"/model-providers/{provider['id']}"
    credential = await add_credential(root, provider["id"])
    await add_model(root, provider["id"], "qwen-max")

    probed = await root.post(f"{base}/credentials/test", json={"credentialId": credential["id"]})
    assert probed.status_code == 200, probed.text
    assert probed.json()["ok"] is True
    assert_no_plaintext(probed)

    chosen = await root.put(
        "/default-models/llm", json={"providerId": provider["id"], "modelName": "qwen-max"}
    )
    assert chosen.status_code == 200, chosen.text
    assert (await root.delete(base)).status_code == 409

    listed = await root.get("/model-providers")
    assert listed.status_code == 200, listed.text
    assert_no_plaintext(listed)
    assert [one["name"] for one in listed.json()["providers"]] == ["bailian-main"]


async def test_agent_managers_read_model_options_without_model_manage(
    app: FastAPI, root: httpx.AsyncClient, migrated_pg: str
) -> None:
    provider = await connect_bailian(root)
    paused = await connect_bailian(root, name="bailian-paused")
    base = f"/model-providers/{provider['id']}"
    main = await add_credential(root, provider["id"])
    spare = await add_credential(root, provider["id"], name="备用", api_key=OTHER_KEY)
    offered = await root.post(
        f"{base}/models",
        json={
            "name": "qwen3.8-flash",
            "type": "llm",
            "api": "responses",
            "contextSize": 1048576,
            "thinking": ["none", "low", "medium", "high"],
            "nativeTools": ["web_search", "web_extractor"],
        },
    )
    assert offered.status_code == 201, offered.text
    await add_model(root, provider["id"], "ZHIPU/GLM-5.3-Flash")
    await root.patch(f"{base}/models/llm/ZHIPU/GLM-5.3-Flash", json={"enabled": False})
    await root.post(f"{base}/models", json={"name": "text-embed", "type": "embedding"})
    await root.patch(f"/model-providers/{paused['id']}", json={"enabled": False})

    async with make_client(app) as agent_manager:
        await register_and_login(agent_manager, username="amy", email="amy@example.com")
        await set_roles_in_db(migrated_pg, "amy@example.com", ["editor"])
        await set_direct_permissions_in_db(migrated_pg, "amy@example.com", ["agent:manage"])

        options = await agent_manager.get("/agents/model-options")
        assert (await agent_manager.get("/model-providers")).status_code == 403
        assert (await agent_manager.get("/model-providers/declarations")).status_code == 403

    assert options.status_code == 200, options.text
    assert_no_plaintext(options)
    assert [tool["name"] for tool in options.json()["nativeTools"]] == NATIVE_TOOLS
    assert options.json()["providers"] == [
        {
            "id": provider["id"],
            "name": "bailian-main",
            "label": "百炼",
            "models": [
                {
                    "name": "qwen3.8-flash",
                    "contextSize": 1048576,
                    "thinking": ["none", "low", "medium", "high"],
                    "nativeTools": ["web_search", "web_extractor"],
                }
            ],
            "credentials": [
                {
                    "id": spare["id"],
                    "name": "备用",
                    "fields": {"api_key": "••••wxyz", "base_url": DEFAULT_BASE_URL},
                    "isDefault": False,
                },
                {
                    "id": main["id"],
                    "name": "主账号",
                    "fields": {"api_key": "••••abcd", "base_url": DEFAULT_BASE_URL},
                    "isDefault": True,
                },
            ],
        }
    ]
