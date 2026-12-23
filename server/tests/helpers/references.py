from __future__ import annotations

import json
import uuid
from collections.abc import Collection, Mapping, Sequence
from typing import Any, TypedDict

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.app.final_cut_translation import ArkFinalCutTranslator, build_final_cut_translator
from iclip.app.library_tagging import ArkTagger, build_library_tagger
from iclip.app.reference_breakdown import ReferenceVideoBreakdowns
from iclip.config import RuntimeConfig
from iclip.config.models import IclipStudioSection
from iclip.domains.identity.public import Principal
from iclip.domains.references.models import MeasuredAudio, ReferenceKind, TestVideoJob
from iclip.domains.references.test_prompt import TestPrompt
from iclip.platform.media.errors import MediaError
from iclip.platform.runtime_api.client import RuntimeClient
from iclip.platform.video_breakdown.model import QwenBreakdownModel
from iclip.platform.video_breakdown.ports import SplitVideo
from iclip.platform.video_breakdown.service import BreakdownRunner
from tests.helpers.app import TEST_OBJECT_STORE, make_runtime_config
from tests.helpers.generation import MemoryObjectStore, config_with_media


def config_with_studio() -> RuntimeConfig:
    """开着对象存储与 ``iclip_studio`` 的配置；对象存储的密钥见 ``OBJECT_STORE_KEYS``。"""

    return make_runtime_config(object_store=TEST_OBJECT_STORE).model_copy(
        update={"iclip_studio": IclipStudioSection()}
    )


def config_with_studio_and_media() -> RuntimeConfig:
    return config_with_media(("seedance", "happywan-prime")).model_copy(
        update={"iclip_studio": IclipStudioSection()}
    )


class NoTestVideos:
    async def jobs(self, job_ids: Collection[uuid.UUID]) -> Mapping[uuid.UUID, TestVideoJob]:
        return {}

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
        raise AssertionError("这里不该提交试生成")


class NoMediaSources:
    async def upload_url(
        self, principal: Principal, upload_id: uuid.UUID, *, kind: ReferenceKind
    ) -> str | None:
        raise AssertionError("这里不该查上传")

    async def generation_url(
        self, principal: Principal, job_id: uuid.UUID, *, kind: ReferenceKind
    ) -> str | None:
        raise AssertionError("这里不该查生成记录")


FIXED_PEAKS = (0.25, 1.0, 0.5)


class FixedMeasurements:
    """按地址答时长的替身，波形峰值总是 ``FIXED_PEAKS``；没给的地址量不出来。"""

    def __init__(self, durations: Mapping[str, int] | None = None) -> None:
        self.durations = dict(durations or {})

    async def __call__(self, url: str, /) -> MeasuredAudio | None:
        duration_ms = self.durations.get(url)
        if duration_ms is None:
            return None
        return MeasuredAudio(duration_ms=duration_ms, peaks=FIXED_PEAKS)


async def upload_video(client: httpx.AsyncClient, bucket: MemoryObjectStore) -> str:
    signed = await client.post("/uploads/sign", json={"contentType": "video/mp4"})
    assert signed.status_code == 200, signed.text
    upload_id = signed.json()["uploadId"]
    await bucket.put_public_object(
        object_key=f"iclip/agent/uploads/{upload_id}.mp4",
        content=b"x" * 10,
        content_type="video/mp4",
    )
    confirmed = await client.post(f"/uploads/{upload_id}/confirm")
    assert confirmed.status_code == 200, confirmed.text
    return str(upload_id)


async def upload_audio(client: httpx.AsyncClient, bucket: MemoryObjectStore) -> tuple[str, str]:
    """调用者传一段音频并确认，答（上传 id, 地址）。"""

    signed = await client.post("/uploads/sign", json={"contentType": "audio/mpeg"})
    assert signed.status_code == 200, signed.text
    upload_id = signed.json()["uploadId"]
    await bucket.put_public_object(
        object_key=f"iclip/agent/uploads/{upload_id}.mp3",
        content=b"x" * 10,
        content_type="audio/mpeg",
    )
    confirmed = await client.post(f"/uploads/{upload_id}/confirm")
    assert confirmed.status_code == 200, confirmed.text
    return str(upload_id), str(confirmed.json()["url"])


