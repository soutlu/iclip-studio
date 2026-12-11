from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.generation.model_groups import ModelGroup, ModelGroups
from iclip.domains.generation.models import STATUS_COMPLETED, GenerationJob, GenerationOutput
from iclip.domains.generation.schemas import VideoEnhanceRequest, VideoGenerationIn
from iclip.domains.generation.service import VideoEnhanceSpec
from iclip.domains.identity.models import Principal
from tests.helpers.generation import make_job, video_request
from tests.helpers.generation_world import (
    VIDEO_MODELS,
    GenerationWorld,
    build_world,
    make_principal,
)
from tests.helpers.model_groups import GroupBook

FLASH, SEEDANCE, HAPPY, WAN = VIDEO_MODELS
ENHANCE, ENHANCE_PRO = "video-enhance", "video-enhance-pro"
ENHANCE_SPEC = VideoEnhanceSpec(models=(ENHANCE, ENHANCE_PRO), resolutions=("1080p",), fps=None)
URL = "/generations/video-model-groups"
SUBMIT = ("generation:submit", "generation:read")
UNASSIGNED = "所在组还没有分配视频模型，请联系管理员"


class Team:
    """一个管理员与三位分别在 ``default``、``mkt``、``ecom`` 组的成员。"""

    def __init__(
        self, manager: Principal, plain: Principal, mkt: Principal, ecom: Principal
    ) -> None:
        self.manager, self.plain, self.mkt, self.ecom = manager, plain, mkt, ecom
        self.book = GroupBook({mkt.user_id: "mkt", ecom.user_id: "ecom"})

    def groups(self) -> ModelGroups:
        return ModelGroups(
            ModelGroup(name="default"),
            (ModelGroup(name="mkt"), ModelGroup(name="ecom")),
            group_of=self.book,
        )


async def _team(engine: AsyncEngine) -> Team:
    return Team(
        await make_principal(engine, "model:manage"),
        await make_principal(engine, *SUBMIT),
        await make_principal(engine, *SUBMIT),
        await make_principal(engine, *SUBMIT),
    )


async def _world(
    engine: AsyncEngine,
    team: Team,
    *,
    video_models: tuple[str, ...] = VIDEO_MODELS,
    enhance: VideoEnhanceSpec | None = ENHANCE_SPEC,
    jobs: tuple[GenerationJob, ...] = (),
) -> GenerationWorld:
    return await build_world(
        engine, jobs, video_models=video_models, enhance=enhance, model_groups=team.groups()
    )


def _assignment(
    models: list[str], default: str | None, enhance: str | None = None
) -> dict[str, Any]:
    return {"models": models, "defaultModel": default, "enhanceModel": enhance}


async def _listed(world: GenerationWorld, who: Principal) -> tuple[list[str], str | None]:
    async with world.client(who) as http:
        response = await http.get("/generations/video-models")
    assert response.status_code == 200, response.text
    body = response.json()
    return body["items"], body["default"]


def _video(model: str) -> dict[str, Any]:
    return {"model": model, "prompt": "一只猫跳上窗台", "aspect_ratio": "16:9", "seconds": 5}


def _take(resolution: str = "720p") -> GenerationJob:
    return make_job(
        video_request(resolution=resolution),
        status=STATUS_COMPLETED,
        output=GenerationOutput(url=f"https://cdn.test/take-{uuid.uuid4()}.mp4"),
    )


async def test_only_model_managers_read_or_change_group_allocations(engine: AsyncEngine) -> None:
    team = await _team(engine)
    world = await _world(engine, team)
    async with world.client(team.plain) as http:
        assert (await http.get(URL)).status_code == 403
        refused = await http.put(f"{URL}/mkt", json=_assignment([SEEDANCE], SEEDANCE))
        assert refused.status_code == 403
    assert (await world.video_models.of("mkt")).models == ()


