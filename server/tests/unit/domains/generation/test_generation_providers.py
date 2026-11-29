from __future__ import annotations

import json
import uuid
from collections.abc import Callable
from dataclasses import replace
from typing import Any, get_args

import httpx
import pytest

from iclip.common.errors import NotFound
from iclip.domains.generation.gpt_image import GPT_IMAGE_2_5
from iclip.domains.generation.image_upstream import (
    GatewayImageModel,
    GatewayImageProvider,
    GatewayImageSettings,
)
from iclip.domains.generation.model_groups import ModelGroup, ModelGroups
from iclip.domains.generation.models import GenerationJob, GenerationOutput
from iclip.domains.generation.nano_banana import NANO_BANANA_PRO
from iclip.domains.generation.processing import (
    EditReferenceCutter,
    FfmpegComposeProvider,
    LocalClipProcessor,
    TransitionInputs,
)
from iclip.domains.generation.provider import GenerationProvider, ProviderError
from iclip.domains.generation.schemas import IMAGE_ASPECT_RATIOS, ClipStage, VideoEnhanceRequest
from iclip.domains.generation.seedream import SEEDREAM_V5_PRO
from iclip.domains.generation.video import HttpVideoProvider, VideoProviderSettings
from iclip.platform.media.codec import SOFTWARE
from iclip.platform.object_store.layout import MEDIA_PATHS
from tests.helpers.fetch_url import as_is
from tests.helpers.generation import (
    SHOT_IMAGE_URLS,
    SHOT_PROMPT,
    FakeMediaProbe,
    MemoryObjectStore,
    compose_request,
    draft_completion_request,
    image_request,
    make_enhancement,
    make_job,
    video_request,
    video_shot,
    whole_film_request,
)
from tests.helpers.model_groups import GroupBook, default_only

Handler = Callable[[httpx.Request], httpx.Response]
VSET = VideoProviderSettings("https://video.test/generate", "https://video.test/tasks")
ENHANCE_URL = "https://video.test/videos/enhance/async"
DRAFT_URL = "https://video.test/videos/draft/complete/async"
OK_RES = {"output_url": "https://cdn.test/v.mp4", "watermark_output_url": "https://cdn.test/wm.mp4"}
DEF_GROUPS = default_only(video_api_key="secret-key")
MKT_GROUPS = ModelGroups(
    ModelGroup(name="default", video_api_key="secret-key", video_models={}),
    (
        ModelGroup(
            name="mkt", video_api_key="mkt-key", video_models={"vendor-a-seedance-2-5": "mkt-s25"}
        ),
    ),
    group_of=GroupBook(),
)


async def _no_rec(_id: uuid.UUID) -> GenerationJob:
    raise NotFound("没有这条记录")


async def _stage(_id: uuid.UUID, _s: ClipStage) -> bool:
    return True


def _local() -> LocalClipProcessor:
    return LocalClipProcessor(
        object_store=MemoryObjectStore(), codec=SOFTWARE, fetch_url=as_is, concurrency=1
    )


def _img(
    model: GatewayImageModel,
    handler: Handler,
    route: str = "nano-banana-pro",
    edit: str = "image-edit",
    store: MemoryObjectStore | None = None,
) -> GatewayImageProvider:
    cfg = GatewayImageSettings(f"https://image.test/{route}", "test", "text-to-image", edit)
    return GatewayImageProvider(
        model,
        cfg,
        object_store=store or MemoryObjectStore(),
        transport=httpx.MockTransport(handler),
    )


def _vid(
    handler: Handler, settings: VideoProviderSettings = VSET, groups: ModelGroups = DEF_GROUPS
) -> HttpVideoProvider:
    proc = _local()
    return HttpVideoProvider(
        settings,
        model_groups=groups,
        edit_references=EditReferenceCutter(
            proc, report_stage=_stage, record_of=_no_rec, media_probe=FakeMediaProbe()
        ),
        transition_inputs=TransitionInputs(
            proc, report_stage=_stage, record_of=_no_rec, media_probe=FakeMediaProbe()
        ),
        transport=httpx.MockTransport(handler),
    )


def _js(payload: dict[str, Any], status: int = 200) -> Handler:
    return lambda _r: httpx.Response(status, json=payload)


