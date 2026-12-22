"""需求单记下开始制作的时刻，并取消「已撤回」状态：撤回改为回到草稿。

Revision ID: 7c1e9a4d2b63
Revises: 5b8e2d7c4a19
Create Date: 2026-12-22 08:00:00.000000

``iclip.tasks`` 新增 ``started_at``：已提交的单取最早关联的对话（不早于认领）与最早一版交付中较早的时刻，
两样都没有的为空；没有交付记录的待验收、已验收单取认领时间，没有认领时间的取更新时间。

已撤回且没开始制作的单转为草稿，标题、制作人、提交与认领时间清空，与现在的撤回一致。有交付或关联过对话的
已撤回单不自动处理：列出编号并中止升级，须先确定这些单的去向。``withdrawn_at`` 列随后删除。

降级恢复 ``withdrawn_at`` 列（为空）并删除 ``started_at``，已转为草稿的单不还原。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "7c1e9a4d2b63"
down_revision: str | None = "5b8e2d7c4a19"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("ALTER TABLE iclip.tasks ADD COLUMN started_at timestamptz")
    # LEAST 与 GREATEST 忽略 NULL
    bind.exec_driver_sql(
        "UPDATE iclip.tasks AS t SET started_at = LEAST("
        " (SELECT min(GREATEST(c.created_at, t.claimed_at)) FROM iclip.conversations AS c"
        "  WHERE c.task_id = t.id),"
        " (SELECT min(d.delivered_at) FROM iclip.task_deliveries AS d WHERE d.task_id = t.id))"
        " WHERE t.status <> 'draft'"
    )
    bind.exec_driver_sql(
        "UPDATE iclip.tasks SET started_at = COALESCE(claimed_at, updated_at)"
        " WHERE started_at IS NULL AND status IN ('delivered', 'accepted')"
    )
    undecided = (
        bind.exec_driver_sql(
            "SELECT number FROM iclip.tasks"
            " WHERE status = 'withdrawn' AND started_at IS NOT NULL ORDER BY number"
        )
        .scalars()
        .all()
    )
    if undecided:
        numbers = "、".join(f"#{number}" for number in undecided)
        raise RuntimeError(f"已撤回的需求单有交付或关联过对话，须先确定去向再升级：{numbers}")
    bind.exec_driver_sql(
        "UPDATE iclip.tasks SET status = 'draft', title = NULL, producer_user_id = NULL,"
        " submitted_at = NULL, claimed_at = NULL WHERE status = 'withdrawn'"
    )
    bind.exec_driver_sql("ALTER TABLE iclip.tasks DROP COLUMN withdrawn_at")


def downgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql("ALTER TABLE iclip.tasks ADD COLUMN withdrawn_at timestamptz")
    bind.exec_driver_sql("ALTER TABLE iclip.tasks DROP COLUMN started_at")
