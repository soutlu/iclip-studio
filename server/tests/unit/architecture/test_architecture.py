from __future__ import annotations

import ast
import importlib
import re
from pathlib import Path

from sqlalchemy import MetaData

SRC = Path(__file__).resolve().parents[3] / "src" / "iclip"

FRAMEWORK_FENCES: dict[tuple[str, ...], tuple[str, ...]] = {
    ("pydantic_ai",): (),
    ("pydantic_ai_harness",): (),
    ("fastapi", "starlette"): (
        "app/",
        "domains/identity/api.py",
        "domains/agents/transcript_api.py",
        "domains/conversations/api.py",
        "domains/generation/api.py",
        "domains/inspirations/api.py",
        "domains/products/api.py",
        "domains/collections/api.py",
        "domains/tasks/api.py",
        "domains/publishing/api.py",
        "domains/audit/api.py",
        "domains/library/api.py",
        "domains/references/api.py",
        "domains/tagging/api.py",
        "domains/skills/api.py",
        "domains/tracking/api.py",
        "domains/feedback/api.py",
        "domains/uploads/api.py",
        "domains/model_providers/api.py",
        "domains/mcp_servers/api.py",
        "domains/mcp_endpoint/api.py",
        "domains/mcp_endpoint/module.py",
        "domains/agent_config/api.py",
        "platform/runtime_admin.py",
        "domains/identity/middleware.py",
        "domains/identity/accounts.py",
        "main.py",
    ),
    ("sqlalchemy",): (
        "platform/db/",
        "app/",
        "domains/products/catalog_pg.py",
        "domains/audit/reports_pg.py",
        "domains/library/reports_pg.py",
    ),
    ("fastapi_users", "fastapi_users_db_sqlalchemy"): ("domains/identity/",),
    ("openai",): (),
    ("oss2",): ("platform/object_store/oss.py",),
    ("PIL",): ("platform/shot_media/board.py", "platform/media/image.py"),
    ("procrastinate",): (
        "platform/queue_workers.py",
        "domains/generation/queue.py",
        "domains/generation/module.py",
        "domains/references/queue.py",
        "domains/references/module.py",
        "domains/tagging/queue.py",
        "domains/tagging/module.py",
        "domains/publishing/queue.py",
        "domains/publishing/module.py",
        "domains/tasks/queue.py",
        "domains/tasks/module.py",
        "domains/feedback/queue.py",
        "domains/feedback/module.py",
        "app/",
    ),
}
_SQLALCHEMY_MODULE_FILE = "infra_sql.py"
_SQLALCHEMY_MODULE_PREFIXES = ("domains/",)


def _python_files() -> list[Path]:
    return sorted(SRC.rglob("*.py"))


def _imported_top_levels(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            found.add(node.module.split(".")[0])
    return found


def _rel(path: Path) -> str:
    return path.relative_to(SRC).as_posix()


def test_framework_fences() -> None:
    violations: list[str] = []
    for path in _python_files():
        rel = _rel(path)
        imports = _imported_top_levels(path)
        for frameworks, allowed in FRAMEWORK_FENCES.items():
            hit = imports & set(frameworks)
            if not hit:
                continue
            if (
                frameworks == ("sqlalchemy",)
                and rel.startswith(_SQLALCHEMY_MODULE_PREFIXES)
                and path.name == _SQLALCHEMY_MODULE_FILE
            ):
                continue
            if not any(rel == prefix or rel.startswith(prefix) for prefix in allowed):
                violations.append(f"{rel}: 越界 import {sorted(hit)}")
    assert not violations, "框架围栏违规:\n" + "\n".join(violations)


def test_cross_module_imports_only_public() -> None:

    violations: list[str] = []
    domains = [p.name for p in (SRC / "domains").iterdir() if p.is_dir()]
    for path in (SRC / "domains").rglob("*.py"):
        rel = _rel(path)
        own = rel.split("/")[1]
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.ImportFrom) or not node.module:
                continue
            parts = node.module.split(".")
            if parts[:2] == ["iclip", "domains"] and len(parts) >= 3:
                target = parts[2]
                if target in domains and target != own and (len(parts) < 4 or parts[3] != "public"):
                    violations.append(f"{rel}: 绕过 public 引 {node.module}")
    assert not violations, (
        "跨业务域只能导入对方的 domains.<域>.public，跨模块协作经 app/ 组合根适配:\n"
        + "\n".join(violations)
    )