async def test_video_submit_protocol_shot_prompt_options_and_draft_group() -> None:
    sent: list[tuple[str, str | None, dict[str, Any]]] = []

    def capture(req: httpx.Request) -> httpx.Response:
        sent.append((str(req.url), req.headers.get("x-api-key"), json.loads(req.content)))
        return httpx.Response(200, json={"task_id": "t-1"})

    full = _vid(
        capture,
        replace(VSET, enhance_submit_url=ENHANCE_URL, draft_complete_url=DRAFT_URL),
        MKT_GROUPS,
    )
    for audio in (True, False, None):
        job = make_job(
            video_request(
                model="wan3.0-video",
                reference_image_urls=["https://example.test/first.png"],
                reference_video_urls=["https://example.test/ref.mp4"],
                reference_audio_urls=["https://example.test/ref.wav"],
                reference_ids=[uuid.uuid4()],
                generate_audio=audio,
                conversation_id=uuid.uuid4(),
                metadata={"shot": 2},
                task_id=uuid.uuid4(),
            )
        )
        sub = await full.submit(job)
        url, key, body = sent[-1]
        assert (sub.provider_task_id, sub.output_url, url, key) == (
            "t-1",
            None,
            VSET.submit_url,
            "secret-key",
        )
        assert ("generate_audio" in body) is (audio is not None)
        assert set(body) - {"generate_audio"} == {
            "model",
            "prompt",
            "user_name",
            "reference_image_urls",
            "reference_video_urls",
            "reference_audio_urls",
            "aspect_ratio",
            "seconds",
        }

    await full.submit(
        make_job(
            video_request(
                prompt=None,
                shot=video_shot(),
                reference_image_urls=SHOT_IMAGE_URLS,
                seconds=-1,
                resolution="1440p-SR",
                provider_options={"output_format": "mov"},
            )
        )
    )
    b = sent[-1][2]
    assert (b["prompt"], b["resolution"], b["provider_options"]) == (
        SHOT_PROMPT,
        "1440p-SR",
        {"output_format": "mov"},
    )
    assert "shot" not in b

    draft = replace(
        make_job(video_request(resolution="480p", provider_options={"draft": True})),
        model_group="mkt",
        upstream_model="mkt-s25",
    )
    await full.submit(draft)
    url, _, db = sent[-1]
    assert (url, db["model"], db["resolution"], db["provider_options"]) == (
        VSET.submit_url,
        "mkt-s25",
        "480p",
        {"draft": True},
    )
    assert "draft_job_id" not in db and "draft_task_id" not in db


async def test_video_errors_and_polling_states_durations_and_validation() -> None:
    def refused(req: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=req)

    def hung(req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=req)

    def h503(_r: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="down")

    def h400(_r: httpx.Request) -> httpx.Response:
        return httpx.Response(400, text="bad")

    for h, is_poll, code, retry in (
        (refused, False, "PROVIDER_UNREACHABLE", True),
        (hung, False, "PROVIDER_RESULT_UNKNOWN", False),
        (hung, True, "PROVIDER_UNREACHABLE", True),
        (h503, False, "PROVIDER_SERVER_ERROR", True),
        (h400, False, "PROVIDER_REJECTED", False),
    ):
        with pytest.raises(ProviderError) as err:
            await (
                _vid(h).poll(make_job(provider_task_id="t-1"))
                if is_poll
                else _vid(h).submit(make_job())
            )
        assert (err.value.code, err.value.retryable) == (code, retry)

    urls: list[str] = []
    job = make_job(video_request(user_name="designer-zhang"), provider_task_id="t/1")
    assert (
        await _vid(
            lambda r: (urls.append(str(r.url)), httpx.Response(200, json={"status": "running"}))[1]
        ).poll(job)
    ).outcome == "running"
    assert urls == ["https://video.test/tasks/t%2F1?user_name=designer-zhang"]

    done = await _vid(
        _js(
            {
                "status": "succeeded",
                "result": OK_RES | {"output_duration_seconds": 10.041667, "duration_ms": 45000},
            }
        )
    ).poll(job)
    assert (done.output_url, done.watermark_output_url, done.duration_ms) == (
        OK_RES["output_url"],
        OK_RES["watermark_output_url"],
        10042,
    )
    for bad_dur in (None, 0, -1.5, "10", True, 1e306, 10**400):
        res: dict[str, object] = dict(OK_RES)
        if bad_dur is not None:
            res["output_duration_seconds"] = bad_dur
        p = await _vid(_js({"status": "succeeded", "result": res})).poll(job)
        assert (p.outcome, p.duration_ms) == ("succeeded", None)

    for err_body, exp_msg in (
        ({"code": "NSFW", "message": "被拦了"}, "被拦了"),
        (
            {"code": "PROVIDER_ERROR", "upstream_message": "最大时长为 15 秒。"},
            "最大时长为 15 秒。",
        ),
    ):
        f = await _vid(_js({"status": "failed", "error": err_body})).poll(job)
        assert (f.outcome, f.error_code, f.error_message) == ("failed", err_body["code"], exp_msg)

    with pytest.raises(ProviderError, match="没见过的视频生成状态"):
        await _vid(_js({"status": "moderating"})).poll(job)
    for bad_res, missing in (
        ({}, "result.output_url / result.watermark_output_url"),
        ({"output_url": "https://cdn.test/v.mp4"}, "result.watermark_output_url"),
        (
            {"output_url": "http://", "watermark_output_url": "https://cdn.test/wm.mp4"},
            "result.output_url",
        ),
    ):
        with pytest.raises(ProviderError) as out_err:
            await _vid(_js({"status": "succeeded", "result": bad_res})).poll(job)
        assert out_err.value.code == "PROVIDER_OUTPUT_MISSING" and missing in str(out_err.value)


