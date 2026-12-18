"""对话里每轮回复的反馈：新表 ``iclip.conversation_feedback``。

Revision ID: ade5e50a8537
Revises: 72f0b72021af
Create Date: 2026-12-17 23:30:00.000000

同一对话的同一触发消息（``prompt_id``，重新生成会换新编号）最多一条反馈，再提交覆盖原来的内容；``turn`` 是第几轮，
只用于展示。对话与用户属另一个模块，不设外键；``tags`` 的取值只在应用层校验，不设 CHECK 约束。

升级只建表。降级删表，反馈记录丢失。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "ade5e50a8537"
down_revision: str | None = "72f0b72021af"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CREATE = (
    """
CREATE TABLE iclip.conversation_feedback (
    id               uuid PRIMARY KEY,
    conversation_id  uuid NOT NULL,
    prompt_id        text NOT NULL,
    turn             integer NOT NULL,
    user_id          uuid NOT NULL,
    tags             jsonb NOT NULL,
    comment          text,
    error            text,
    created_at       timestamptz NOT NULL,
    updated_at       timestamptz NOT NULL
)
""",
    "CREATE UNIQUE INDEX ix_conversation_feedback_prompt "
    "ON iclip.conversation_feedback (conversation_id, prompt_id)",
)


def upgrade() -> None:
    bind = op.get_bind()
    for statement in _CREATE:
        bind.exec_driver_sql(statement)


def downgrade() -> None:
    op.get_bind().exec_driver_sql("DROP TABLE iclip.conversation_feedback")
