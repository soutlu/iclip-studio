from __future__ import annotations

import pytest

from iclip.common.errors import ValidationFailed
from iclip.domains.identity.acting import is_placeholder_account, placeholder_email
from iclip.domains.identity.service import validate_api_key_token
from iclip.domains.identity.sso import sso_placeholder_email


@pytest.mark.parametrize(
    "token",
    ["a" * 31, "has spaces in it but is long enough to pass", "a" * 31 + "!"],
)
def test_custom_token_is_rejected_when_too_short_or_not_url_safe(token: str) -> None:
    with pytest.raises(ValidationFailed):
        validate_api_key_token(token)


def test_placeholder_account_is_recognized_only_by_its_own_name() -> None:
    assert is_placeholder_account("Sara.Hong", placeholder_email("Sara.Hong"))
    assert not is_placeholder_account("Sara.Hong", "sara.hong@example.com")
    assert not is_placeholder_account("Sara.Hong", sso_placeholder_email("u-7"))
    assert not is_placeholder_account("sara.hong", placeholder_email("Sara.Hong"))
    assert not is_placeholder_account("Rudy", placeholder_email("Sara.Hong"))
