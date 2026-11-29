from __future__ import annotations

import json

import httpx
import pytest

from iclip.domains.identity.pms import PmsUnavailable, PmsUserClient
from iclip.domains.identity.sso import SsoUnavailable, SsoVerifier


def _verifier(transport: httpx.MockTransport) -> SsoVerifier:
    return SsoVerifier(
        base_url="https://sso.test",
        app_name="iclip",
        redirect_url="https://app.test/auth/sso/landing",
        transport=transport,
    )


def _json(payload: object) -> httpx.MockTransport:
    return httpx.MockTransport(lambda _req: httpx.Response(200, json=payload))


@pytest.mark.parametrize(
    "session",
    [
        pytest.param({"unionId": "u-1"}, id="missing-inner-user-id"),
        pytest.param({"innerUserId": 0, "unionId": "u-1"}, id="zero-inner-user-id"),
        pytest.param({"innerUserId": True, "unionId": "u-1"}, id="bool-inner-user-id"),
        pytest.param({"innerUserId": 7, "unionId": "  "}, id="blank-union-id"),
    ],
)
async def test_verify_rejects_malformed_user_session(session: dict[str, object]) -> None:
    with pytest.raises(SsoUnavailable):
        await _verifier(_json({"result": "OK", "userSession": session})).verify("t")


async def test_verify_network_error_maps_to_unavailable() -> None:
    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=request)

    with pytest.raises(SsoUnavailable):
        await _verifier(httpx.MockTransport(down)).verify("t")


async def test_pms_sends_authorization_header() -> None:
    seen: list[tuple[str, str]] = []

    def capture(req: httpx.Request) -> httpx.Response:
        seen.append((req.headers.get("Authorization", ""), req.url.path))
        return httpx.Response(200, text=json.dumps({"success": True, "data": {}}))

    await PmsUserClient(
        base_url="https://pms.test", transport=httpx.MockTransport(capture)
    ).get_user(inner_user_id=42, authorization="sso-jwt")
    assert seen == [("sso-jwt", "/pms-console/user/selectUserById/42")]


async def test_pms_rejects_malformed_depts() -> None:
    with pytest.raises(PmsUnavailable):
        await PmsUserClient(
            base_url="https://pms.test",
            transport=_json({"success": True, "data": {"depts": ["oops"]}}),
        ).get_user(inner_user_id=1, authorization="jwt")