def test_models_and_commands_are_pure() -> None:

    import sys

    stdlib = set(sys.stdlib_module_names)
    violations: list[str] = []
    for name in ("models.py", "commands.py"):
        for path in (SRC / "domains").rglob(name):
            for top in _imported_top_levels(path):
                if top not in stdlib and top != "iclip":
                    violations.append(f"{_rel(path)}: 第三方 {top}")
            tree = ast.parse(path.read_text(encoding="utf-8"))
            for node in ast.walk(tree):
                if (
                    isinstance(node, ast.ImportFrom)
                    and node.module
                    and node.module.startswith("iclip.")
                    and not node.module.startswith("iclip.common")
                    and not node.module.startswith(f"iclip.domains.{path.parent.name}")
                ):
                    violations.append(f"{_rel(path)}: {node.module}")
    assert not violations, (
        "领域 models.py / commands.py 只放纯数据结构（仅限标准库、iclip.common 与本域模块）:\n"
        + "\n".join(violations)
    )


def test_no_silent_exception_fallbacks() -> None:

    violations: list[str] = []
    for path in _python_files():
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.ExceptHandler):
                continue
            if node.type is None:
                violations.append(f"{_rel(path)}:{node.lineno} 裸 except")
            elif len(node.body) == 1 and isinstance(node.body[0], ast.Pass):
                violations.append(f"{_rel(path)}:{node.lineno} except: pass")
    assert not violations, (
        "禁止裸 except 或 except: pass 静默吞错，请捕获具体异常并处理或记日志:\n"
        + "\n".join(violations)
    )


SERVER = SRC.parents[1]


def test_the_server_never_imports_the_runtime() -> None:
    violations: list[str] = []
    for folder in ("src", "scripts", "migrations"):
        for path in sorted((SERVER / folder).rglob("*.py")):
            if "agent_runtime" in _imported_top_levels(path):
                violations.append(path.relative_to(SERVER).as_posix())
    assert not violations, "后端引用了运行时的代码:\n" + "\n".join(violations)


RUNTIME_SCHEMA = "agent_runtime"


def _code_strings(tree: ast.AST) -> list[ast.Constant]:
    docstrings = {
        id(node.value)
        for node in ast.walk(tree)
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant)
    }
    return [
        node
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant)
        and isinstance(node.value, str)
        and id(node) not in docstrings
    ]


def test_the_server_never_names_runtime_tables() -> None:
    violations: list[str] = []
    for path in _python_files():
        rel = _rel(path)
        for node in _code_strings(ast.parse(path.read_text(encoding="utf-8"))):
            value = str(node.value)
            if value == RUNTIME_SCHEMA or f"{RUNTIME_SCHEMA}." in value:
                violations.append(f"{rel}:{node.lineno} {value.strip()[:80]!r}")
    assert not violations, "后端写了运行时 schema 的表:\n" + "\n".join(violations)


def test_config_only_consumed_by_app() -> None:

    violations: list[str] = []
    for path in (SRC / "domains").rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.ImportFrom)
                and node.module
                and node.module.startswith("iclip.config")
            ):
                violations.append(_rel(path))
    assert not violations, (
        "业务域不直接导入 iclip.config，所需配置由 app/ 组合根解析后注入:\n" + "\n".join(violations)
    )


_LOG_METHODS = frozenset({"debug", "info", "warning", "error", "exception", "critical"})
_HAS_CJK = re.compile(r"[\u4e00-\u9fff]")
_ENV_ALLOWED_PREFIXES = ("main.py", "asgi.py", "config/")


