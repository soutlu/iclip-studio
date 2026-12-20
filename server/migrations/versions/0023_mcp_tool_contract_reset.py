"""对外 MCP 入口换了工具契约：清空 ``iclip.mcp_oauth_requests`` 与 ``iclip.mcp_oauth_tokens``。

Revision ID: 3f6c1d2b8a47
Revises: ade5e50a8537
Create Date: 2026-12-19 12:00:00.000000

工具从「建单即提交」等三个换成起草、核对、提交、查询与验收的一组，已授权的客户端须按新契约重新授权一次：
清掉进行中的授权请求与已签发的令牌，已注册的客户端（``iclip.mcp_oauth_clients``）保留，不用重新注册。

降级不恢复被清掉的记录。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "3f6c1d2b8a47"
down_revision: str | None = "ade5e50a8537"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    for table in ("mcp_oauth_tokens", "mcp_oauth_requests"):
        bind.exec_driver_sql(f"DELETE FROM iclip.{table}")


def downgrade() -> None:
    pass
