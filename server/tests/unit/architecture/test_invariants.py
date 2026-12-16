from __future__ import annotations

import ast
import json
import re
from pathlib import Path

import pytest
from pydantic import ValidationError

from iclip.domains.collections.schemas import MAX_NAME_CHARS, CollectionIn

_INFORMAL_OR_BANG = re.compile(r"[你您！]")
_FINAL_CUT_NO_SPACE = re.compile(r"[\u4e00-\u9fff]final-cut|final-cut[\u4e00-\u9fff]")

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
    # registration order is inner -> outer:
    # Principal -> CORS -> WriteOrigin -> McpEndpointDispatch -> PreviewHostSplit.
    assert registered == [
        "PrincipalMiddleware",
        "CORSMiddleware",
        "WriteOriginCheck",
        "McpEndpointDispatch",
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


def test_collection_name_strips_whitespace() -> None:
    padded = f"  {'甲' * MAX_NAME_CHARS}  "
    assert CollectionIn(name=padded).name == "甲" * MAX_NAME_CHARS
    with pytest.raises(ValidationError):
        CollectionIn(name="   ")


def test_raised_error_messages_follow_formal_copy() -> None:
    violations: list[str] = []
    for path in sorted(SRC.rglob("*.py")):
        rel = path.relative_to(SRC).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not (isinstance(node, ast.Raise) and isinstance(node.exc, ast.Call)):
                continue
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
    assert not violations, "后端异常文案不符合书面语规范:\n" + "\n".join(violations)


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
