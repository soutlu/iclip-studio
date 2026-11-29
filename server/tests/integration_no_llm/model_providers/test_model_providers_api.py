from __future__ import annotations

import json
from typing import Any

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.helpers.app import make_client, make_runtime_config
from tests.helpers.auth import (
    login_as_editor,
    register_and_login,
    set_direct_permissions_in_db,
    set_roles_in_db,
)
from tests.helpers.model_groups import with_model_groups
from tests.helpers.model_providers import (
    BAD_KEY,
    GOOD_KEY,
    OTHER_KEY,
    KeyCheckingProbe,
    add_credential,
    connect_bailian,
)
from tests.helpers.runtime_backed import build_backed_app
from tests.helpers.runtime_service import add_model

SECRETS = (GOOD_KEY, OTHER_KEY, BAD_KEY)
DEFAULT_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1"
NATIVE_TOOLS = ["web_search", "web_extractor", "image_search", "deepseek_web_search"]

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


def assert_no_plaintext(response: httpx.Response) -> None:
    for secret in SECRETS:
        assert secret not in response.text


async def test_model_provider_admin_permissions_crud_masking_and_agent_options(
    app: FastAPI, migrated_pg: str
) -> None:
    async with make_client(app) as root:
        await register_and_login(root, username="root", email="root@example.com")
        await set_roles_in_db(migrated_pg, "root@example.com", ["root"])

        provider = await connect_bailian(root)
        paused = await connect_bailian(root, name="bailian-paused")
        base = f"/model-providers/{provider['id']}"
        main = await add_credential(root, provider["id"])
        spare = await add_credential(root, provider["id"], name="备用", api_key=OTHER_KEY)

        # Plain editor gets 403 on every model-provider endpoint
        async with make_client(app) as editor:
            await login_as_editor(editor, migrated_pg)
            for method, template, body in ENDPOINTS:
                path = template.format(pid=provider["id"], cid=main["id"])
                payload = (
                    json.loads(json.dumps(body).replace("{pid}", provider["id"]))
                    if body is not None
                    else None
                )
                assert (await editor.request(method, path, json=payload)).status_code == 403

        assert (await root.get("/model-providers/declarations")).status_code == 200
        assert (await root.get("/default-models")).status_code == 200

        # Register models, probe credential, set default model, block deleting default provider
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
        assert offered.status_code == 201
        await add_model(root, provider["id"], "ZHIPU/GLM-5.3-Flash")
        await root.patch(f"{base}/models/llm/ZHIPU/GLM-5.3-Flash", json={"enabled": False})
        await root.post(f"{base}/models", json={"name": "text-embed", "type": "embedding"})
        await root.patch(f"/model-providers/{paused['id']}", json={"enabled": False})

        probed = await root.post(f"{base}/credentials/test", json={"credentialId": main["id"]})
        assert probed.status_code == 200 and probed.json()["ok"] is True
        assert_no_plaintext(probed)

        chosen = await root.put(
            "/default-models/llm",
            json={"providerId": provider["id"], "modelName": "qwen3.8-flash"},
        )
        assert chosen.status_code == 200
        assert (await root.delete(base)).status_code == 409

        listed = await root.get("/model-providers")
        assert listed.status_code == 200
        assert_no_plaintext(listed)

        # Agent manager reads filtered model options without model:manage
        async with make_client(app) as agent_manager:
            await register_and_login(agent_manager, username="amy", email="amy@example.com")
            await set_roles_in_db(migrated_pg, "amy@example.com", ["editor"])
            await set_direct_permissions_in_db(migrated_pg, "amy@example.com", ["agent:manage"])
            options = await agent_manager.get("/agents/model-options")
            assert (await agent_manager.get("/model-providers")).status_code == 403
            assert (await agent_manager.get("/model-providers/declarations")).status_code == 403

        assert options.status_code == 200
        assert_no_plaintext(options)
        assert [t["name"] for t in options.json()["nativeTools"]] == NATIVE_TOOLS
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


async def test_credential_model_groups_lifecycle_and_validation(
    base_env: None, engine: AsyncEngine, migrated_pg: str
) -> None:
    grouped_app = build_backed_app(
        with_model_groups(make_runtime_config(), ["mkt", "ecom"]),
        engine=engine,
        credential_probe=KeyCheckingProbe({GOOD_KEY}),
    )
    async with make_client(grouped_app) as root:
        await register_and_login(root, username="root", email="root@example.com")
        await set_roles_in_db(migrated_pg, "root@example.com", ["root"])

        assert (await root.get("/model-providers/groups")).json() == {"groups": ["mkt", "ecom"]}
        provider = await connect_bailian(root)
        base = f"/model-providers/{provider['id']}/credentials"

        default_cred = await root.post(
            base, json={"name": "主账号", "fields": {"api_key": GOOD_KEY}}
        )
        assert default_cred.status_code == 201 and default_cred.json()["modelGroup"] is None

        created = await root.post(
            base, json={"name": "市场部", "fields": {"api_key": GOOD_KEY}, "modelGroup": "mkt"}
        )
        assert created.status_code == 201 and created.json()["modelGroup"] == "mkt"
        path = f"{base}/{created.json()['id']}"

        # Unknown group refused on create and update
        for refused in (
            await root.post(
                base,
                json={"name": "销售部", "fields": {"api_key": GOOD_KEY}, "modelGroup": "sales"},
            ),
            await root.patch(path, json={"modelGroup": "sales"}),
        ):
            assert refused.status_code == 422 and "sales" in refused.json()["detail"]

        # Omitting modelGroup preserves it; changing & clearing work
        assert (await root.patch(path, json={"name": "市场一部"})).json()["modelGroup"] == "mkt"
        assert (await root.patch(path, json={"modelGroup": "ecom"})).status_code == 200
        assert (await root.patch(path, json={"modelGroup": None})).status_code == 200
        providers = (await root.get("/model-providers")).json()["providers"]
        creds = next(p for p in providers if p["id"] == provider["id"])["credentials"]
        assert {c["name"]: c["modelGroup"] for c in creds} == {"主账号": None, "市场一部": None}
