from __future__ import annotations

import uuid

from agent_runtime.run_deps import AgentRunDeps


def backend_user(deps: AgentRunDeps) -> uuid.UUID:
    """这次运行的用户在视频后端的 id。

    运行时的用户 id 由各应用自定，视频后端的是 UUID；不是 UUID 说明 Agent 被别的应用拿去用了，抛
    ``RuntimeError``。
    """

    try:
        return uuid.UUID(deps.user_id)
    except ValueError as exc:
        raise RuntimeError(f"用户 {deps.user_id!r} 不是视频应用的用户，不能调用视频后端。") from exc


__all__ = ["backend_user"]
