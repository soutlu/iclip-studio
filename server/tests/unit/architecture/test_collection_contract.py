from __future__ import annotations

import ast
import re
from collections.abc import Iterator
from pathlib import Path

TESTS = Path(__file__).resolve().parents[2]
ALLOWED_TOP = {"unit", "integration_no_llm", "integration_llm", "e2e_full", "helpers"}

IN_MEMORY_REPOSITORY = re.compile(r"InMemory\w*Repository")
IN_MEMORY_REPOSITORY_HINT = (
    "新的数据读写行为写在 tests/integration_no_llm/、连测试用的 Postgres；名单只减不增，勿追加"
)
# 内存版仓库是存量，类和引用它们的文件都只减不增。
ALLOWED_IN_MEMORY_REPOSITORIES = frozenset(
    {
        "InMemoryApiKeyRepository",
        "InMemoryGenerationRepository",
        "InMemoryTaskRepository",
        "InMemoryUploadRepository",
        "InMemoryUserRepository",
    }
)
IN_MEMORY_REPOSITORY_USERS = frozenset(
    {
        "helpers/generation.py",
        "helpers/identity.py",
        "helpers/tasks.py",
        "helpers/uploads.py",
        "integration_no_llm/generation/test_compose_provider.py",
        "integration_no_llm/generation/test_dubbing_provider.py",
        "integration_no_llm/generation/test_generation_repository_pg.py",
        "integration_no_llm/generation/test_model_groups.py",
        "integration_no_llm/generation/test_video_edit_submit.py",
        "integration_no_llm/generation/test_video_transition_submit.py",
        "integration_no_llm/runtime_internal/test_runtime_plugin_services.py",
        "unit/app/test_conversation_film.py",
        "unit/app/test_film_images_adapter.py",
        "unit/app/test_generation_live.py",
        "unit/app/test_shot_media.py",
        "unit/domains/generation/test_dubbing_records.py",
        "unit/domains/generation/test_generation_module.py",
        "unit/domains/generation/test_generation_providers.py",
        "unit/domains/generation/test_generation_queue.py",
        "unit/domains/generation/test_generations_api.py",
        "unit/domains/generation/test_model_group_failures.py",
        "unit/domains/generation/test_music_records.py",
        "unit/domains/generation/test_subtitle_records.py",
        "unit/domains/generation/test_video_enhance.py",
        "unit/domains/identity/test_acting.py",
        "unit/domains/identity/test_api_key_service.py",
        "unit/domains/identity/test_model_groups.py",
        "unit/domains/identity/test_principal_middleware.py",
        "unit/domains/tasks/test_tasks_api.py",
        "unit/domains/uploads/test_uploads_api.py",
    }
)

MAX_EFFECTIVE_LINES = 800
# 超线存量按登记时的有效行数封顶，只减不增。
OVERSIZED_FILES: dict[str, int] = {
    "helpers/generation.py": 848,
    "integration_no_llm/agents/test_transcript_scenarios.py": 1204,
    "integration_no_llm/audit/test_reports_pg.py": 1194,
    "integration_no_llm/generation/test_generation_repository_pg.py": 917,
    "integration_no_llm/library/test_library_pg.py": 1028,
    "unit/config/test_config.py": 862,
    "unit/domains/generation/test_generations_api.py": 2689,
}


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


def test_no_new_in_memory_repositories() -> None:
    found = {
        node.name
        for path in _python_files()
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.ClassDef) and IN_MEMORY_REPOSITORY.fullmatch(node.name)
    }
    added = sorted(found - ALLOWED_IN_MEMORY_REPOSITORIES)
    assert not added, f"新增了内存版仓库 {added}，{IN_MEMORY_REPOSITORY_HINT}"


def test_in_memory_repository_users_are_frozen() -> None:
    users = {
        _rel(path)
        for path in _python_files()
        if any(IN_MEMORY_REPOSITORY.fullmatch(name) for name in _identifiers(path))
    }
    added = sorted(users - IN_MEMORY_REPOSITORY_USERS)
    assert not added, f"{added} 新引用了内存版仓库，{IN_MEMORY_REPOSITORY_HINT}"
    stale = sorted(IN_MEMORY_REPOSITORY_USERS - users)
    assert not stale, f"{stale} 已不再引用内存版仓库，把它们从 IN_MEMORY_REPOSITORY_USERS 删掉"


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
