from __future__ import annotations

import ast
import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from iclip.domains.collections.schemas import MAX_NAME_CHARS, CollectionIn

ROOT = Path(__file__).resolve().parents[4]
SERVER = Path(__file__).resolve().parents[3]
SRC = SERVER / "src" / "iclip"

_ACT_AS_ALLOWED_DOMAINS = frozenset(
    {"agents", "conversations", "generation", "references", "tasks", "uploads"}
)
_FORBIDDEN_IDENTITY_PARAMS = frozenset({"user_id", "userId", "tenant_id", "tenantId", "role"})

# Frozen legacy snake_case OpenAPI schemas & query params.
# New business endpoints must use camelCase; do not add new entries here.
_LEGACY_SNAKE_SCHEMAS = frozenset(
    {
        "ActAsIn",
        "AgentConfig",
        "AgentModelRef",
        "AgentModelSettings",
        "ApprovalIn",
        "Body_auth_cookie_login_auth_login_post",
        "McpToolConfig",
        "OpsCatchup",
        "PromptSubmission",
        "RegenerateIn",
        "SsoAuthorizeOut",
        "SteerIn",
        "SubagentConfig",
        "TaskInputs-Input",
        "TaskInputs-Output",
        "TaskProduct-Input",
        "TaskProduct-Output",
        "TaskVideoSpec-Input",
        "TaskVideoSpec-Output",
        "TranscriptPage",
        "UserCreate",
        "UserRead",
        "VideoEditIn",
        "VideoGenerationIn",
        "VideoShotIn",
        "VideoShotTimelineItemIn",
        "VideoSubmitOut",
        "VideoTaskOut",
        "VideoTaskResult",
        "VideoTransitionIn",
    }
)
_LEGACY_SNAKE_QUERY_PARAMS = frozenset(
    {
        ("/conversations/{conversation_id}/transcript", "after_turn"),
        ("/conversations/{conversation_id}/transcript", "agent_id"),
        ("/conversations/{conversation_id}/transcript", "before_turn"),
        ("/conversations/{conversation_id}/transcript", "page_size"),
        ("/conversations/{conversation_id}/transcript/ops", "agent_id"),
        ("/conversations/{conversation_id}/transcript/ops", "since_seq"),
        ("/conversations/{conversation_id}/transcript/ops", "stream_epoch"),
    }
)


def test_middleware_onion_order() -> None:
    bootstrap_path = SRC / "app" / "bootstrap.py"
    tree = ast.parse(bootstrap_path.read_text(encoding="utf-8"))
    registered_with_lines: list[tuple[int, str]] = []
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "add_middleware"
            and node.args
            and isinstance(node.args[0], ast.Name)
        ):
            registered_with_lines.append((node.lineno, node.args[0].id))
    registered = [name for _, name in sorted(registered_with_lines)]
    # FastAPI/Starlette wraps each add_middleware outside the previous one, so
    # registration order is inner -> outer: Principal -> CORS -> WriteOrigin -> PreviewHostSplit.
    assert registered == [
        "PrincipalMiddleware",
        "CORSMiddleware",
        "WriteOriginCheck",
        "PreviewHostSplit",
    ], f"中间件注册顺序偏离约定（内→外）: {registered}"


def test_act_as_confined_to_allowlisted_domains() -> None:
    violations: list[str] = []
    for path in sorted((SRC / "domains").rglob("*.py")):
        domain = path.relative_to(SRC / "domains").parts[0]
        if domain == "identity":
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        uses_act_as = any(
            (isinstance(node, ast.Name) and node.id == "ActAs")
            or (
                isinstance(node, ast.ImportFrom)
                and any(alias.name == "ActAs" for alias in node.names)
            )
            for node in ast.walk(tree)
        )
        if uses_act_as and domain not in _ACT_AS_ALLOWED_DOMAINS:
            violations.append(path.relative_to(SRC).as_posix())
    assert not violations, f"ActAs 仅允许在指定写接口域使用: {violations}"


def test_routers_never_trust_client_identity_params() -> None:
    violations: list[str] = []
    for path in sorted((SRC / "domains").glob("*/api.py")):
        domain = path.parent.name
        if domain == "identity":
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.AsyncFunctionDef | ast.FunctionDef):
                continue
            is_route = any(
                isinstance(dec, ast.Call)
                and isinstance(dec.func, ast.Attribute)
                and dec.func.attr in {"get", "post", "put", "patch", "delete"}
                for dec in node.decorator_list
            )
            if not is_route:
                continue
            for arg in (*node.args.posonlyargs, *node.args.args, *node.args.kwonlyargs):
                if arg.arg in _FORBIDDEN_IDENTITY_PARAMS:
                    violations.append(f"{domain}/api.py:{node.lineno} {node.name}({arg.arg})")
    assert not violations, (
        "除 identity 域外，路由禁止直接接收客户端传入的 user_id/tenant_id/role 作身份参数:\n"
        + "\n".join(violations)
    )


