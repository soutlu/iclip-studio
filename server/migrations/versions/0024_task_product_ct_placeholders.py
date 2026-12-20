"""需求单商品的 CT 编码按读商品库的规则整理：占位值改为没有 CT，有效编码去掉首尾空白。

Revision ID: 9d3a6e1f4c28
Revises: 3f6c1d2b8a47
Create Date: 2026-12-19 18:00:00.000000

商品库用空、``EMPTY`` 或 ``/`` 表示没有 CT，读商品库时已按没有 CT 处理并去掉编码首尾空白；这里对
``iclip.task_products`` 此前存下的数据做同样处理：编码去掉首尾空白后是占位值的行，``ct_code``、``ct_name``
置空；其余带首尾空白的编码去掉空白，名称保留。

降级不恢复：占位值与首尾空白都不含信息。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "9d3a6e1f4c28"
down_revision: str | None = "3f6c1d2b8a47"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# 与 Python 的 str.strip() 一致，去掉的是全部首尾空白字符而不只是空格。
_TRIMMED = "regexp_replace(ct_code, '^\\s+|\\s+$', '', 'g')"


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql(
        "UPDATE iclip.task_products SET ct_code = NULL, ct_name = NULL"
        f" WHERE {_TRIMMED} IN ('', 'EMPTY', '/')"
    )
    bind.exec_driver_sql(
        f"UPDATE iclip.task_products SET ct_code = {_TRIMMED} WHERE ct_code <> {_TRIMMED}"
    )


def downgrade() -> None:
    pass
