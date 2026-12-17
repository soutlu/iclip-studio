from __future__ import annotations

import uuid

from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from iclip.domains.identity.infra_sql import SqlUserRepository
from iclip.domains.identity.models import PmsDepartment
from iclip.domains.identity.public import UserProfile
from tests.helpers.fork_lineage import make_user

AVATAR = "https://avatars.example.test/sara.png"


def department(dept_id: int, name: str) -> PmsDepartment:
    return PmsDepartment(
        id=dept_id,
        uid=f"dept-{dept_id}",
        name=name,
        parent_id=None,
        parent_uid="",
        leader_user_id=None,
        leader_user_uid="",
        source="pms",
        type="dept",
        order=dept_id,
    )


async def test_profiles_answer_names_avatars_and_departments_of_existing_users(
    engine: AsyncEngine,
) -> None:
    users = SqlUserRepository(async_sessionmaker(engine, expire_on_commit=False))
    sara = await users.ensure_by_name("sara", email="sara@example.test")
    await users.sync_sso_profile(
        sara,
        display_name="Sara Hong",
        avatar_url=AVATAR,
        roles=None,
        city=None,
        job_title=None,
        departments=(department(20, "Video Team"), department(10, "Marketing")),
    )
    logan = await users.ensure_by_name("logan", email="logan@example.test")
    # 没有显示名也没有用户名的账号退到邮箱
    bare = await make_user(engine)
    missing = uuid.uuid4()

    found = await users.profiles([sara, logan, bare, missing])
    assert found == {
        sara: UserProfile(
            id=sara,
            display_name="Sara Hong",
            avatar_url=AVATAR,
            departments=("Video Team", "Marketing"),
        ),
        logan: UserProfile(id=logan, display_name="logan", avatar_url=None, departments=()),
        bare: UserProfile(
            id=bare, display_name=f"{bare}@example.test", avatar_url=None, departments=()
        ),
    }
    assert {user_id: profile.display_name for user_id, profile in found.items()} == (
        await users.display_names([sara, logan, bare, missing])
    )
    assert await users.profiles([]) == {}