def _has_attr_call(node: ast.AST, attr_name: str) -> bool:
    return any(
        isinstance(sub, ast.Call)
        and isinstance(sub.func, ast.Attribute)
        and sub.func.attr == attr_name
        for sub in ast.walk(node)
    )


def _returns_strip_call(node: ast.AST) -> bool:
    for sub in ast.walk(node):
        if (
            isinstance(sub, ast.Return)
            and isinstance(sub.value, ast.Call)
            and isinstance(sub.value.func, ast.Attribute)
            and sub.value.func.attr == "strip"
        ):
            return True
    return False


def test_queues_never_auto_retry_unconditional_submissions() -> None:
    for domain in ("references", "tagging"):
        queue_path = SRC / "domains" / domain / "queue.py"
        tree = ast.parse(queue_path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "task"
            ):
                retry_kw = [kw for kw in node.keywords if kw.arg == "retry"]
                assert not retry_kw, f"{domain}/queue.py:{node.lineno} 队列任务禁止开启自动重试"

    gen_tree = ast.parse((SRC / "domains" / "generation" / "queue.py").read_text(encoding="utf-8"))
    queue_cls = next(
        (
            node
            for node in gen_tree.body
            if isinstance(node, ast.ClassDef) and node.name == "GenerationQueue"
        ),
        None,
    )
    assert queue_cls is not None, "generation/queue.py 缺少 GenerationQueue 类"
    methods = {
        node.name: node
        for node in queue_cls.body
        if isinstance(node, ast.AsyncFunctionDef | ast.FunctionDef)
    }
    run_submit = methods["run_submit"]
    fail_stranded = methods["_fail_stranded"]

    submit_lines = [
        sub.lineno
        for sub in ast.walk(run_submit)
        if isinstance(sub, ast.Call)
        and isinstance(sub.func, ast.Attribute)
        and sub.func.attr == "submit"
    ]
    assert submit_lines, "GenerationQueue.run_submit 缺少 provider.submit 调用"
    first_submit_line = min(submit_lines)

    submitting_guards = [
        stmt
        for stmt in run_submit.body
        if isinstance(stmt, ast.If)
        and stmt.lineno < first_submit_line
        and any(
            isinstance(n, ast.Name) and n.id == "STATUS_SUBMITTING" for n in ast.walk(stmt.test)
        )
        and _has_attr_call(stmt, "_fail_stranded")
        and any(isinstance(s, ast.Return) for s in stmt.body)
    ]
    assert submitting_guards, (
        "GenerationQueue.run_submit 须在调用 provider.submit 前检查 STATUS_SUBMITTING 并早退标失败"
    )

    provider_handlers = [
        handler
        for sub in ast.walk(run_submit)
        if isinstance(sub, ast.Try)
        for handler in sub.handlers
        if isinstance(handler.type, ast.Name) and handler.type.id == "ProviderError"
    ]
    assert provider_handlers, "GenerationQueue.run_submit 须捕获 ProviderError 并直接落失败态"
    for handler in provider_handlers:
        assert _has_attr_call(handler, "mark_failed"), "ProviderError 分支必须调用 mark_failed"
        assert any(isinstance(s, ast.Return) for s in handler.body), (
            "ProviderError 分支必须直接 return，避免触发队列重试"
        )
        assert not any(isinstance(n, ast.Raise) for n in ast.walk(handler)), (
            "run_submit 捕获 ProviderError 后禁止 raise，以免自动重投付费生成"
        )

    assert _has_attr_call(fail_stranded, "mark_failed"), "_fail_stranded 必须调用 mark_failed"
    assert not _has_attr_call(fail_stranded, "submit") and not _has_attr_call(
        fail_stranded, "defer_async"
    ), "_fail_stranded 禁止重投或重新入队"


