from __future__ import annotations

import argparse
import asyncio
import os
import sys
import uuid
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from iclip.app.film_migration import list_conversation_namespaces, migrate_workspace_films
from iclip.app.runtime_workspace import RuntimeFiles
from iclip.common.errors import ValidationFailed
from iclip.config import load_runtime_config, resolve_settings
from iclip.domains.identity.infra_sql import ApiKeyRow, User
from iclip.domains.identity.rbac import PERMISSIONS, ROLES, USER_ONLY_PERMISSIONS
from iclip.domains.identity.service import (
    api_key_token_prefix,
    generate_api_key_token,
    hash_api_key_token,
    validate_api_key_token,
)
from iclip.platform.db.engine import build_engine
from iclip.platform.runtime_api.client import RuntimeClient

_TOKEN_ENV = "API_KEY_TOKEN"


def _database_url() -> str:
    url = os.environ.get("DATABASE_URL", "").strip()
    if not url:
        sys.exit("缺少环境变量 DATABASE_URL")
    return url


async def _find_user(session_factory: async_sessionmaker[AsyncSession], identifier: str) -> User:
    async with session_factory() as session:
        stmt = select(User).where((User.username == identifier) | (User.email == identifier))
        user = (await session.execute(stmt)).unique().scalar_one_or_none()
        if user is None:
            sys.exit(f"用户不存在: {identifier}")
        return user


async def _list_users() -> None:
    engine = build_engine(_database_url())
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with sessions() as session:
            rows = (
                (await session.execute(select(User).order_by(User.created_at)))
                .unique()
                .scalars()
                .all()
            )
            for row in rows:
                flags = "" if row.is_active else " [停用]"
                roles = ",".join(row.roles) or "-"
                print(f"{row.id}  {row.username or '-':<20} {row.email:<32} {roles}{flags}")
    finally:
        await engine.dispose()


async def _set_roles(identifier: str, roles_csv: str) -> None:
    roles = [r.strip() for r in roles_csv.split(",") if r.strip()]
    unknown = set(roles) - set(ROLES)
    if not roles or unknown:
        sys.exit(
            f"角色列表非法（未知: {', '.join(sorted(unknown)) or '空'}；可选: {', '.join(ROLES)}）"
        )
    engine = build_engine(_database_url())
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        user = await _find_user(sessions, identifier)
        async with sessions() as session, session.begin():
            row = await session.get(User, user.id)
            assert row is not None
            row.roles = roles
        print(f"已把 {identifier} 的角色设为 {','.join(roles)}")
    finally:
        await engine.dispose()


async def _issue_key(identifier: str, name: str, permissions_csv: str) -> None:
    permissions = {p.strip() for p in permissions_csv.split(",") if p.strip()}
    unknown = permissions - set(PERMISSIONS)
    if not permissions or unknown:
        sys.exit(f"权限列表非法（未知: {', '.join(sorted(unknown)) or '空'}）")
    user_only = permissions & USER_ONLY_PERMISSIONS
    if user_only:
        sys.exit(f"key 不能授予这些权限：{', '.join(sorted(user_only))}")
    engine = build_engine(_database_url())
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        user = await _find_user(sessions, identifier)
        given = os.environ.get(_TOKEN_ENV, "").strip()
        if given:
            try:
                token = validate_api_key_token(given)
            except ValidationFailed as exc:
                sys.exit(f"{_TOKEN_ENV} 不合法：{exc}")
        else:
            token = generate_api_key_token()
        try:
            async with sessions() as session, session.begin():
                session.add(
                    ApiKeyRow(
                        id=uuid.uuid4(),
                        owner_user_id=user.id,
                        name=name,
                        token_hash=hash_api_key_token(token),
                        token_prefix=api_key_token_prefix(token),
                        permissions=sorted(permissions),
                        created_at=datetime.now(UTC),
                    )
                )
        except IntegrityError:
            sys.exit("这个明文已经签发过；换一个，或先吊销旧的 key")
        if given:
            print(f"已按 {_TOKEN_ENV} 签发 key: {name}")
        else:
            print("API key（明文仅此一次，请立即保存）：")
            print(token)
    finally:
        await engine.dispose()


async def _migrate_films(config_path: str, *, dry_run: bool) -> None:
    settings = resolve_settings(load_runtime_config(Path(config_path)))
    engine = build_engine(settings.database_url)
    try:
        async with RuntimeClient(
            settings.runtime_service.url,
            settings.runtime_service.app_key,
        ) as client:
            namespaces = await list_conversation_namespaces(engine)
            report = await migrate_workspace_films(
                namespaces, RuntimeFiles(client), dry_run=dry_run
            )
    finally:
        await engine.dispose()

    if dry_run:
        print(
            f"[预检] 扫描会话 {report.scanned_conversations} 个："
            f"已最新 {report.current} 份，待迁移 {report.migrated} 份，"
            f"跳过损坏旧文件 {len(report.skipped)} 份"
        )
    else:
        print(
            f"扫描会话 {report.scanned_conversations} 个："
            f"已最新 {report.current} 份，已迁移 {report.migrated} 份，"
            f"跳过损坏旧文件 {len(report.skipped)} 份，版本冲突 {len(report.conflicts)} 份"
        )
    for item in report.skipped:
        print(f"  跳过 {item.namespace}/{item.path}：{item.reason}")
    for conflict in report.conflicts:
        print(f"  冲突 {conflict}（会话正在修改，可稍后重跑）")
    if report.conflicts:
        sys.exit(1)


def main() -> None:
    parser = argparse.ArgumentParser(description="iClip 引导型管理 CLI")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("list-users")
    p_roles = sub.add_parser("set-roles")
    p_roles.add_argument("identifier")
    p_roles.add_argument("roles", help="逗号分隔角色列表")
    p_key = sub.add_parser("issue-key")
    p_key.add_argument("identifier")
    p_key.add_argument("name")
    p_key.add_argument("permissions", help="逗号分隔权限列表")
    p_migrate = sub.add_parser("migrate-films", help="批量迁移存量 v1 工程文件至 v2 格式")
    p_migrate.add_argument(
        "--config",
        default="configs/config.yaml",
        help="后端配置文件路径（默认 configs/config.yaml）",
    )
    p_migrate.add_argument(
        "--dry-run",
        action="store_true",
        help="仅检查并统计可迁移工程，不写回工作区",
    )
    args = parser.parse_args()

    if args.command == "list-users":
        asyncio.run(_list_users())
    elif args.command == "set-roles":
        asyncio.run(_set_roles(args.identifier, args.roles))
    elif args.command == "migrate-films":
        asyncio.run(_migrate_films(args.config, dry_run=args.dry_run))
    else:
        asyncio.run(_issue_key(args.identifier, args.name, args.permissions))


if __name__ == "__main__":
    main()