async def test_gateway_image_providers_payloads_rehosting_and_size_rules() -> None:
    seen: list[tuple[str, dict[str, Any]]] = []
    refs = ["https://cdn.test/a.png", "https://cdn.test/b.png"]

    def img_ok(ext: str, ctype: str) -> Handler:
        def h(req: httpx.Request) -> httpx.Response:
            if req.method == "POST":
                seen.append((str(req.url), json.loads(req.content)))
                return httpx.Response(
                    200,
                    json={"success": True, "output_sign_str": f"https://image.test/o.{ext}?s=1"},
                )
            return httpx.Response(200, content=b"IMG", headers={"content-type": ctype})

        return h

    store = MemoryObjectStore()
    nano = _img(NANO_BANANA_PRO, img_ok("png", "image/png"), store=store)
    t2i = make_job(image_request(channel="pro"))
    sub = await nano.submit(t2i)
    key = MEDIA_PATHS.generated_image(job_id=t2i.id, ext="png")
    assert (sub.output_url, sub.provider_status, store.objects[key]) == (
        f"{store.base}/{key}",
        "succeeded",
        (b"IMG", "image/png"),
    )
    await nano.submit(make_job(image_request(channel="dev", reference_image_urls=refs)))
    assert (seen[-1][0], seen[-1][1]["channel"], seen[-1][1]["input_str_list"]) == (
        "https://image.test/nano-banana-pro/image-edit",
        "dev",
        refs,
    )

    sd_store = MemoryObjectStore()
    sd = _img(SEEDREAM_V5_PRO, img_ok("jpg", "image/jpeg"), "seedrance5.0pro", store=sd_store)
    sd_job = make_job(image_request(aspect_ratio="9:16", resolution="2k"))
    sd_sub = await sd.submit(sd_job)
    assert (sd_sub.provider_task_id, seen[-1][1]["size"]) == (str(sd_job.id), "1584*2816")
    assert (
        "channel" not in seen[-1][1]
        and sd_sub.output_url
        == f"{sd_store.base}/{MEDIA_PATHS.generated_image(job_id=sd_job.id, ext='jpg')}"
    )
    await sd.submit(make_job(image_request(reference_image_urls=refs)))
    assert (seen[-1][0], seen[-1][1]["input_str_list"]) == (
        "https://image.test/seedrance5.0pro/image-edit",
        refs,
    )

    gpt = _img(
        GPT_IMAGE_2_5,
        img_ok("png", "image/png"),
        "openai/gpt-image-2.5-flare-developer",
        edit="edit",
    )
    for ratio in get_args(IMAGE_ASPECT_RATIOS):
        await gpt.submit(make_job(image_request(aspect_ratio=ratio, resolution="2k")))
        w, h = (int(p) for p in str(seen[-1][1]["size"]).split("x"))
        rw, rh = (int(p) for p in ratio.split(":"))
        assert (
            w % 16 == 0
            and h % 16 == 0
            and abs(w / h - rw / rh) < 0.01 * rw / rh
            and max(w, h) <= 3840
            and min(w, h) <= 2160
        )
    assert seen[-1][1]["quality"] == "auto"
    await gpt.submit(
        make_job(image_request(aspect_ratio="3:4", resolution="2k", reference_image_urls=refs))
    )
    assert (seen[-1][0], seen[-1][1]["size"], seen[-1][1]["input_str_list"]) == (
        "https://image.test/openai/gpt-image-2.5-flare-developer/edit",
        "1536x2048",
        refs,
    )