def test_string_fields_strip_before_length_validation() -> None:
    padded = f"  {'甲' * MAX_NAME_CHARS}  "
    assert CollectionIn(name=padded).name == "甲" * MAX_NAME_CHARS
    with pytest.raises(ValidationError):
        CollectionIn(name="   ")

    violations: list[str] = []
    roots = (SRC, ROOT / "plugins" / "video" / "src" / "iclip_video")
    for base in roots:
        for path in sorted(base.rglob("*.py")):
            tree = ast.parse(path.read_text(encoding="utf-8"))
            funcs = {
                node.name: node
                for node in ast.walk(tree)
                if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
            }
            for node in ast.walk(tree):
                if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
                    for dec in node.decorator_list:
                        if not (
                            isinstance(dec, ast.Call)
                            and isinstance(dec.func, ast.Name)
                            and dec.func.id == "field_validator"
                        ):
                            continue
                        mode_kw = next((kw for kw in dec.keywords if kw.arg == "mode"), None)
                        is_before = (
                            mode_kw is not None
                            and isinstance(mode_kw.value, ast.Constant)
                            and mode_kw.value.value == "before"
                        )
                        if not is_before and _returns_strip_call(node):
                            rel = path.relative_to(ROOT).as_posix()
                            violations.append(f"{rel}:{node.lineno} {node.name}")
                elif (
                    isinstance(node, ast.Call)
                    and isinstance(node.func, ast.Name)
                    and node.func.id == "AfterValidator"
                    and node.args
                ):
                    target = node.args[0]
                    strips = False
                    if isinstance(target, ast.Lambda):
                        strips = (
                            isinstance(target.body, ast.Call)
                            and isinstance(target.body.func, ast.Attribute)
                            and target.body.func.attr == "strip"
                        )
                    elif isinstance(target, ast.Name) and target.id in funcs:
                        strips = _returns_strip_call(funcs[target.id])
                    if strips:
                        rel = path.relative_to(ROOT).as_posix()
                        violations.append(f"{rel}:{node.lineno} AfterValidator")
    assert not violations, (
        "禁止在默认 after 校验器中做 .strip()；请改用 StringConstraints(strip_whitespace=True, ...) "
        '或 mode="before"，确保先去空白再校验长度:\n' + "\n".join(violations)
    )


def test_openapi_camelcase_except_frozen_legacy() -> None:
    spec = json.loads((ROOT / "contract" / "openapi.json").read_text(encoding="utf-8"))
    new_snake_schemas: list[str] = []
    for name, schema in spec.get("components", {}).get("schemas", {}).items():
        if name in _LEGACY_SNAKE_SCHEMAS:
            continue
        snake_props = sorted(k for k in schema.get("properties", {}) if "_" in k)
        if snake_props:
            new_snake_schemas.append(f"{name}: {snake_props}")
    assert not new_snake_schemas, (
        "新增业务接口 Schema 统一使用 camelCase，不得新增 snake_case 字段:\n"
        + "\n".join(new_snake_schemas)
    )

    new_snake_queries: list[str] = []
    for path, ops in spec.get("paths", {}).items():
        for op in ops.values():
            if not isinstance(op, dict):
                continue
            for param in op.get("parameters", []):
                if param.get("in") != "query":
                    continue
                pname = param.get("name", "")
                if "_" in pname and (path, pname) not in _LEGACY_SNAKE_QUERY_PARAMS:
                    new_snake_queries.append(f"{path}?{pname}")
    assert not new_snake_queries, (
        "新增业务接口查询参数统一使用 camelCase，不得新增 snake_case 参数:\n"
        + "\n".join(sorted(set(new_snake_queries)))
    )


_LEGACY_UNDECLARED_DYNAMIC_STATUS_ROUTES = frozenset(
    {
        "conversations/api.py:create_conversation",
        "references/api.py:create_reference_video",
        "tasks/api.py:create_task",
    }
)


def test_dynamic_status_codes_declared_in_router_responses() -> None:
    violations: list[str] = []
    for path in sorted((SRC / "domains").glob("*/api.py")):
        rel = f"{path.parent.name}/api.py"
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.AsyncFunctionDef | ast.FunctionDef):
                continue
            route_dec = next(
                (
                    dec
                    for dec in node.decorator_list
                    if isinstance(dec, ast.Call)
                    and isinstance(dec.func, ast.Attribute)
                    and dec.func.attr in {"post", "put", "patch"}
                ),
                None,
            )
            if route_dec is None:
                continue
            mutates_status = any(
                isinstance(sub, ast.Assign)
                and any(
                    isinstance(t, ast.Attribute) and t.attr == "status_code" for t in sub.targets
                )
                for sub in ast.walk(node)
            )
            if not mutates_status:
                continue
            key = f"{rel}:{node.name}"
            if key in _LEGACY_UNDECLARED_DYNAMIC_STATUS_ROUTES:
                continue
            has_responses = any(kw.arg == "responses" for kw in route_dec.keywords)
            if not has_responses:
                violations.append(
                    f"{key}:{node.lineno} 运行时改写了 response.status_code，须在路由装饰器声明 responses={{...}} 同步 OpenAPI"
                )
    assert not violations, "动态状态码未声明到 OpenAPI responses:\n" + "\n".join(violations)
