from __future__ import annotations

import uuid
from collections.abc import Collection, Mapping

from pydantic import ValidationError

from iclip.common.errors import ValidationFailed, validation_error_detail
from iclip.domains.generation.models import GenerationJob
from iclip.domains.generation.repository import GenerationRepository
from iclip.domains.generation.schemas import (
    MAX_PROMPT_CHARS,
    STATUS_COMPLETED,
    STATUS_FAILED,
    VideoTrialRequest,
)
from iclip.domains.generation.service import GenerationService
from iclip.domains.identity.public import Principal
from iclip.domains.references.models import (
    TEST_VIDEO_COMPLETED,
    TEST_VIDEO_FAILED,
    TEST_VIDEO_RUNNING,
    TestVideoJob,
    TestVideoStatus,
)
from iclip.domains.references.test_prompt import TestPrompt


class GenerationTestVideos:
    """试生成接到生成域上：提交一条 ``operation=trial`` 的视频生成，按记录 id 读它的进展。"""

    def __init__(self, repo: GenerationRepository, generation: GenerationService | None) -> None:
        self._repo = repo
        self._generation = generation

    async def jobs(self, job_ids: Collection[uuid.UUID]) -> Mapping[uuid.UUID, TestVideoJob]:
        found = await self._repo.get_many(job_ids)
        return {job_id: _test_job(job) for job_id, job in found.items()}

    async def submit(
        self,
        principal: Principal,
        prompt: TestPrompt,
        *,
        model: str,
        resolution: str,
        aspect_ratio: str,
        user_name: str,
    ) -> uuid.UUID:
        if self._generation is None:
            raise RuntimeError("媒体生成没开，试生成的入口不该挂上")
        if len(prompt.text) > MAX_PROMPT_CHARS:
            raise ValidationFailed(f"拆解超过 {MAX_PROMPT_CHARS} 字，无法试生成")
        try:
            request = VideoTrialRequest(
                model=model,
                resolution=resolution,
                prompt=prompt.text,
                seconds=prompt.seconds,
                aspect_ratio=aspect_ratio,
                generate_audio=True,
                user_name=user_name,
            )
        except ValidationError as exc:
            raise ValidationFailed(validation_error_detail(exc.errors())) from exc
        job = await self._generation.submit_video(principal, request)
        return job.id


def _test_job(job: GenerationJob) -> TestVideoJob:
    request = job.request
    if not isinstance(request, VideoTrialRequest):
        raise RuntimeError(f"生成记录 {job.id} 不是试生成")
    return TestVideoJob(
        job_id=job.id,
        model=request.model,
        resolution=request.resolution,
        status=_status(job),
        url=job.output.url,
        error_message=job.error_message,
        prompt=request.prompt,
        created_at=job.created_at,
    )


def _status(job: GenerationJob) -> TestVideoStatus:
    if job.status == STATUS_COMPLETED:
        return TEST_VIDEO_COMPLETED
    if job.status == STATUS_FAILED:
        return TEST_VIDEO_FAILED
    return TEST_VIDEO_RUNNING


__all__ = ["GenerationTestVideos"]
