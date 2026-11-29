from __future__ import annotations

import uuid

from iclip.common.errors import NotFound
from iclip.domains.identity.models import Principal


class FakePrincipals:
    def __init__(self, *principals: Principal) -> None:
        self._principals = {principal.user_id: principal for principal in principals}
        self.asked: list[uuid.UUID] = []

    async def __call__(self, user_id: uuid.UUID) -> Principal:
        self.asked.append(user_id)
        principal = self._principals.get(user_id)
        if principal is None:
            raise NotFound("用户不存在")
        return principal
