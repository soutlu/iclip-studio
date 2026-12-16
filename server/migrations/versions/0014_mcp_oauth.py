"""对外 MCP 入口的授权数据：新表 ``iclip.mcp_oauth_clients``、``iclip.mcp_oauth_requests``、``iclip.mcp_oauth_tokens``。

Revision ID: e9baf7070575
Revises: 7c2e5a9f1b38
Create Date: 2026-12-16 12:00:00.000000

客户端存自助注册时的完整注册信息；授权请求在同意前只有参数，同意后写上用户与授权码哈希，换成令牌时删除；
令牌只存哈希，同一次授权签出的访问令牌与刷新令牌共用 ``grant_id``，刷新时成对作废。表上不设外键与取值
约束，规则只在应用层校验。

升级只建表。降级删表，已注册的客户端与已签发的令牌全部失效。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "e9baf7070575"
down_revision: str | None = "7c2e5a9f1b38"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CREATE = (
    """
CREATE TABLE iclip.mcp_oauth_clients (
    client_id  text PRIMARY KEY,
    info       jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
)
""",
    """
CREATE TABLE iclip.mcp_oauth_requests (
    id         text PRIMARY KEY,
    client_id  text NOT NULL,
    params     jsonb NOT NULL,
    user_id    uuid,
    code_hash  text,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
)
""",
    "CREATE UNIQUE INDEX ix_mcp_oauth_requests_code ON iclip.mcp_oauth_requests (code_hash)"
    " WHERE code_hash IS NOT NULL",
    """
CREATE TABLE iclip.mcp_oauth_tokens (
    token_hash text PRIMARY KEY,
    kind       text NOT NULL,
    client_id  text NOT NULL,
    user_id    uuid NOT NULL,
    scope      text NOT NULL,
    resource   text NOT NULL,
    expires_at timestamptz NOT NULL,
    grant_id   uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
)
""",
    "CREATE INDEX ix_mcp_oauth_tokens_grant ON iclip.mcp_oauth_tokens (grant_id)",
)


def upgrade() -> None:
    bind = op.get_bind()
    for statement in _CREATE:
        bind.exec_driver_sql(statement)


def downgrade() -> None:
    bind = op.get_bind()
    for table in ("mcp_oauth_tokens", "mcp_oauth_requests", "mcp_oauth_clients"):
        bind.exec_driver_sql(f"DROP TABLE iclip.{table}")
