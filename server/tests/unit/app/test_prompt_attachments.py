from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass, field

import pytest

from iclip.app.prompt_attachments import PromptAttachmentImporter
from iclip.domains.identity.models import Principal
from iclip.platform.object_store.store import ObjectStoreUnavailable
from iclip.platform.runtime_api.transcript.ops import (
    AttachmentSource,
    ImageContent,
    PromptContent,
    TextContent,
    VideoContent,
)

pytestmark = pytest.mark.unit
OSS = "https://bkt.oss-ap-southeast-1.aliyuncs.com/iclip/agent/uploads/kept.png"
EXTERNAL = "https://img.example.com/look.jpg"
SIGNED = "https://bkt.oss-ap-southeast-1.aliyuncs.com/a.png?Signature=abc"
VIDEO = "https://cdn.example.com/ref.mp4"
CID = "0b7e7c1e-9c55-4f3f-9a43-1d1c2b3a4d5e"
ME = Principal(
    kind="user",
    user_id=uuid.UUID("11111111-2222-3333-4444-555555555555"),
    permissions=frozenset({"agent:run"}),
    audit_label="t",
)


def img(url: str) -> ImageContent:
    return ImageContent(source=AttachmentSource(kind="url", url=url))


def vid(url: str) -> VideoContent:
    return VideoContent(source=AttachmentSource(kind="url", url=url))


def stored_url(upload_id: uuid.UUID) -> str:
    return f"https://bkt.oss-ap-southeast-1.aliyuncs.com/iclip/agent/uploads/{upload_id}.png"


@dataclass
class FakeImport:
    failures: dict[str, Exception] = field(default_factory=dict[str, Exception])
    calls: list[tuple[str, uuid.UUID]] = field(default_factory=list)
    in_flight: int = 0
    peak: int = 0

    async def __call__(self, principal: Principal, url: str, *, upload_id: uuid.UUID) -> str:
        _ = principal
        self.calls.append((url, upload_id))
        self.in_flight += 1
        self.peak = max(self.peak, self.in_flight)
        try:
            await asyncio.sleep(0.01)
            if url in self.failures:
                raise self.failures[url]
            return stored_url(upload_id)
        finally:
            self.in_flight -= 1


async def _run(
    fake: FakeImport, content: tuple[PromptContent, ...], *, prompt_id: str | None = "prm_1"
) -> tuple[PromptContent, ...]:
    return await PromptAttachmentImporter(fake)(
        ME, conversation_id=CID, prompt_id=prompt_id, content=content
    )


async def test_only_images_that_cannot_carry_oss_parameters_are_replaced() -> None:
    fake = FakeImport()
    replaced = await _run(
        fake,
        (TextContent(text="照"), img(EXTERNAL), img(OSS), img(SIGNED), vid(VIDEO), img(EXTERNAL)),
    )
    ids = dict(fake.calls)
    assert sorted(ids) == sorted([EXTERNAL, SIGNED]) and fake.peak == 2
    assert replaced == (
        TextContent(text="照"),
        img(stored_url(ids[EXTERNAL])),
        img(OSS),
        img(stored_url(ids[SIGNED])),
        vid(VIDEO),
        img(stored_url(ids[EXTERNAL])),
    )


async def test_without_a_prompt_id_every_call_gets_a_fresh_upload_id() -> None:
    first, again = FakeImport(), FakeImport()
    await _run(first, (img(EXTERNAL),), prompt_id=None)
    await _run(again, (img(EXTERNAL),), prompt_id=None)
    assert first.calls[0][1] != again.calls[0][1]


async def test_an_object_store_failure_is_not_turned_into_a_validation_error() -> None:
    with pytest.raises(ObjectStoreUnavailable):
        await _run(
            FakeImport(failures={EXTERNAL: ObjectStoreUnavailable("OSS 失败")}), (img(EXTERNAL),)
        )
