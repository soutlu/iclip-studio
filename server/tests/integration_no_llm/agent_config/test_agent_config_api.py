from __future__ import annotations

import uuid
from typing import Any

import httpx
import yaml
from fastapi import FastAPI

from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.runtime_backed import runtime_admin


def package_upload(data: bytes) -> dict[str, tuple[str, bytes, str]]:
    return {"file": ("director.yaml", data, "application/yaml")}


async def test_agent_config_permissions_plugins_and_author_names(
    app: FastAPI, client: httpx.AsyncClient, migrated_pg: str
) -> None:
    async with make_client(app) as editor, make_client(app) as admin:
        await login_as_editor(editor, migrated_pg)
        editor_calls: tuple[tuple[str, str, dict[str, Any]], ...] = (
            ("GET", "/agents", {}),
            ("GET", "/agents/plugins", {}),
            ("GET", "/agents/model-options", {}),
            ("POST", "/agents", {"json": {"id": "director", "name": "导演"}}),
            ("PUT", "/agents/order", {"json": {"ids": []}}),
            ("GET", "/agents/director", {}),
            ("PATCH", "/agents/director", {"json": {"name": "x"}}),
            (
                "PUT",
                "/agents/director/draft",
                {"json": {"config": {"schema_version": 1}, "skillIds": [], "lockVersion": 0}},
            ),
            ("POST", "/agents/director/versions", {"json": {"lockVersion": 0}}),
            ("GET", "/agents/director/versions", {}),
            ("POST", "/agents/director/archive", {}),
            ("GET", "/agents/director/export", {}),
            (
                "POST",
                "/agents/import",
                {"params": {"dryRun": "true"}, "files": package_upload(b"x")},
            ),
        )
        for method, url, kwargs in editor_calls:
            assert (await editor.request(method, url, **kwargs)).status_code == 403, (method, url)

        await register_and_login(admin, username="ada", email="ada@example.com")
        await set_roles_in_db(migrated_pg, "ada@example.com", ["admin"])
        for method, url in (
            ("GET", "/agents"),
            ("GET", "/skills"),
            ("GET", "/mcp-servers"),
            ("GET", "/model-providers"),
            ("POST", "/agents/director/previews"),
        ):
            assert (await admin.request(method, url)).status_code == 403, (method, url)

    author = await register_and_login(client, username="root", email="root@example.com")
    await set_roles_in_db(migrated_pg, "root@example.com", ["root"])

    listed = await client.get("/agents/plugins")
    assert listed.status_code == 200, listed.text
    plugins = {plugin["name"]: plugin for plugin in listed.json()["items"]}
    assert {"workspace", "iclip_studio", "video_shots"} <= set(plugins)
    workspace = plugins["workspace"]
    assert (workspace["label"], workspace["requires"]) == ("工作区文件", [])
    assert workspace["description"]
    assert workspace["parameters"]["type"] == "object"
    assert workspace["parameters"]["properties"] == {}
    assert workspace["parameters"]["additionalProperties"] is False
    assert plugins["video_shots"]["requires"] == ["workspace"]

    stranger = str(uuid.uuid4())
    async with runtime_admin(app, end_user=stranger) as direct:
        ghost = await direct.post("/agents", json={"id": "ghost-made", "name": "无主"})
        assert ghost.status_code == 201, ghost.text

    created = await client.post("/agents", json={"id": "director", "name": "导演"})
    assert created.status_code == 201, created.text
    assert (created.json()["createdBy"], created.json()["createdByName"]) == (author, "root")
    assert created.json()["draft"]["updatedByName"] == "root"

    detail = (await client.get("/agents/ghost-made")).json()
    saved = await client.put(
        "/agents/ghost-made/draft",
        json={
            "config": {"schema_version": 1, "subagents": []},
            "skillIds": [],
            "lockVersion": detail["draft"]["lockVersion"],
        },
    )
    assert saved.status_code == 200, saved.text
    edited = (await client.get("/agents/ghost-made")).json()
    assert (edited["createdBy"], edited["createdByName"]) == (stranger, None)
    assert (edited["draft"]["updatedBy"], edited["draft"]["updatedByName"]) == (author, "root")

    items = {one["id"]: one for one in (await client.get("/agents")).json()["items"]}
    assert (items["director"]["createdByName"], items["ghost-made"]["createdByName"]) == (
        "root",
        None,
    )
    versions = await client.get("/agents/director/versions")
    assert versions.status_code == 200 and versions.json() == {"items": []}

    package = yaml.safe_dump(
        {
            "format_version": "1.0.0",
            "entry": "helper",
            "agents": {"helper": {"name": "帮手", "config": {"schema_version": 1}}},
        },
        allow_unicode=True,
    ).encode()
    imported = await client.post("/agents/import", files=package_upload(package))
    assert imported.status_code == 200, imported.text
    assert (await client.get("/agents/helper")).status_code == 200


async def test_agent_category_create_update_and_clear(
    client: httpx.AsyncClient, migrated_pg: str
) -> None:
    await register_and_login(client, username="root", email="root@example.com")
    await set_roles_in_db(migrated_pg, "root@example.com", ["root"])

    created = await client.post(
        "/agents", json={"id": "crm-helper", "name": "客户助手", "category": "crm"}
    )
    assert created.status_code == 201, created.text
    assert created.json()["category"] == "crm"
    assert (await client.get("/agents/crm-helper")).json()["category"] == "crm"

    renamed = await client.patch("/agents/crm-helper", json={"name": "客户助理"})
    assert renamed.status_code == 200, renamed.text
    assert (renamed.json()["name"], renamed.json()["category"]) == ("客户助理", "crm")

    cleared = await client.patch("/agents/crm-helper", json={"category": None})
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["category"] is None
    assert (await client.get("/agents/crm-helper")).json()["category"] is None

    bad_create = await client.post(
        "/agents", json={"id": "bad-category", "name": "格式不对", "category": "CRM"}
    )
    assert bad_create.status_code == 422, bad_create.text
    assert (await client.get("/agents/bad-category")).status_code == 404
    bad_update = await client.patch("/agents/crm-helper", json={"category": "crm app"})
    assert bad_update.status_code == 422, bad_update.text
