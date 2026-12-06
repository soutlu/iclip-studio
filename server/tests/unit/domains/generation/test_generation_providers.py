from __future__ import annotations

import json
import uuid
from collections.abc import Callable
from dataclasses import replace
from typing import Any, get_args

import httpx
import pytest
from structlog.testing import capture_logs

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
REFS = ["https://cdn.test/a.png", "https://cdn.test/b.png"]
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


NOOP = _js({}, status=500)


class VideoUpstream:
    """Records every request as (url, api key, JSON body) and answers submits and polls."""

    def __init__(self) -> None:
        self.sent: list[tuple[str, str | None, dict[str, Any]]] = []

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.sent.append(
            (
                str(req.url),
                req.headers.get("x-api-key"),
                json.loads(req.content) if req.content else {},
            )
        )
        if req.method == "GET":
            return httpx.Response(200, json={"status": "succeeded", "result": OK_RES})
        return httpx.Response(200, json={"task_id": "t-1"})


@pytest.fixture
def upstream() -> VideoUpstream:
    return VideoUpstream()


@pytest.fixture
def full(upstream: VideoUpstream) -> HttpVideoProvider:
    return _vid(
        upstream,
        replace(VSET, enhance_submit_url=ENHANCE_URL, draft_complete_url=DRAFT_URL),
        MKT_GROUPS,
    )


@pytest.mark.parametrize(
    "audio",
    [
        pytest.param(True, id="audio-on"),
        pytest.param(False, id="audio-off"),
        pytest.param(None, id="audio-unset"),
    ],
)
async def test_video_submit_sends_protocol_payload_and_key(
    full: HttpVideoProvider, upstream: VideoUpstream, audio: bool | None
) -> None:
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
    url, key, body = upstream.sent[-1]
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
        "task_source",
        "env",
    }
    assert (body["task_source"], body["env"]) == ("iclip_agent", "prod")


async def test_video_submit_forwards_the_assembled_prompt_and_options_but_not_the_shot(
    full: HttpVideoProvider, upstream: VideoUpstream
) -> None:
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
    b = upstream.sent[-1][2]
    assert (b["prompt"], b["resolution"], b["provider_options"]) == (
        SHOT_PROMPT,
        "1440p-SR",
        {"output_format": "mov"},
    )
    assert "shot" not in b


async def test_a_draft_goes_to_the_generation_address_with_its_option_and_group_model(
    full: HttpVideoProvider, upstream: VideoUpstream
) -> None:
    draft = replace(
        make_job(video_request(resolution="480p", provider_options={"draft": True})),
        model_group="mkt",
        upstream_model="mkt-s25",
    )
    await full.submit(draft)
    url, _, db = upstream.sent[-1]
    assert (url, db["model"], db["resolution"], db["provider_options"]) == (
        VSET.submit_url,
        "mkt-s25",
        "480p",
        {"draft": True},
    )
    assert "draft_job_id" not in db and "draft_task_id" not in db