def test_structlog_events_are_static_chinese_strings() -> None:
    violations: list[str] = []
    for path in _python_files():
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
                continue
            if node.func.attr not in _LOG_METHODS:
                continue
            target = node.func.value
            if not (isinstance(target, ast.Name) and "log" in target.id.lower()):
                continue
            if len(node.args) != 1:
                violations.append(
                    f"{_rel(path)}:{node.lineno} 日志事件只传一个静态中文短句，动态变量用关键字参数"
                )
                continue
            first = node.args[0]
            if not (
                isinstance(first, ast.Constant)
                and isinstance(first.value, str)
                and _HAS_CJK.search(first.value)
            ):
                violations.append(
                    f"{_rel(path)}:{node.lineno} 日志事件必须为固定中文字符串字面量，禁止 f-string 或拼接"
                )
    assert not violations, "结构化日志规范违规:\n" + "\n".join(violations)


def test_env_only_read_in_config_and_entrypoints() -> None:
    violations: list[str] = []
    for path in _python_files():
        rel = _rel(path)
        if any(rel == prefix or rel.startswith(prefix) for prefix in _ENV_ALLOWED_PREFIXES):
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.Attribute)
                and isinstance(node.value, ast.Name)
                and node.value.id == "os"
                and node.attr in {"environ", "getenv"}
            ):
                violations.append(f"{rel}:{node.lineno} os.{node.attr}")
            elif (
                isinstance(node, ast.ImportFrom)
                and node.module == "os"
                and any(alias.name in {"environ", "getenv"} for alias in node.names)
            ):
                violations.append(f"{rel}:{node.lineno} from os import environ/getenv")
    assert not violations, (
        "业务与平台代码不得直接读取环境变量，由 config/ 统一解析注入:\n" + "\n".join(violations)
    )


def test_all_domain_sql_metadata_registered_in_migration_check() -> None:
    migration_test_path = (
        SERVER / "tests" / "integration_no_llm" / "bootstrap" / "test_migrations.py"
    )
    migration_source = migration_test_path.read_text(encoding="utf-8")
    tree = ast.parse(migration_source)
    imported_infra: set[str] = set()
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.ImportFrom)
            and node.module
            and node.module.startswith("iclip.domains.")
            and node.module.endswith(".infra_sql")
        ):
            imported_infra.add(node.module)

    missing: list[str] = []
    for infra_path in sorted((SRC / "domains").glob("*/infra_sql.py")):
        module_name = f"iclip.domains.{infra_path.parent.name}.infra_sql"
        module = importlib.import_module(module_name)
        has_tables = any(
            isinstance(value, MetaData) and bool(value.tables) for value in vars(module).values()
        )
        if not has_tables:
            base = getattr(module, "Base", None)
            has_tables = base is not None and bool(getattr(base, "metadata", MetaData()).tables)
        if has_tables and module_name not in imported_infra:
            missing.append(module_name)
    assert not missing, (
        "以下数据模块的 SQLAlchemy 元数据未登记到 test_migrations.py 的 _MODULE_METADATA:\n"
        + "\n".join(missing)
    )


def test_sql_ilike_uses_explicit_escape() -> None:
    violations: list[str] = []
    for path in (SRC / "domains").rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "ilike"
            ):
                has_escape = any(kw.arg == "escape" for kw in node.keywords)
                if not has_escape:
                    violations.append(
                        f"{_rel(path)}:{node.lineno} .ilike() 必须显式传 escape= 或改用 contains(..., autoescape=True)"
                    )
        for node in _code_strings(tree):
            _, *conditions = re.split(r"\bILIKE\b", str(node.value))
            if any("ESCAPE" not in condition for condition in conditions):
                violations.append(f"{_rel(path)}:{node.lineno} SQL 文本里的 ILIKE 必须带 ESCAPE")
    assert not violations, "SQL ILIKE 必须转义通配符:\n" + "\n".join(violations)
