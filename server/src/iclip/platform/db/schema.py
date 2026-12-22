from __future__ import annotations

from typing import Final

DB_SCHEMA: Final = "iclip"
"""业务表所在的 schema；各模块的表定义与迁移都从这里取。"""

__all__ = ["DB_SCHEMA"]