def refused(req: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("refused", request=req)


def hung(req: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout("timed out", request=req)


def h503(_r: httpx.Request) -> httpx.Response:
    return httpx.Response(503, text="down")


def h400(_r: httpx.Request) -> httpx.Response:
    return httpx.Response(400, text="bad")


@pytest.mark.parametrize(
    ("handler", "is_poll", "code", "retry"),
    [
        pytest.param(refused, False, "PROVIDER_UNREACHABLE", True, id="submit-refused"),
        pytest.param(hung, False, "PROVIDER_RESULT_UNKNOWN", False, id="submit-timeout"),
        pytest.param(hung, True, "PROVIDER_UNREACHABLE", True, id="poll-timeout"),
        pytest.param(h503, False, "PROVIDER_SERVER_ERROR", True, id="server-error"),
        pytest.param(h400, False, "PROVIDER_REJECTED", False, id="client-error"),
    ],
)
async def test_video_upstream_failures_map_to_a_code_and_retryability(
    handler: Handler, is_poll: bool, code: str, retry: bool
) -> None:
    with pytest.raises(ProviderError) as err:
        await (
            _vid(handler).poll(make_job(provider_task_id="t-1"))
            if is_poll
            else _vid(handler).submit(make_job())
        )
    assert (err.value.code, err.value.retryable) == (code, retry)


def polled_job() -> GenerationJob:
    return make_job(video_request(user_name="designer-zhang"), provider_task_id="t/1")


async def test_video_poll_escapes_the_task_id_and_asks_with_the_requests_user_name() -> None:
    urls: list[str] = []
    assert (
        await _vid(
            lambda r: (urls.append(str(r.url)), httpx.Response(200, json={"status": "running"}))[1]
        ).poll(polled_job())
    ).outcome == "running"
    assert urls == ["https://video.test/tasks/t%2F1?user_name=designer-zhang"]


async def test_video_poll_takes_the_measured_output_duration() -> None:
    done = await _vid(
        _js(
            {
                "status": "succeeded",
                "result": OK_RES | {"output_duration_seconds": 10.041667, "duration_ms": 45000},
            }
        )
    ).poll(polled_job())
    assert (done.output_url, done.watermark_output_url, done.duration_ms) == (
        OK_RES["output_url"],
        OK_RES["watermark_output_url"],
        10042,
    )


@pytest.mark.parametrize(
    "bad_dur",
    [
        pytest.param(None, id="missing"),
        pytest.param(0, id="zero"),
        pytest.param(-1.5, id="negative"),
        pytest.param("10", id="string"),
        pytest.param(True, id="bool"),
        pytest.param(1e306, id="huge-float"),
        pytest.param(10**400, id="huge-int"),
    ],
)
async def test_video_poll_with_missing_or_unusable_output_duration_still_succeeds(
    bad_dur: object,
) -> None:
    res: dict[str, object] = dict(OK_RES)
    if bad_dur is not None:
        res["output_duration_seconds"] = bad_dur
    p = await _vid(_js({"status": "succeeded", "result": res})).poll(polled_job())
    assert (p.outcome, p.duration_ms) == ("succeeded", None)


@pytest.mark.parametrize(
    ("input_tokens", "output_tokens"),
    [
        pytest.param(1200, 85000, id="both"),
        pytest.param(0, 85000, id="zero-input"),
    ],
)
async def test_video_poll_takes_the_token_counts(input_tokens: int, output_tokens: int) -> None:
    res = OK_RES | {"input_tokens": input_tokens, "output_tokens": output_tokens}
    with capture_logs() as logs:
        p = await _vid(_js({"status": "succeeded", "result": res})).poll(polled_job())
    assert (p.outcome, p.input_tokens, p.output_tokens) == (
        "succeeded",
        input_tokens,
        output_tokens,
    )
    assert logs == []


async def test_video_poll_without_token_counts_succeeds_quietly() -> None:
    with capture_logs() as logs:
        p = await _vid(_js({"status": "succeeded", "result": OK_RES})).poll(polled_job())
    assert (p.outcome, p.input_tokens, p.output_tokens) == ("succeeded", None, None)
    assert logs == []


@pytest.mark.parametrize(
    "tokens",
    [
        pytest.param({"input_tokens": 1200}, id="only-input"),
        pytest.param({"output_tokens": 85000}, id="only-output"),
        pytest.param({"input_tokens": True, "output_tokens": 85000}, id="bool"),
        pytest.param({"input_tokens": 1200, "output_tokens": -1}, id="negative"),
        pytest.param({"input_tokens": 1200.0, "output_tokens": 85000}, id="float"),
        pytest.param({"input_tokens": 1200, "output_tokens": "85000"}, id="string"),
        pytest.param({"input_tokens": None, "output_tokens": 85000}, id="null"),
        pytest.param({"input_tokens": 1200, "output_tokens": 2**63}, id="beyond-bigint"),
    ],
)
async def test_video_poll_with_partial_or_unusable_token_counts_still_succeeds(
    tokens: dict[str, object],
) -> None:
    res = OK_RES | tokens
    with capture_logs() as logs:
        p = await _vid(_js({"status": "succeeded", "result": res})).poll(polled_job())
    assert (p.outcome, p.output_url, p.input_tokens, p.output_tokens) == (
        "succeeded",
        OK_RES["output_url"],
        None,
        None,
    )
    assert [log["log_level"] for log in logs] == ["warning"]


@pytest.mark.parametrize(
    ("err_body", "exp_msg"),
    [
        pytest.param({"code": "NSFW", "message": "被拦了"}, "被拦了", id="message"),
        pytest.param(
            {"code": "PROVIDER_ERROR", "upstream_message": "最大时长为 15 秒。"},
            "最大时长为 15 秒。",
            id="upstream-message",
        ),
    ],
)
async def test_video_poll_preserves_upstream_error_message(
    err_body: dict[str, str], exp_msg: str
) -> None:
    f = await _vid(_js({"status": "failed", "error": err_body})).poll(polled_job())
    assert (f.outcome, f.error_code, f.error_message) == ("failed", err_body["code"], exp_msg)


async def test_video_poll_rejects_unknown_status() -> None:
    with pytest.raises(ProviderError, match="没见过的视频生成状态"):
        await _vid(_js({"status": "moderating"})).poll(polled_job())


@pytest.mark.parametrize(
    ("bad_res", "missing"),
    [
        pytest.param({}, "result.output_url / result.watermark_output_url", id="both-missing"),
        pytest.param(
            {"output_url": "https://cdn.test/v.mp4"},
            "result.watermark_output_url",
            id="watermark-missing",
        ),
        pytest.param(
            {"output_url": "http://", "watermark_output_url": "https://cdn.test/wm.mp4"},
            "result.output_url",
            id="hostless-output",
        ),
    ],
)
async def test_video_poll_rejects_success_without_both_outputs(
    bad_res: dict[str, str], missing: str
) -> None:
    with pytest.raises(ProviderError) as out_err:
        await _vid(_js({"status": "succeeded", "result": bad_res})).poll(polled_job())
    assert out_err.value.code == "PROVIDER_OUTPUT_MISSING" and missing in str(out_err.value)


class ImageGateway:
    """Records image submits as (url, JSON body) and serves the generated file."""

    def __init__(self) -> None:
        self.seen: list[tuple[str, dict[str, Any]]] = []

    def answering(self, ext: str, ctype: str) -> Handler:
        def h(req: httpx.Request) -> httpx.Response:
            if req.method == "POST":
                self.seen.append((str(req.url), json.loads(req.content)))
                return httpx.Response(
                    200,
                    json={"success": True, "output_sign_str": f"https://image.test/o.{ext}?s=1"},
                )
            return httpx.Response(200, content=b"IMG", headers={"content-type": ctype})

        return h


@pytest.fixture
def gateway() -> ImageGateway:
    return ImageGateway()


def gpt_provider(gateway: ImageGateway) -> GatewayImageProvider:
    return _img(
        GPT_IMAGE_2_5,
        gateway.answering("png", "image/png"),
        "openai/gpt-image-2.5-flare-developer",
        edit="edit",
    )


async def test_image_generation_rehosts_result_and_returns_stable_url(
    gateway: ImageGateway,
) -> None:
    store = MemoryObjectStore()
    nano = _img(NANO_BANANA_PRO, gateway.answering("png", "image/png"), store=store)
    t2i = make_job(image_request(channel="pro"))
    sub = await nano.submit(t2i)
    key = MEDIA_PATHS.generated_image(job_id=t2i.id, ext="png")
    assert (sub.output_url, sub.provider_status, store.objects[key]) == (
        f"{store.base}/{key}",
        "succeeded",
        (b"IMG", "image/png"),
    )


async def test_image_edit_sends_the_channel_and_the_urls_in_the_order_the_caller_gave(
    gateway: ImageGateway,
) -> None:
    nano = _img(NANO_BANANA_PRO, gateway.answering("png", "image/png"))
    await nano.submit(make_job(image_request(channel="dev", reference_image_urls=REFS)))
    assert (
        gateway.seen[-1][0],
        gateway.seen[-1][1]["channel"],
        gateway.seen[-1][1]["input_str_list"],
        gateway.seen[-1][1]["task_source"],
    ) == (
        "https://image.test/nano-banana-pro/image-edit",
        "dev",
        REFS,
        "iclip_agent",
    )


async def test_seedream_sends_a_pixel_size_and_no_channel(gateway: ImageGateway) -> None:
    sd_store = MemoryObjectStore()
    sd = _img(
        SEEDREAM_V5_PRO, gateway.answering("jpg", "image/jpeg"), "seedrance5.0pro", store=sd_store
    )
    sd_job = make_job(image_request(aspect_ratio="9:16", resolution="2k"))
    sd_sub = await sd.submit(sd_job)
    assert (sd_sub.provider_task_id, gateway.seen[-1][1]["size"]) == (str(sd_job.id), "1584*2816")
    assert (
        "channel" not in gateway.seen[-1][1]
        and sd_sub.output_url
        == f"{sd_store.base}/{MEDIA_PATHS.generated_image(job_id=sd_job.id, ext='jpg')}"
    )


async def test_seedream_with_references_uses_the_edit_endpoint_in_order(
    gateway: ImageGateway,
) -> None:
    sd = _img(SEEDREAM_V5_PRO, gateway.answering("jpg", "image/jpeg"), "seedrance5.0pro")
    await sd.submit(make_job(image_request(reference_image_urls=REFS)))
    assert (gateway.seen[-1][0], gateway.seen[-1][1]["input_str_list"]) == (
        "https://image.test/seedrance5.0pro/image-edit",
        REFS,
    )


@pytest.mark.parametrize("ratio", get_args(IMAGE_ASPECT_RATIOS))
async def test_every_gpt_image_size_follows_the_upstream_rule(
    gateway: ImageGateway, ratio: str
) -> None:
    await gpt_provider(gateway).submit(make_job(image_request(aspect_ratio=ratio, resolution="2k")))
    w, h = (int(p) for p in str(gateway.seen[-1][1]["size"]).split("x"))
    rw, rh = (int(p) for p in ratio.split(":"))
    assert (
        w % 16 == 0
        and h % 16 == 0
        and abs(w / h - rw / rh) < 0.01 * rw / rh
        and max(w, h) <= 3840
        and min(w, h) <= 2160
    )


async def test_gpt_image_sends_auto_quality(gateway: ImageGateway) -> None:
    await gpt_provider(gateway).submit(make_job(image_request(resolution="2k")))
    assert gateway.seen[-1][1]["quality"] == "auto"


async def test_gpt_image_with_references_uses_its_edit_route(gateway: ImageGateway) -> None:
    await gpt_provider(gateway).submit(
        make_job(image_request(aspect_ratio="3:4", resolution="2k", reference_image_urls=REFS))
    )
    assert (
        gateway.seen[-1][0],
        gateway.seen[-1][1]["size"],
        gateway.seen[-1][1]["input_str_list"],
    ) == (
        "https://image.test/openai/gpt-image-2.5-flare-developer/edit",
        "1536x2048",
        REFS,
    )


async def test_image_never_retries_a_timed_out_submit() -> None:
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


async def test_image_response_without_a_downloadable_url_is_output_missing() -> None:
    with pytest.raises(ProviderError) as err:
        await _img(
            NANO_BANANA_PRO,
            _js({"success": True, "output_sign_str": "https:///a", "output_str": "file:///a"}),
        ).submit(make_job(image_request(channel="dev")))
    assert err.value.code == "PROVIDER_OUTPUT_MISSING"


async def test_nano_refuses_to_send_a_null_channel() -> None:
    with pytest.raises(ProviderError, match="没有渠道"):
        await _img(NANO_BANANA_PRO, NOOP).submit(make_job(image_request(channel=None)))


async def test_gpt_image_refuses_a_tier_it_does_not_declare() -> None:
    with pytest.raises(ProviderError) as err:
        await _img(GPT_IMAGE_2_5, NOOP).submit(
            make_job(image_request(aspect_ratio="9:16", resolution="1k"))
        )
    assert err.value.code == "PROVIDER_SIZE_UNSUPPORTED"


@pytest.mark.parametrize(
    "model",
    [pytest.param(NANO_BANANA_PRO, id="nano"), pytest.param(SEEDREAM_V5_PRO, id="seedream")],
)
async def test_image_has_no_polling_phase(model: GatewayImageModel) -> None:
    with pytest.raises(ProviderError, match="没有轮询阶段") as pe:
        await _img(model, NOOP).poll(make_job(image_request()))
    assert (pe.value.code, pe.value.retryable) == ("PROVIDER_POLL_UNSUPPORTED", False)


@pytest.mark.parametrize(
    ("provider", "job"),
    [
        pytest.param(_vid(NOOP), make_job(image_request()), id="video"),
        pytest.param(_img(NANO_BANANA_PRO, NOOP), make_job(video_request()), id="nano"),
        pytest.param(_img(SEEDREAM_V5_PRO, NOOP), make_job(compose_request()), id="seedream"),
        pytest.param(
            FfmpegComposeProvider(_local(), report_stage=_stage, record_of=_no_rec),
            make_job(video_request()),
            id="compose",
        ),
    ],
)
async def test_every_provider_reports_a_misrouted_job_with_one_code(
    provider: GenerationProvider, job: GenerationJob
) -> None:
    with pytest.raises(ProviderError) as mismatch:
        await provider.submit(job)
    assert (mismatch.value.code, mismatch.value.retryable) == ("PROVIDER_KIND_MISMATCH", False)


def finished_take() -> GenerationJob:
    return make_job(
        video_request(resolution="720p"),
        status="completed",
        output=GenerationOutput(
            url="https://cdn.test/take.mp4", watermark_url="https://cdn.test/take-wm.mp4"
        ),
    )


def finished_film() -> GenerationJob:
    return make_job(
        whole_film_request(uuid.uuid4()),
        status="completed",
        output=GenerationOutput(url="https://cdn.test/film.mp4"),
    )


def draft_completion() -> GenerationJob:
    return replace(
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


@pytest.mark.parametrize(
    "source",
    [pytest.param(finished_take, id="video"), pytest.param(finished_film, id="whole-film")],
)
async def test_an_enhancement_goes_to_its_own_address_with_the_upstream_body(
    full: HttpVideoProvider, upstream: VideoUpstream, source: Callable[[], GenerationJob]
) -> None:
    origin = source()
    await full.submit(make_enhancement(origin, "1080p"))
    assert upstream.sent[-1] == (
        ENHANCE_URL,
        "secret-key",
        {
            "model": "video-enhance",
            "resolution": "1080p",
            "fps": 30,
            "video_url": origin.output.url,
            "user_name": "logan",
            "task_source": "iclip_agent",
            "env": "prod",
        },
    )


async def test_an_enhancement_without_a_frame_rate_does_not_send_one(
    full: HttpVideoProvider, upstream: VideoUpstream
) -> None:
    enh = make_enhancement(finished_take())
    assert isinstance(enh.request, VideoEnhanceRequest)
    await full.submit(replace(enh, request=enh.request.model_copy(update={"fps": None})))
    assert "fps" not in upstream.sent[-1][2]


async def test_an_enhancement_is_polled_like_a_take(
    full: HttpVideoProvider, upstream: VideoUpstream
) -> None:
    assert (
        await full.poll(replace(make_enhancement(finished_film()), provider_task_id="e/1"))
    ).outcome == "succeeded"
    assert upstream.sent[-1][0] == "https://video.test/tasks/e%2F1?user_name=logan"


async def test_a_draft_completion_sends_exactly_the_five_keys_upstream_accepts(
    full: HttpVideoProvider, upstream: VideoUpstream
) -> None:
    await full.submit(draft_completion())
    assert upstream.sent[-1] == (
        DRAFT_URL,
        "mkt-key",
        {
            "draft_task_id": "up-draft-1",
            "resolution": "1080p",
            "user_name": "logan",
            "task_source": "iclip_agent",
            "env": "prod",
        },
    )


async def test_a_draft_completion_is_polled_like_a_take_with_the_drafts_user_name(
    full: HttpVideoProvider, upstream: VideoUpstream
) -> None:
    await full.poll(replace(draft_completion(), provider_task_id="c-1"))
    assert upstream.sent[-1][0] == "https://video.test/tasks/c-1?user_name=logan"


@pytest.mark.parametrize(
    ("job", "code"),
    [
        pytest.param(
            lambda: make_enhancement(finished_take()), "ENHANCE_NOT_CONFIGURED", id="enhancement"
        ),
        pytest.param(draft_completion, "DRAFT_COMPLETE_NOT_CONFIGURED", id="draft-completion"),
    ],
)
async def test_a_job_without_its_address_fails_for_good_without_calling_out(
    job: Callable[[], GenerationJob], code: str
) -> None:
    called: list[str] = []
    plain = _vid(lambda r: (called.append(str(r.url)), httpx.Response(200))[1], groups=MKT_GROUPS)
    with pytest.raises(ProviderError) as err:
        await plain.submit(job())
    assert (err.value.code, err.value.retryable) == (code, False)
    assert called == []