async def test_allocations_are_listed_validated_saved_and_take_effect_at_once(
    engine: AsyncEngine,
) -> None:
    team = await _team(engine)
    world = await _world(engine, team)

    async with world.client(team.manager) as http:
        listed = await http.get(URL)
        assert listed.status_code == 200, listed.text
        assert listed.json() == {
            "models": list(VIDEO_MODELS),
            "enhanceModels": [ENHANCE, ENHANCE_PRO],
            "groups": [
                _assignment(list(VIDEO_MODELS), SEEDANCE, ENHANCE) | {"group": "default"},
                _assignment([], None) | {"group": "mkt"},
                _assignment([], None) | {"group": "ecom"},
            ],
        }

        for body, says in (
            (_assignment(["没接入的模型"], "没接入的模型"), "未接入"),
            (_assignment([SEEDANCE, SEEDANCE], SEEDANCE), "不能重复"),
            (_assignment([SEEDANCE], None), "须指定默认模型"),
            (_assignment([SEEDANCE], HAPPY), "默认模型须是所选视频模型之一"),
            (_assignment([], SEEDANCE), "默认模型须是所选视频模型之一"),
            (
                _assignment([SEEDANCE], SEEDANCE, "没接入的超分模型"),
                "视频超分模型 没接入的超分模型 未接入",
            ),
        ):
            refused = await http.put(f"{URL}/mkt", json=body)
            assert refused.status_code == 422, refused.text
            assert says in refused.json()["detail"]
        assert (await http.put(f"{URL}/nope", json=_assignment([], None))).status_code == 404
        assert (await http.get(URL)).json()["groups"][1] == _assignment([], None) | {"group": "mkt"}

        saved = await http.put(
            f"{URL}/mkt", json=_assignment([HAPPY, SEEDANCE], HAPPY, ENHANCE_PRO)
        )
        assert saved.status_code == 200, saved.text
        assert saved.json() == _assignment([SEEDANCE, HAPPY], HAPPY, ENHANCE_PRO) | {"group": "mkt"}
        emptied = await http.put(f"{URL}/ecom", json=_assignment([], None))
        assert emptied.status_code == 200, emptied.text
        assert [group["models"] for group in (await http.get(URL)).json()["groups"]] == [
            list(VIDEO_MODELS),
            [SEEDANCE, HAPPY],
            [],
        ]

    assert await _listed(world, team.mkt) == ([SEEDANCE, HAPPY], HAPPY)
    assert await _listed(world, team.plain) == (list(VIDEO_MODELS), SEEDANCE)
    assert await _listed(world, team.ecom) == ([], None)

    without_enhance = await _world(engine, team, enhance=None)
    async with without_enhance.client(team.manager) as http:
        assert (await http.get(URL)).json()["enhanceModels"] == []
        refused = await http.put(f"{URL}/mkt", json=_assignment([SEEDANCE], SEEDANCE, ENHANCE))
        assert refused.status_code == 422 and "视频超分尚未开通" in refused.json()["detail"]


async def test_a_group_whose_default_model_leaves_the_config_can_no_longer_generate(
    engine: AsyncEngine,
) -> None:
    team = await _team(engine)
    before = await _world(engine, team)
    async with before.client(team.manager) as http:
        saved = await http.put(f"{URL}/mkt", json=_assignment([SEEDANCE, HAPPY], HAPPY))
        assert saved.status_code == 200, saved.text

    after = await _world(engine, team, video_models=(FLASH, SEEDANCE))
    async with after.client(team.manager) as http:
        assert (await http.get(URL)).json()["groups"][1] == _assignment([SEEDANCE], None) | {
            "group": "mkt"
        }
    assert await _listed(after, team.mkt) == ([], None)
    async with after.client(team.mkt) as http:
        refused = await http.post("/generations/video", json=_video(SEEDANCE))
        assert (refused.status_code, refused.json()["detail"]) == (422, UNASSIGNED)


