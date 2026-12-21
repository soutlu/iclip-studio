from __future__ import annotations

import uuid

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text

from tests.helpers.app import make_client
from tests.helpers.auth import register_and_login, set_roles_in_db
from tests.helpers.model_groups import set_model_group_in_db
from tests.helpers.pg import connected

PMS_OK = {
    "success": True,
    "data": {
        "city": "新加坡",
        "jobTitle": "策划",
        "depts": [
            {
                "id": 1,
                "uid": "d1",
                "name": "市场部",
                "parentId": None,
                "parentUid": "",
                "leaderUserId": None,
                "leaderUserUid": "",
                "source": "pms",
                "type": "dept",
                "order": 1,
            }
        ],
    },
}

SESSIONS = {
    "j1": {
        "innerUserId": 42,
        "unionId": "u-42",
        "name": "Logan W",
        "email": "logan@corp.test",
        "avatarUrl": "https://a/1.png",
    },
    "j2": {
        "innerUserId": 42,
        "unionId": "u-42",
        "name": "Logan W",
        "email": "logan@corp.test",
        "avatarUrl": "https://a/1.png",
    },
    "j-dup": {
        "innerUserId": 43,
        "unionId": "u-43",
        "name": "Logan W",
        "email": "logan2@corp.test",
        "avatarUrl": "",
    },
    "j-bind": {
        "innerUserId": 44,
        "unionId": "u-44",
        "name": "Existing User",
        "email": "existing@example.com",
        "avatarUrl": "https://a/1.png",
    },
    "j-pms-fail": {
        "innerUserId": 99,
        "unionId": "u-99",
        "name": "Fail PMS",
        "email": "pmsfail@corp.test",
        "avatarUrl": "",
    },
}


@pytest.fixture
def sso_transport() -> httpx.MockTransport:
    def verify(request: httpx.Request) -> httpx.Response:
        jwt = request.url.params["jwt"]
        if jwt == "bad":
            return httpx.Response(200, json={"result": "EXPIRED"})
        return httpx.Response(200, json={"result": "OK", "userSession": SESSIONS[jwt]})

    return httpx.MockTransport(verify)


@pytest.fixture
def pms_transport() -> httpx.MockTransport | None:
    def fetch(request: httpx.Request) -> httpx.Response:
        if "99" in str(request.url):
            return httpx.Response(200, json={"success": False, "responseDesc": "boom"})
        return httpx.Response(200, json=PMS_OK)

    return httpx.MockTransport(fetch)


async def test_sso_authorize_login_reuse_binding_duplicate_name_and_failures(
    sso_app: FastAPI, migrated_pg: str
) -> None:
    async with make_client(sso_app) as client:
        auth = await client.get("/auth/sso/authorize")
        assert auth.status_code == 200
        url = auth.json()["authorization_url"]
        assert url.startswith("https://sso.test/sso/issue/jwt?") and "_fromApp=iclip" in url

        # First login creates a requester account with PMS profile
        cb1 = await client.get("/auth/sso/callback", params={"jwt": "j1"})
        assert cb1.status_code == 204
        assert cb1.headers.get("set-cookie", "").startswith("iclip_session=")
        user = (await client.get("/users/me")).json()["user"]
        assert (user["roles"], user["modelGroup"], user["username"], user["email"]) == (
            ["requester"],
            None,
            "Logan W",
            "logan@corp.test",
        )
        assert (user["city"], user["jobTitle"], [d["name"] for d in user["departments"]]) == (
            "新加坡",
            "策划",
            ["市场部"],
        )

        # Second login reuses account & preserves roles and model_group
        await set_roles_in_db(migrated_pg, "logan@corp.test", ["root", "editor"])
        await set_model_group_in_db(migrated_pg, user["id"], "mkt")

    async with make_client(sso_app) as again:
        assert (await again.get("/auth/sso/callback", params={"jwt": "j2"})).status_code == 204
        reused = (await again.get("/users/me")).json()["user"]
        assert (reused["roles"], reused["modelGroup"]) == (["root", "editor"], "mkt")

    # Second account with same display name gets username=None
    async with make_client(sso_app) as dup:
        assert (await dup.get("/auth/sso/callback", params={"jwt": "j-dup"})).status_code == 204
        dup_user = (await dup.get("/users/me")).json()["user"]
        assert (dup_user["email"], dup_user["username"]) == ("logan2@corp.test", None)

    # Binding to existing local account keeps existing roles
    async with make_client(sso_app) as local:
        await register_and_login(local, username="existing", email="existing@example.com")
    await set_roles_in_db(migrated_pg, "existing@example.com", ["root"])
    async with make_client(sso_app) as bound:
        assert (await bound.get("/auth/sso/callback", params={"jwt": "j-bind"})).status_code == 204
        b_user = (await bound.get("/users/me")).json()["user"]
        assert (b_user["roles"], b_user["city"], b_user["username"]) == (
            ["root"],
            "新加坡",
            "existing",
        )

    # Invalid SSO session -> 401; PMS failure -> 502; neither sets cookie
    async with make_client(sso_app) as failing:
        bad = await failing.get("/auth/sso/callback", params={"jwt": "bad"})
        assert bad.status_code == 401 and "set-cookie" not in bad.headers
        pms_err = await failing.get("/auth/sso/callback", params={"jwt": "j-pms-fail"})
        assert pms_err.status_code == 502 and "set-cookie" not in pms_err.headers
        assert (await failing.get("/users/me")).status_code == 401


class TestConfiguredOAuthNameAndRootBootstrap:
    @pytest.fixture
    def sso_oauth_name(self) -> str | None:
        return "legacy_sso"

    @pytest.fixture
    def root_email(self) -> str | None:
        return "LOGAN2@corp.test"

    async def test_configured_oauth_name_and_root_email_bootstrap(
        self, sso_app: FastAPI, migrated_pg: str
    ) -> None:
        async with make_client(sso_app) as client:
            user_id = await register_and_login(client, username="old", email="old@example.com")
        async with connected(migrated_pg) as conn:
            await conn.execute(
                text(
                    "INSERT INTO iclip.oauth_accounts"
                    " (id, user_id, oauth_name, access_token, account_id, account_email)"
                    " VALUES (:id, :user_id, :oauth_name, 'old-jwt', :account_id, :email)"
                ),
                {
                    "id": uuid.uuid4(),
                    "user_id": uuid.UUID(user_id),
                    "oauth_name": "legacy_sso",
                    "account_id": "u-42",
                    "email": "old@example.com",
                },
            )

        async with make_client(sso_app) as linked:
            assert (await linked.get("/auth/sso/callback", params={"jwt": "j1"})).status_code == 204
            me = (await linked.get("/users/me")).json()["user"]
            assert (me["id"], me["email"]) == (user_id, "old@example.com")

        async with make_client(sso_app) as root_boot:
            assert (
                await root_boot.get("/auth/sso/callback", params={"jwt": "j-dup"})
            ).status_code == 204
            boot = (await root_boot.get("/users/me")).json()["user"]
            assert set(boot["roles"]) == {"requester", "root"}
            assert "api_keys:issue" in boot["permissions"]
