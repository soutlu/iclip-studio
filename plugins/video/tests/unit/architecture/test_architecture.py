from __future__ import annotations

import ast
import inspect
import re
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
OVERSIZED_TEST_FILES: dict[str, int] = {}

_INFORMAL_OR_BANG = re.compile(r"[你您！]")
_FINAL_CUT_NO_SPACE = re.compile(r"[\u4e00-\u9fff]final-cut|final-cut[\u4e00-\u9fff]")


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


_LOG_METHODS = frozenset({"debug", "info", "warning", "error", "exception", "critical"})
_HAS_CJK = re.compile(r"[\u4e00-\u9fff]")
_SINGLE_UNDERSCORE = re.compile(r"^_(?!_)")
_HEDGING_WORDS = ("尽量", "最好")
_CJK_ONLY = re.compile(r"^[\u4e00-\u9fff]{2,6}$")
_ARGS_TYPE_REPEAT = re.compile(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]+\)\s*:")


def test_structlog_events_are_static_chinese_strings() -> None:
    violations: list[str] = []
    for path in _python_files(SRC):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
                continue
            if node.func.attr not in _LOG_METHODS:
                continue
            target = node.func.value
            if not (isinstance(target, ast.Name) and "log" in target.id.lower()):
                continue
            rel = path.relative_to(SRC).as_posix()
            if len(node.args) != 1:
                violations.append(f"{rel}:{node.lineno} 日志事件只传一个静态中文短句")
                continue
            first = node.args[0]
            if not (
                isinstance(first, ast.Constant)
                and isinstance(first.value, str)
                and _HAS_CJK.search(first.value)
            ):
                violations.append(f"{rel}:{node.lineno} 日志事件必须为固定中文字符串字面量")
    assert not violations, "结构化日志规范违规:\n" + "\n".join(violations)


def test_no_private_imports_and_monkeypatch() -> None:
    violations: list[str] = []
    for path in _python_files(TESTS):
        rel = path.relative_to(TESTS).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.ImportFrom)
                and node.module
                and node.module.startswith(("iclip_video", "agent_runtime"))
            ):
                for alias in node.names:
                    if _SINGLE_UNDERSCORE.match(alias.name):
                        violations.append(f"{rel}:{node.lineno} import {alias.name}")
            if (
                path.name != "conftest.py"
                and isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "setattr"
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id == "monkeypatch"
                and len(node.args) >= 2
                and isinstance(node.args[1], ast.Constant)
                and isinstance(node.args[1].value, str)
                and _SINGLE_UNDERSCORE.match(node.args[1].value)
            ):
                violations.append(f"{rel}:{node.lineno} monkeypatch {node.args[1].value}")
    assert not violations, "测试不得导入或 monkeypatch _ 开头的私有符号:\n" + "\n".join(violations)


def test_tool_docstrings_and_display_cards() -> None:
    from iclip_video.iclip_studio.capability import IclipStudioToolset
    from iclip_video.shot_video.toolset import ShotVideoToolset
    from iclip_video.video.capability import VideoToolset
    from iclip_video.video_breakdown.capability import VideoBreakdownToolset
    from iclip_video.video_shots.capability import VideoShotsToolset

    toolsets = (
        IclipStudioToolset,
        ShotVideoToolset,
        VideoToolset,
        VideoBreakdownToolset,
        VideoShotsToolset,
    )
    violations: list[str] = []
    for cls in toolsets:
        for name, member in cls.__dict__.items():
            if name.startswith("_") or not inspect.isfunction(member):
                continue
            doc = inspect.getdoc(member) or ""
            if not doc or not _HAS_CJK.search(doc.splitlines()[0]):
                violations.append(f"{cls.__name__}.{name}: 工具 docstring 首行须为中文定性句")
                continue
            for word in _HEDGING_WORDS:
                if word in doc:
                    violations.append(f"{cls.__name__}.{name}: docstring 禁用含糊词「{word}」")
            if _INFORMAL_OR_BANG.search(doc):
                violations.append(f"{cls.__name__}.{name}: docstring 禁用「你/您/！」")
            if _FINAL_CUT_NO_SPACE.search(doc):
                violations.append(f"{cls.__name__}.{name}: docstring 中 final-cut 与中文须留空格")
            params = set(inspect.signature(member).parameters) - {"self", "ctx"}
            in_args = False
            for line in doc.splitlines():
                stripped = line.strip()
                if stripped == "Args:":
                    in_args = True
                    continue
                if in_args and not line.startswith((" ", "\t")) and stripped:
                    in_args = False
                if not in_args:
                    continue
                if _ARGS_TYPE_REPEAT.match(line):
                    violations.append(f"{cls.__name__}.{name}: Args 不得重复类型签名 ({stripped})")
                arg_match = re.match(r"^\s{4}([A-Za-z_][A-Za-z0-9_]*)\s*:", line)
                if arg_match and arg_match.group(1) not in params:
                    violations.append(
                        f"{cls.__name__}.{name}: Args 中出现不存在的参数 {arg_match.group(1)}"
                    )

    for path in _python_files(SRC):
        rel = path.relative_to(SRC).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Raise) and isinstance(node.exc, ast.Call):
                for sub in ast.walk(node.exc):
                    if not (isinstance(sub, ast.Constant) and isinstance(sub.value, str)):
                        continue
                    if _INFORMAL_OR_BANG.search(sub.value):
                        violations.append(
                            f"{rel}:{node.lineno} 异常文案禁用「你/您/！」: {sub.value!r}"
                        )
                    if _FINAL_CUT_NO_SPACE.search(sub.value):
                        violations.append(
                            f"{rel}:{node.lineno} 异常文案中 final-cut 与中文须留空格: {sub.value!r}"
                        )
            if not isinstance(node, ast.Call):
                continue
            func_name = (
                node.func.id
                if isinstance(node.func, ast.Name)
                else node.func.attr
                if isinstance(node.func, ast.Attribute)
                else ""
            )
            if func_name != "GenericDisplay":
                continue
            summary_node = next(
                (kw.value for kw in node.keywords if kw.arg == "summary"),
                node.args[0] if node.args else None,
            )
            if isinstance(summary_node, ast.Constant) and isinstance(summary_node.value, str):
                summary = summary_node.value
                if not _CJK_ONLY.match(summary):
                    violations.append(
                        f"{rel}:{node.lineno} GenericDisplay.summary 须为 2–6 字纯中文动宾短语，不带数字或路径: {summary!r}"
                    )

    assert not violations, "Agent 工具 docstring / 卡片规范违规:\n" + "\n".join(violations)


# Existing capture_logs() call counts in plugin tests — ratchet only, do not add new log-wording assertions.
_LEGACY_CAPTURE_LOGS_LIMITS: dict[str, int] = {
    "unit/test_video_shots.py": 2,
    "unit/test_shot_video.py": 4,
}


def test_no_new_capture_logs_in_plugin_tests() -> None:
    violations: list[str] = []
    for path in _python_files(TESTS):
        rel = path.relative_to(TESTS).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"))
        count = sum(
            1
            for node in ast.walk(tree)
            if isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "capture_logs"
        )
        limit = _LEGACY_CAPTURE_LOGS_LIMITS.get(rel, 0)
        if count > limit:
            violations.append(f"{rel}: capture_logs() 调用 {count} 处（上限 {limit}）")
    assert not violations, (
        "工具测试只验外部返回值与工作区落盘，禁止新增 capture_logs() 绑定内部日志文案:\n"
        + "\n".join(violations)
    )
