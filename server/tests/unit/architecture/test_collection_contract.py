from __future__ import annotations

import ast
import re
from collections.abc import Iterator
from pathlib import Path

TESTS = Path(__file__).resolve().parents[2]
ALLOWED_TOP = {"unit", "integration_no_llm", "integration_llm", "e2e_full", "helpers"}

IN_MEMORY_REPOSITORY = re.compile(r"InMemory\w*Repository")
FAKE_REPO_CLASS = re.compile(r".*Repo(sitory)?$")
IN_MEMORY_REPOSITORY_HINT = "新的数据读写行为写在 tests/integration_no_llm/、连测试用的 Postgres；不得新增内存版或手写假仓库"

MAX_EFFECTIVE_LINES = 800
OVERSIZED_FILES: dict[str, int] = {}


def _python_files() -> list[Path]:
    return sorted(TESTS.rglob("*.py"))


def _rel(path: Path) -> str:
    return path.relative_to(TESTS).as_posix()


def _identifiers(path: Path) -> Iterator[str]:
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Name):
            yield node.id
        elif isinstance(node, ast.Attribute):
            yield node.attr
        elif isinstance(node, ast.alias | ast.ClassDef):
            yield node.name


def _effective_lines(path: Path) -> int:
    lines = (line.strip() for line in path.read_text(encoding="utf-8").splitlines())
    return sum(1 for line in lines if line and not line.startswith("#"))


def test_tree_layout() -> None:
    for path in TESTS.rglob("test_*.py"):
        rel = path.relative_to(TESTS)
        assert rel.parts[0] in ALLOWED_TOP - {"helpers"}, (
            f"测试文件须放在 unit / integration_no_llm / integration_llm / e2e_full 之一: {rel}"
        )
    for path in (TESTS / "helpers").rglob("test_*.py"):
        raise AssertionError(f"helpers 不得包含 test_ 文件: {path.name}")
    for child in TESTS.iterdir():
        if child.is_dir() and child.name not in ALLOWED_TOP | {"__pycache__"}:
            raise AssertionError(f"未知测试层级目录: {child.name}")


def test_no_private_imports_from_src() -> None:
    violations: set[str] = set()
    for path in TESTS.rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.ImportFrom)
                and node.module
                and node.module.startswith(("iclip", "iclip_video", "agent_runtime"))
            ):
                for alias in node.names:
                    if alias.name.startswith("_"):
                        violations.add(f"{path.relative_to(TESTS)}:{alias.name}")
    assert not violations, f"测试不导入 _ 开头的私有符号，改从公开入口测: {sorted(violations)}"


_SINGLE_UNDERSCORE = re.compile(r"^_(?!_)")


def test_no_private_monkeypatch() -> None:
    violations: list[str] = []
    for path in _python_files():
        if path.name == "conftest.py":
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
                continue
            if node.func.attr != "setattr":
                continue
            if not (isinstance(node.func.value, ast.Name) and node.func.value.id == "monkeypatch"):
                continue
            if len(node.args) >= 2 and isinstance(node.args[1], ast.Constant):
                attr = node.args[1].value
                if isinstance(attr, str) and _SINGLE_UNDERSCORE.match(attr):
                    violations.append(f"{_rel(path)}:{node.lineno} {attr}")
    assert not violations, "测试禁止 monkeypatch 以 _ 开头的私有属性:\n" + "\n".join(violations)


def test_no_in_memory_or_fake_repositories() -> None:
    in_memory_classes = sorted(
        f"{_rel(path)}:{node.name}"
        for path in _python_files()
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.ClassDef) and IN_MEMORY_REPOSITORY.fullmatch(node.name)
    )
    assert not in_memory_classes, f"发现内存版仓库 {in_memory_classes}，{IN_MEMORY_REPOSITORY_HINT}"

    in_memory_users = sorted(
        _rel(path)
        for path in _python_files()
        if any(IN_MEMORY_REPOSITORY.fullmatch(name) for name in _identifiers(path))
    )
    assert not in_memory_users, f"{in_memory_users} 引用了内存版仓库，{IN_MEMORY_REPOSITORY_HINT}"

    unit_or_helper_repos = sorted(
        f"{_rel(path)}:{node.name}"
        for folder in ("unit", "helpers")
        for path in sorted((TESTS / folder).rglob("*.py"))
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.ClassDef) and FAKE_REPO_CLASS.fullmatch(node.name)
    )
    assert not unit_or_helper_repos, (
        f"unit/helpers 中不得定义手写假仓库类 {unit_or_helper_repos}，{IN_MEMORY_REPOSITORY_HINT}"
    )


def test_test_files_within_line_limit() -> None:
    over: list[str] = []
    for path in _python_files():
        limit = OVERSIZED_FILES.get(_rel(path), MAX_EFFECTIVE_LINES)
        count = _effective_lines(path)
        if count > limit:
            over.append(f"{_rel(path)}: {count} 行，上限 {limit}")
    assert not over, (
        "测试文件有效行超过上限（空行与 # 注释不计），按行为拆成小文件或清理失效旧测试；"
        "勿新增白名单或调高数字:\n" + "\n".join(over)
    )


def test_oversized_registry_is_current() -> None:
    stale = sorted(
        rel
        for rel in OVERSIZED_FILES
        if not (TESTS / rel).exists() or _effective_lines(TESTS / rel) <= MAX_EFFECTIVE_LINES
    )
    assert not stale, (
        f"{stale} 已删除或降到 {MAX_EFFECTIVE_LINES} 行以内，把它们从 OVERSIZED_FILES 删掉"
    )