async def test_image_errors_no_retry_no_poll_and_provider_kind_mismatch() -> None:
    attempts: list[str] = []

    def timeout(req: httpx.Request) -> httpx.Response:
        attempts.append(req.url.path)
        raise httpx.ReadTimeout("timed out", request=req)

    with pytest.raises(ProviderError) as err:
        await _img(NANO_BANANA_PRO, timeout).submit(make_job(image_request(channel="dev")))
    assert (err.value.code, err.value.retryable, len(attempts)) == (
        "PROVIDER_RESULT_UNKNOWN",
        False,
        1,
    )

    with pytest.raises(ProviderError) as err:
        await _img(
            NANO_BANANA_PRO,
            _js({"success": True, "output_sign_str": "https:///a", "output_str": "file:///a"}),
        ).submit(make_job(image_request(channel="dev")))
    assert err.value.code == "PROVIDER_OUTPUT_MISSING"

    noop = _js({}, status=500)
    with pytest.raises(ProviderError, match="没有渠道"):
        await _img(NANO_BANANA_PRO, noop).submit(make_job(image_request(channel=None)))
    with pytest.raises(ProviderError) as err:
        await _img(GPT_IMAGE_2_5, noop).submit(
            make_job(image_request(aspect_ratio="9:16", resolution="1k"))
        )
    assert err.value.code == "PROVIDER_SIZE_UNSUPPORTED"

    for model in (NANO_BANANA_PRO, SEEDREAM_V5_PRO):
        with pytest.raises(ProviderError, match="没有轮询阶段") as pe:
            await _img(model, noop).poll(make_job(image_request()))
        assert (pe.value.code, pe.value.retryable) == ("PROVIDER_POLL_UNSUPPORTED", False)

    misrouted: tuple[tuple[GenerationProvider, GenerationJob], ...] = (
        (_vid(noop), make_job(image_request())),
        (_img(NANO_BANANA_PRO, noop), make_job(video_request())),
        (_img(SEEDREAM_V5_PRO, noop), make_job(compose_request())),
        (
            FfmpegComposeProvider(_local(), report_stage=_stage, record_of=_no_rec),
            make_job(video_request()),
        ),
    )
    for provider, job in misrouted:
        with pytest.raises(ProviderError) as mismatch:
            await provider.submit(job)
        assert (mismatch.value.code, mismatch.value.retryable) == ("PROVIDER_KIND_MISMATCH", False)


async def test_enhance_and_draft_completion_submit_poll_and_unconfigured_guards() -> None:
    seen: list[tuple[str, str | None, dict[str, Any] | None]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(
            (
                str(req.url),
                req.headers.get("x-api-key"),
                json.loads(req.content) if req.content else None,
            )
        )
        return httpx.Response(
            200,
            json={"status": "succeeded", "result": OK_RES}
            if req.method == "GET"
            else {"task_id": "sub-1"},
        )

    take = make_job(
        video_request(resolution="720p"),
        status="completed",
        output=GenerationOutput(
            url="https://cdn.test/take.mp4", watermark_url="https://cdn.test/take-wm.mp4"
        ),
    )
    film = make_job(
        whole_film_request(uuid.uuid4()),
        status="completed",
        output=GenerationOutput(url="https://cdn.test/film.mp4"),
    )
    provider = _vid(
        handler,
        replace(VSET, enhance_submit_url=ENHANCE_URL, draft_complete_url=DRAFT_URL),
        MKT_GROUPS,
    )

    for origin in (take, film):
        await provider.submit(make_enhancement(origin, "1080p"))
        assert seen[-1] == (
            ENHANCE_URL,
            "secret-key",
            {
                "model": "video-enhance",
                "resolution": "1080p",
                "fps": 30,
                "video_url": origin.output.url,
                "user_name": "logan",
            },
        )
    enh = make_enhancement(take)
    assert isinstance(enh.request, VideoEnhanceRequest)
    await provider.submit(replace(enh, request=enh.request.model_copy(update={"fps": None})))
    assert "fps" not in (seen[-1][2] or {})
    assert (
        await provider.poll(replace(make_enhancement(film), provider_task_id="e/1"))
    ).outcome == "succeeded"
    assert seen[-1][0] == "https://video.test/tasks/e%2F1?user_name=logan"

    comp = replace(
        make_job(
            draft_completion_request(
                uuid.uuid4(),
                prompt=None,
                shot=video_shot(),
                reference_image_urls=SHOT_IMAGE_URLS,
                generate_audio=True,
            )
        ),
        model_group="mkt",
        upstream_model="mkt-s25",
    )
    await provider.submit(comp)
    assert seen[-1] == (
        DRAFT_URL,
        "mkt-key",
        {"draft_task_id": "up-draft-1", "resolution": "1080p", "user_name": "logan"},
    )
    await provider.poll(replace(comp, provider_task_id="c-1"))
    assert seen[-1][0] == "https://video.test/tasks/c-1?user_name=logan"

    called: list[str] = []
    plain = _vid(lambda r: (called.append(str(r.url)), httpx.Response(200))[1], groups=MKT_GROUPS)
    for job, code in (
        (make_enhancement(take), "ENHANCE_NOT_CONFIGURED"),
        (comp, "DRAFT_COMPLETE_NOT_CONFIGURED"),
    ):
        with pytest.raises(ProviderError) as err:
            await plain.submit(job)
        assert (err.value.code, err.value.retryable) == (code, False)
    assert called == []
