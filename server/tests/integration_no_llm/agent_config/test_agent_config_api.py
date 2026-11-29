from __future__ import annotations

import uuid
from typing import Any

import httpx
import yaml
from fastapi import FastAPI

from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.runtime_backed import runtime_admin


async def login_as_root(client: httpx.AsyncClient, pg_url: str) -> None:
    await register_and_login(client, username="root", email="root@example.com")
    await set_roles_in_db(pg_url, "root@example.com", ["root"])


def package_upload(data: bytes) -> dict[str, tuple[str, bytes, str]]:
    return {"file": ("director.yaml", data, "application/yaml")}


async def test_editor_is_forbidden_everywhere(client: httpx.AsyncClient, migrated_pg: str) -> None:
    await login_as_editor(client, migrated_pg)

    calls: tuple[tuple[str, str, dict[str, Any]], ...] = (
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
        ("POST", "/agents/import", {"params": {"dryRun": "true"}, "files": package_upload(b"x")}),
    )
    for method, url, kwargs in calls:
        assert (await client.request(method, url, **kwargs)).status_code == 403, (method, url)


async def test_admin_cannot_reach_the_config_page(
    client: httpx.AsyncClient, migrated_pg: str
) -> None:
    await register_and_login(client, username="ada", email="ada@example.com")
    await set_roles_in_db(migrated_pg, "ada@example.com", ["admin"])

    for method, url in (
        ("GET", "/agents"),
        ("GET", "/skills"),
        ("GET", "/mcp-servers"),
        ("GET", "/model-providers"),
        ("POST", "/agents/director/previews"),
    ):
        assert (await client.request(method, url)).status_code == 403, (method, url)


async def test_root_lists_the_plugins_from_the_registry(
    client: httpx.AsyncClient, migrated_pg: str
) -> None:
    await login_as_root(client, migrated_pg)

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


async def test_agent_answers_name_the_people_behind_the_ids(
    app: FastAPI, client: httpx.AsyncClient, migrated_pg: str
) -> None:
    author = await register_and_login(client, username="root", email="root@example.com")
    await set_roles_in_db(migrated_pg, "root@example.com", ["root"])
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
