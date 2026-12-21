from __future__ import annotations

import uuid

import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from iclip.common.errors import NotFound
from iclip.domains.identity.infra_sql import SqlUserRepository
from iclip.domains.identity.public import ModelGroupAssignments
from tests.helpers.app import (
    OBJECT_STORE_KEYS,
    TEST_OBJECT_STORE,
    make_client,
    make_runtime_config,
)
from tests.helpers.auth import register_and_login, set_roles_in_db
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.model_groups import with_model_groups
from tests.helpers.runtime_backed import build_backed_app
from tests.helpers.tasks import drafted


async def test_root_lists_updates_protects_self_deactivates_and_rejects_unknown_grants(
    app: FastAPI, migrated_pg: str
) -> None:
    async with make_client(app) as root, make_client(app) as member:
        root_id = await register_and_login(root, username="rose", email="rose@example.com")
        await set_roles_in_db(migrated_pg, "rose@example.com", ["root"])
        member_id = await register_and_login(member, username="member", email="member@example.com")
        assert (await member.get("/users")).status_code == 403

        page = (await root.get("/users", params={"page": 1, "pageSize": 10})).json()
        assert (page["total"], page["page"], page["pageSize"]) == (2, 1, 10)
        root_row = next(u for u in page["items"] if u["id"] == root_id)
        assert (root_row["roles"], root_row["directPermissions"], root_row["isActive"]) == (
            ["root"],
            [],
            True,
        )
        assert "createdAt" in root_row

        # Role, direct permission, and unknown grant rejections
        assert (await root.patch(f"/users/{member_id}", json={"roles": ["editor"]})).json()["user"][
            "roles"
        ] == ["editor"]
        granted = (
            await root.patch(f"/users/{member_id}", json={"directPermissions": ["api_keys:issue"]})
        ).json()["user"]
        assert granted["directPermissions"] == ["api_keys:issue"]
        assert "api_keys:issue" in granted["permissions"]
        assert (
            await root.patch(f"/users/{member_id}", json={"roles": ["superadmin"]})
        ).status_code == 422
        assert (
            await root.patch(f"/users/{member_id}", json={"directPermissions": ["root:all"]})
        ).status_code == 422

        # Self protection
        for payload in (
            {"roles": ["viewer"]},
            {"directPermissions": ["agent:run"]},
            {"isActive": False},
        ):
            assert (await root.patch(f"/users/{root_id}", json=payload)).status_code == 400

        # Deactivation kills live cookie session and blocks future login
        assert (await member.get("/users/me")).status_code == 200
        assert (
            await root.patch(f"/users/{member_id}", json={"isActive": False})
        ).status_code == 200
        assert (await member.get("/users/me")).status_code == 401
        assert (
            await member.post(
                "/auth/login", data={"username": "member", "password": "password-123"}
            )
        ).status_code == 400


async def test_manager_permission_ceiling_vs_root(app: FastAPI, migrated_pg: str) -> None:
    async with (
        make_client(app) as root,
        make_client(app) as admin,
        make_client(app) as editor,
    ):
        root_id = await register_and_login(root, username="rose", email="rose@example.com")
        await set_roles_in_db(migrated_pg, "rose@example.com", ["root"])
        admin_id = await register_and_login(admin, username="ada", email="ada@example.com")
        await set_roles_in_db(migrated_pg, "ada@example.com", ["admin"])
        editor_id = await register_and_login(editor, username="mia", email="mia@example.com")
        await set_roles_in_db(migrated_pg, "mia@example.com", ["editor"])

        # Admin cannot touch higher-privilege root or grant above own permissions
        for payload in ({"isActive": False}, {"roles": ["editor"]}, {"roles": ["root"]}):
            assert (await admin.patch(f"/users/{root_id}", json=payload)).status_code == 403
        assert (
            await admin.patch(f"/users/{editor_id}", json={"roles": ["root"]})
        ).status_code == 403
        assert (
            await admin.patch(f"/users/{editor_id}", json={"directPermissions": ["agent:manage"]})
        ).status_code == 403

        # Admin edits within own permissions
        assert (await admin.patch(f"/users/{editor_id}", json={"roles": ["admin"]})).json()["user"][
            "roles"
        ] == ["admin"]
        assert (await admin.patch(f"/users/{editor_id}", json={"roles": ["editor"]})).json()[
            "user"
        ]["roles"] == ["editor"]
        assert (await admin.patch(f"/users/{editor_id}", json={"isActive": False})).json()["user"][
            "isActive"
        ] is False

        # Root manages anyone
        assert (await root.patch(f"/users/{admin_id}", json={"isActive": False})).json()["user"][
            "isActive"
        ] is False
        assert (await root.patch(f"/users/{admin_id}", json={"roles": ["editor"]})).json()["user"][
            "roles"
        ] == ["editor"]
        assert (await root.patch(f"/users/{editor_id}", json={"roles": ["root"]})).json()["user"][
            "roles"
        ] == ["root"]


