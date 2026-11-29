from __future__ import annotations

import ast
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[3]
SRC = PROJECT / "src" / "iclip_video"
TESTS = PROJECT / "tests"

SERVER_PACKAGES = frozenset({"iclip"})

FRAMEWORK_FENCES: dict[tuple[str, ...], tuple[str, ...]] = {
    ("pydantic_ai",): (
        "iclip_studio/",
        "video/",
        "video_shots/",
        "video_breakdown/",
        "shot_video/",
    ),
    ("pydantic_ai_harness",): (),
    ("openai",): (),
    ("fastapi", "starlette"): (),
    ("sqlalchemy",): (),
    ("fastapi_users", "fastapi_users_db_sqlalchemy"): (),
    ("oss2",): (),
    ("PIL",): (),
    ("procrastinate",): (),
}

MAX_EFFECTIVE_TEST_LINES = 800
# 超线存量按登记时的有效行数封顶，只减不增。
OVERSIZED_TEST_FILES: dict[str, int] = {
    "tests/unit/test_film_runtime.py": 1093,
    "tests/unit/test_film_studio.py": 852,
}


def _python_files(root: Path) -> list[Path]:
    return sorted(root.rglob("*.py"))


def _imported_top_levels(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            found.add(node.module.split(".")[0])
    return found


def _effective_lines(path: Path) -> int:
    lines = (line.strip() for line in path.read_text(encoding="utf-8").splitlines())
    return sum(1 for line in lines if line and not line.startswith("#"))


def test_plugins_never_import_the_server() -> None:
    violations: list[str] = []
    for path in _python_files(SRC) + _python_files(TESTS):
        hit = _imported_top_levels(path) & SERVER_PACKAGES
        if hit:
            violations.append(f"{path.relative_to(PROJECT).as_posix()}: import {sorted(hit)}")
    assert not violations, "插件引用了后端包:\n" + "\n".join(violations)


def test_framework_fences() -> None:
    violations: list[str] = []
    for path in _python_files(SRC):
        rel = path.relative_to(SRC).as_posix()
        imports = _imported_top_levels(path)
        for frameworks, allowed in FRAMEWORK_FENCES.items():
            hit = imports & set(frameworks)
            if hit and not any(rel == prefix or rel.startswith(prefix) for prefix in allowed):
                violations.append(f"{rel}: 越界 import {sorted(hit)}")
    assert not violations, "框架围栏违规:\n" + "\n".join(violations)


def test_no_silent_exception_fallbacks() -> None:
    violations: list[str] = []
    for path in _python_files(SRC):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.ExceptHandler):
                continue
            rel = path.relative_to(SRC).as_posix()
            if node.type is None:
                violations.append(f"{rel}:{node.lineno} 裸 except")
            elif len(node.body) == 1 and isinstance(node.body[0], ast.Pass):
                violations.append(f"{rel}:{node.lineno} except: pass")
    assert not violations, (
        "禁止裸 except 或 except: pass 静默吞错，请捕获具体异常并处理或记日志:\n"
        + "\n".join(violations)
    )


def test_test_files_within_line_limit() -> None:
    over: list[str] = []
    for path in _python_files(TESTS):
        rel = path.relative_to(PROJECT).as_posix()
        limit = OVERSIZED_TEST_FILES.get(rel, MAX_EFFECTIVE_TEST_LINES)
        count = _effective_lines(path)
        if count > limit:
            over.append(f"{rel}: {count} 行，上限 {limit}")
    assert not over, (
        "测试文件有效行超过上限（空行与 # 注释不计），按行为拆成小文件或清理失效旧测试；"
        "勿新增白名单或调高数字:\n" + "\n".join(over)
    )


def test_oversized_test_registry_is_current() -> None:
    stale = sorted(
        rel
        for rel in OVERSIZED_TEST_FILES
        if not (PROJECT / rel).exists()
        or _effective_lines(PROJECT / rel) <= MAX_EFFECTIVE_TEST_LINES
    )
    assert not stale, (
        f"{stale} 已删除或降到 {MAX_EFFECTIVE_TEST_LINES} 行以内，把它们从 OVERSIZED_TEST_FILES 删掉"
    )