VIDEO = "https://cdn.example.test/iclip/agent/uploads/ref.mp4"
DOCUMENT = "# 出场元素\n\n| 类型 | 名字 | 辨识特征 | 首次出现 |\n| 产品 | 白色跑鞋 | 网面 | 0.0 |"

Answer = httpx.Response | Exception


def responses_body(text_out: str, *, status: str = "completed") -> dict[str, Any]:
    return {
        "status": status,
        "output": [
            {"type": "reasoning", "content": []},
            {"type": "message", "content": [{"type": "output_text", "text": text_out}]},
        ],
    }


class TagCategorySelection(TypedDict):
    category: str
    subcategories: Sequence[TagSelection]


type TagSelection = str | TagCategorySelection


DEFAULT_TAGS: Mapping[str, Sequence[TagSelection]] = {
    "d1": ("跑鞋",),
    "d2": (),
    "d3": ({"category": "开箱测评型", "subcategories": ("对比测评",)},),
}


def tag_answer(answer: Mapping[str, Sequence[TagSelection]] = DEFAULT_TAGS) -> httpx.Response:
    return httpx.Response(
        200,
        json=responses_body(json.dumps({key: list(values) for key, values in answer.items()})),
    )


def stream_answer(*events: Mapping[str, Any]) -> httpx.Response:
    """把这些事件写成 Responses 接口的 SSE 响应，拆解的答复是这个形状。"""

    body = "".join(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n" for event in events)
    return httpx.Response(200, text=body, headers={"Content-Type": "text/event-stream"})


def breakdown_answer(document: str = DOCUMENT) -> httpx.Response:
    return stream_answer(
        {"type": "response.output_text.delta", "delta": document},
        {"type": "response.completed", "response": {"status": "completed"}},
    )


def model_unavailable() -> httpx.Response:
    return httpx.Response(
        409,
        json={
            "detail": "配置页的火山方舟里没有启用的模型 doubao-seed-2-1-lite-260915（或没有默认密钥）",
            "code": "model_unavailable",
        },
    )


class FakeModelCalls:
    """运行时模型调用接口的替身：百炼的请求是拆解，答 ``breakdown``；其余（方舟的打标与翻译）答 ``tag``。"""

    def __init__(self, *, breakdown: Answer | None = None, tag: Answer | None = None) -> None:
        self.breakdown: Answer = breakdown if breakdown is not None else breakdown_answer()
        self.tag: Answer = tag if tag is not None else tag_answer()
        self.requests: list[dict[str, Any]] = []
        self.calls: list[dict[str, Any]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/model-calls/responses"
        call = json.loads(request.content)
        call["read_timeout"] = request.extensions["timeout"]["read"]
        self.calls.append(call)
        self.requests.append(call["payload"])
        answer = self.breakdown if _is_breakdown(call) else self.tag
        if isinstance(answer, Exception):
            raise answer
        return answer

    @property
    def breakdown_calls(self) -> int:
        return sum(1 for call in self.calls if _is_breakdown(call))

    @property
    def tag_requests(self) -> list[dict[str, Any]]:
        return [call["payload"] for call in self.calls if not _is_breakdown(call)]


def _is_breakdown(call: Mapping[str, Any]) -> bool:
    return (call["declaration"], call["model"]) == ("bailian", "qwen3.8-omni-flash")


class FakeSplitter:
    def __init__(self, *, broken: bool = False) -> None:
        self.broken = broken

    async def split(self, video_url: str) -> SplitVideo:
        if self.broken:
            raise MediaError("取不到这条视频")
        return SplitVideo(video=b"silent-mp4", audio=None)


def model_runtime(models: FakeModelCalls) -> RuntimeClient:
    """调运行时模型调用接口的客户端，答复由 ``models`` 给出。"""

    return RuntimeClient(
        "http://runtime.test", "app-key-test-0123456789", transport=httpx.MockTransport(models)
    )


def ark_translator(models: FakeModelCalls) -> ArkFinalCutTranslator:
    return build_final_cut_translator(model_runtime(models))


def model_pipeline(
    models: FakeModelCalls, *, splitter: FakeSplitter | None = None
) -> tuple[ReferenceVideoBreakdowns, ArkTagger]:
    runtime = model_runtime(models)
    breakdown = BreakdownRunner(
        model=QwenBreakdownModel(runtime),
        splitter=splitter or FakeSplitter(),
        objects=MemoryObjectStore(),
    )
    return ReferenceVideoBreakdowns(breakdown), build_library_tagger(runtime)


async def plant_user(engine: AsyncEngine, name: str) -> uuid.UUID:
    user_id = uuid.uuid4()
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO iclip.users (id, username, email, hashed_password, is_active,"
                " is_superuser, is_verified, display_name, avatar_url, roles,"
                " direct_permissions, city, job_title, departments)"
                " VALUES (:id, :name, :email, 'x', true, false, true, :name, '',"
                " '[\"editor\"]'::jsonb, '[]'::jsonb, '', '', '[]'::jsonb)"
            ),
            {"id": user_id, "name": name, "email": f"{name}@example.test"},
        )
    return user_id


async def plant_reference(
    engine: AsyncEngine,
    *,
    owner: uuid.UUID,
    requested_by: uuid.UUID | None = None,
    video_url: str = VIDEO,
    status: str = "completed",
    document: str | None = DOCUMENT,
    error_code: str | None = None,
    started_minutes_ago: float | None = None,
    created_minutes_ago: float = 0,
) -> uuid.UUID:
    reference_id = uuid.uuid4()
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO iclip.references (id, kind, url, owner_user_id, created_at)"
                " VALUES (:id, 'video', :url, :owner,"
                " now() - make_interval(secs => CAST(:created AS float8) * 60))"
            ),
            {"id": reference_id, "url": video_url, "owner": owner, "created": created_minutes_ago},
        )
        await conn.execute(
            text(
                "INSERT INTO iclip.reference_videos (reference_id, requested_by,"
                " breakdown_status, error_code, document, started_at)"
                " VALUES (:id, :requested_by, :status, :error_code, :document,"
                " CASE WHEN CAST(:started AS float8) IS NULL THEN NULL"
                "      ELSE now() - make_interval(secs => CAST(:started AS float8) * 60)"
                " END)"
            ),
            {
                "id": reference_id,
                "requested_by": requested_by,
                "status": status,
                "error_code": error_code,
                "document": document,
                "started": started_minutes_ago,
            },
        )
    return reference_id


async def reference_row(engine: AsyncEngine, reference_id: uuid.UUID) -> dict[str, Any]:
    """主表与视频子表合起来的一行；``video_url`` 是主表的地址。"""

    async with engine.connect() as conn:
        row = (
            (
                await conn.execute(
                    text(
                        "SELECT r.*, r.url AS video_url, v.* FROM iclip.references r"
                        " JOIN iclip.reference_videos v ON v.reference_id = r.id"
                        " WHERE r.id = :id"
                    ),
                    {"id": reference_id},
                )
            )
            .mappings()
            .one()
        )
    return dict(row)


__all__ = [
    "DEFAULT_TAGS",
    "DOCUMENT",
    "FIXED_PEAKS",
    "VIDEO",
    "FakeModelCalls",
    "FakeSplitter",
    "FixedMeasurements",
    "NoMediaSources",
    "NoTestVideos",
    "ark_translator",
    "breakdown_answer",
    "config_with_studio",
    "config_with_studio_and_media",
    "model_pipeline",
    "model_runtime",
    "model_unavailable",
    "plant_reference",
    "plant_user",
    "reference_row",
    "responses_body",
    "stream_answer",
    "tag_answer",
    "upload_audio",
    "upload_video",
]
