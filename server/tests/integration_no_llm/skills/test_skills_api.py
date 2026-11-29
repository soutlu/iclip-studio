from __future__ import annotations

import io
import uuid
import zipfile
from typing import Any

import httpx
from fastapi import FastAPI

from tests.helpers.app import make_client
from tests.helpers.auth import (
    login_as_editor,
    register_and_login,
    set_display_name_in_db,
    set_roles_in_db,
)
from tests.helpers.runtime_backed import runtime_admin

SKILL_MD = "---\nname: pdf-tools\ndescription: 处理 PDF\n---\n\n# PDF 工具\n"


def zip_upload(data: bytes) -> dict[str, tuple[str, bytes, str]]:
    return {"file": ("pdf-tools.zip", data, "application/zip")}


async def test_skills_permissions_archive_round_trip_and_author_names(
    app: FastAPI, client: httpx.AsyncClient, migrated_pg: str
) -> None:
    async with make_client(app) as editor:
        await login_as_editor(editor, migrated_pg)
        some = "00000000-0000-0000-0000-000000000001"
        calls: tuple[tuple[str, str, dict[str, Any]], ...] = (
            ("GET", "/skills", {}),
            ("POST", "/skills", {"json": {"name": "a", "displayName": "A", "description": "d"}}),
            ("GET", f"/skills/{some}", {}),
            (
                "PUT",
                f"/skills/{some}/draft/files/references/a.md",
                {"json": {"content": "x", "baseHash": None}},
            ),
            (
                "POST",
                f"/skills/{some}/draft/files/rename",
                {"json": {"from": "references/a.md", "to": "references/b.md", "baseHash": "x"}},
            ),
            ("POST", f"/skills/{some}/versions", {"json": {}}),
            ("GET", f"/skills/{some}/export", {}),
            ("POST", "/skills/import", {"params": {"dryRun": "true"}, "files": zip_upload(b"x")}),
        )
        for method, url, kwargs in calls:
            assert (await editor.request(method, url, **kwargs)).status_code == 403, (method, url)

    author = await register_and_login(client, username="root", email="root@example.com")
    await set_roles_in_db(migrated_pg, "root@example.com", ["root"])
    await set_display_name_in_db(migrated_pg, "root@example.com", "管理员")

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("SKILL.md", SKILL_MD)
        archive.writestr("references/a.md", "a")
    imported = await client.post(
        "/skills/import", params={"dryRun": "false"}, files=zip_upload(buffer.getvalue())
    )
    assert imported.status_code == 200, imported.text
    skill_id = imported.json()["skillId"]
    assert (
        await client.post(f"/skills/{skill_id}/versions", json={"note": "v1"})
    ).status_code == 201
    exported = await client.get(f"/skills/{skill_id}/export")
    assert exported.status_code == 200
    assert exported.headers["content-type"] == "application/zip"
    assert "pdf-tools-v1.zip" in exported.headers["content-disposition"]
    with zipfile.ZipFile(io.BytesIO(exported.content)) as archive:
        assert sorted(archive.namelist()) == ["pdf-tools/SKILL.md", "pdf-tools/references/a.md"]

    created = await client.post(
        "/skills", json={"name": "doc-tools", "displayName": "文档工具", "description": "处理文档"}
    )
    base = f"/skills/{created.json()['id']}"
    published = await client.post(f"{base}/versions", json={})
    version_id = published.json()["id"]
    stranger = str(uuid.uuid4())
    async with runtime_admin(app, end_user=stranger) as direct:
        ghost = await direct.post(
            "/skills", json={"name": "ghost-made", "displayName": "无主", "description": "x"}
        )
        assert ghost.status_code == 201, ghost.text

    assert (created.json()["createdBy"], created.json()["createdByName"]) == (author, "管理员")
    assert published.json()["createdByName"] == "管理员"
    listed = {one["name"]: one for one in (await client.get("/skills")).json()["items"]}
    assert (listed["doc-tools"]["createdByName"], listed["ghost-made"]["createdBy"]) == (
        "管理员",
        stranger,
    )
    assert listed["ghost-made"]["createdByName"] is None
    versions = (await client.get(f"{base}/versions")).json()["items"]
    assert [one["createdByName"] for one in versions] == ["管理员"]
    version = (await client.get(f"{base}/versions/{version_id}")).json()
    assert version["createdByName"] == "管理员"
    assert (await client.get(f"/skills/{ghost.json()['id']}")).json()["createdByName"] is None