async def test_requester_role_reaches_tasks_and_uploads_only(
    base_env: None, engine: AsyncEngine, pg_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    studio = build_backed_app(
        make_runtime_config(object_store=TEST_OBJECT_STORE),
        engine=engine,
        object_store=MemoryObjectStore(),
    )
    async with make_client(studio) as admin, make_client(studio) as member:
        await register_and_login(admin, username="ada", email="ada@example.com")
        await set_roles_in_db(pg_url, "ada@example.com", ["admin"])
        member_id = await register_and_login(member, username="rui", email="rui@example.com")

        assigned = await admin.patch(f"/users/{member_id}", json={"roles": ["requester"]})
        assert assigned.status_code == 200 and assigned.json()["user"]["roles"] == ["requester"]

        task_id = (await drafted(member))["id"]
        for path in (
            "/users/me",
            "/tasks",
            "/tasks/counts",
            "/tasks/filter-options",
            f"/tasks/{task_id}",
            f"/publications?taskId={task_id}",
        ):
            assert (await member.get(path)).status_code == 200, path
        signed = await member.post(
            "/uploads/sign", json={"contentType": "video/mp4", "width": 1080, "height": 1920}
        )
        assert signed.status_code == 200, signed.text

        for path in ("/conversations", "/collections", "/library/videos", "/references/videos"):
            assert (await member.get(path)).status_code == 403, path
        assert (await member.post("/conversations", json={})).status_code == 403


async def test_user_model_group_assignments_and_guards(
    base_env: None, engine: AsyncEngine, pg_url: str
) -> None:
    grouped_app = build_backed_app(
        with_model_groups(make_runtime_config(), ["mkt", "ecom"]), engine=engine
    )
    async with (
        make_client(grouped_app) as root,
        make_client(grouped_app) as admin,
        make_client(grouped_app) as member,
    ):
        await register_and_login(root, username="root", email="root@example.com")
        await set_roles_in_db(pg_url, "root@example.com", ["root"])
        await register_and_login(admin, username="admin", email="admin@example.com")
        await set_roles_in_db(pg_url, "admin@example.com", ["admin"])
        member_id = await register_and_login(member, username="member", email="member@example.com")

        # Admin cannot change groups; PATCH /users ignores modelGroup
        assert (
            await admin.put(f"/users/{member_id}/model-group", json={"modelGroup": "mkt"})
        ).status_code == 403
        assert (
            await admin.patch(f"/users/{member_id}", json={"modelGroup": "mkt"})
        ).status_code == 422

        # Root sets, refuses unknown/omitted, and clears back to default
        picked = await root.put(f"/users/{member_id}/model-group", json={"modelGroup": "ecom"})
        assert picked.status_code == 200 and picked.json()["user"]["modelGroup"] == "ecom"

        refused = await root.put(f"/users/{member_id}/model-group", json={"modelGroup": "sales"})
        assert refused.status_code == 422
        assert "sales" in refused.json()["detail"] and "mkt、ecom" in refused.json()["detail"]
        assert (await root.put(f"/users/{member_id}/model-group", json={})).status_code == 422

        listed = (await root.get("/users")).json()["items"]
        assert next(u for u in listed if u["id"] == member_id)["modelGroup"] == "ecom"

        cleared = await root.put(f"/users/{member_id}/model-group", json={"modelGroup": None})
        assert cleared.status_code == 200 and cleared.json()["user"]["modelGroup"] is None

        assert (
            await root.put(
                "/users/00000000-0000-0000-0000-000000000000/model-group",
                json={"modelGroup": "mkt"},
            )
        ).status_code == 404

    with pytest.raises(NotFound):
        await ModelGroupAssignments(
            SqlUserRepository(async_sessionmaker(engine, expire_on_commit=False)), ("mkt", "ecom")
        ).group_of(uuid.uuid4())
