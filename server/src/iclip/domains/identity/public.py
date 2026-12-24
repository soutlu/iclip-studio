from __future__ import annotations

from iclip.domains.identity.acting import ActAs
from iclip.domains.identity.middleware import (
    origin_allowed,
    require_authenticated,
    require_permission,
    sent_by_program,
    websocket_principal,
)
from iclip.domains.identity.model_groups import ModelGroupAssignments, ModelGroupOf
from iclip.domains.identity.models import Principal, UserAccount, UserProfile
from iclip.domains.identity.rbac import (
    ACT_AS_PERMISSION,
    AGENT_MANAGE_PERMISSION,
    MANAGE_PERMISSION,
    PERMISSIONS,
    PUBLISH_PERMISSION,
    ROLES,
    effective_permissions,
)
from iclip.domains.identity.service import hash_api_key_token
from iclip.domains.identity.user_name import resolve_user_name
from iclip.domains.identity.visibility import visible_owner, visible_owner_incl_act_as

__all__ = [
    "ACT_AS_PERMISSION",
    "AGENT_MANAGE_PERMISSION",
    "MANAGE_PERMISSION",
    "PERMISSIONS",
    "PUBLISH_PERMISSION",
    "ROLES",
    "ActAs",
    "ModelGroupAssignments",
    "ModelGroupOf",
    "Principal",
    "UserAccount",
    "UserProfile",
    "effective_permissions",
    "hash_api_key_token",
    "origin_allowed",
    "require_authenticated",
    "require_permission",
    "resolve_user_name",
    "sent_by_program",
    "visible_owner",
    "visible_owner_incl_act_as",
    "websocket_principal",
]