async def test_submissions_are_checked_against_the_owners_group(engine: AsyncEngine) -> None:
    team = await _team(engine)
    source, other_source = _take(), _take()
    world = await _world(engine, team, jobs=(source, other_source))
    async with world.client(team.manager) as http:
        saved = await http.put(
            f"{URL}/mkt", json=_assignment([FLASH, SEEDANCE], SEEDANCE, ENHANCE_PRO)
        )
        assert saved.status_code == 200, saved.text
    seeded = await world.job_ids()
    not_allowed = f"当前账号不能使用视频模型 {HAPPY}，可用模型：{FLASH}、{SEEDANCE}"
    submissions = (
        ("/generations/video", _video(HAPPY)),
        (
            "/generations/video-edits",
            {
                "mode": "edit",
                "source_job_id": str(uuid.uuid4()),
                "range_start_ms": 1000,
                "range_end_ms": 5000,
                "model": HAPPY,
                "prompt": "把凉鞋换成编织款",
            },
        ),
        (
            "/generations/video-transitions",
            {
                "mode": "first_last_frame",
                "left_job_id": str(uuid.uuid4()),
                "left_end_ms": 1000,
                "right_job_id": str(uuid.uuid4()),
                "right_start_ms": 0,
                "model": HAPPY,
                "prompt": "顺滑过渡",
                "seconds": 5,
            },
        ),
    )

    async with world.client(team.ecom) as http:
        for path, body in submissions:
            refused = await http.post(path, json=body)
            assert (refused.status_code, refused.json()["detail"]) == (422, UNASSIGNED), path

    async with world.client(team.mkt) as http:
        for path, body in submissions:
            refused = await http.post(path, json=body)
            assert (refused.status_code, refused.json()["detail"]) == (422, not_allowed), path
        assert await world.new_jobs(seeded) == []

        accepted = await http.post("/generations/video", json=_video(SEEDANCE))
        assert accepted.status_code == 202, accepted.text
        take = await world.repo.get(uuid.UUID(accepted.json()["task_id"]), owner=None)
        assert isinstance(take.request, VideoGenerationIn)
        assert (take.request.model, take.model_group, take.upstream_model) == (
            SEEDANCE,
            "mkt",
            SEEDANCE,
        )

        enhanced = await http.post(
            "/generations/video-enhancements",
            json={"sourceJobId": str(source.id), "resolution": "1080p"},
        )
        assert enhanced.status_code == 202, enhanced.text
    enhancement = await world.repo.get(uuid.UUID(enhanced.json()["generation"]["id"]), owner=None)
    assert isinstance(enhancement.request, VideoEnhanceRequest)
    assert (enhancement.request.model, enhancement.model_group, enhancement.upstream_model) == (
        ENHANCE_PRO,
        "mkt",
        ENHANCE_PRO,
    )

    async with world.client(team.ecom) as http:
        reused = await http.post(
            "/generations/video-enhancements",
            json={"sourceJobId": str(source.id), "resolution": "1080p"},
        )
        assert reused.status_code == 202, reused.text
        assert reused.json()["generation"]["id"] == str(enhancement.id)
        refused = await http.post(
            "/generations/video-enhancements",
            json={"sourceJobId": str(other_source.id), "resolution": "1080p"},
        )
        assert (refused.status_code, refused.json()["detail"]) == (
            422,
            "所在组没有分配视频超分模型，请联系管理员",
        )
    assert {job.id for job in await world.new_jobs(seeded)} == {take.id, enhancement.id}


async def test_unassigned_groups_get_an_empty_model_list(engine: AsyncEngine) -> None:
    team = await _team(engine)
    world = await _world(engine, team)
    assert await _listed(world, team.mkt) == ([], None)
    async with world.client(team.mkt) as http:
        body = (await http.get("/generations/video-models")).json()
    assert body == {"default": None, "items": [], "clipModels": [], "draftModels": []}
