from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import httpx
import pytest

from iclip.common.errors import NotFound
from iclip.domains.generation.models import STATUS_COMPLETED, GenerationJob, GenerationOutput
from iclip.domains.generation.processing import FfmpegComposeProvider, LocalClipProcessor
from iclip.domains.generation.provider import ProviderError
from iclip.domains.generation.schemas import ClipStage
from iclip.platform.media.codec import SOFTWARE, MediaCodec
from iclip.platform.media.probe import probe_video
from iclip.platform.media.process import ffmpeg_available
from tests.helpers.fetch_url import as_is, rewriting
from tests.helpers.generation import (
    MemoryObjectStore,
    compose_request,
    make_job,
    video_request,
)
from tests.helpers.media import (
    BROKEN_DECODE,
    CODECS,
    decode_all,
    duration_ms_of,
    keyframes_of,
    local_codec,
    synthesize_video,
)
from tests.helpers.media_server import serving

pytestmark = [
    pytest.mark.anyio,
    pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe"),
]

BASE_URL = "https://example.test/base.mp4"
EDITED_URL = "https://example.test/edited.mp4"
OTHER_URL = "https://example.test/other.mp4"
_FRAME = 0.1


def _client(payloads: dict[str, bytes]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        body = payloads.get(str(request.url))
        return (
            httpx.Response(404)
            if body is None
            else httpx.Response(200, content=body, headers={"content-type": "video/mp4"})
        )

    return httpx.MockTransport(handler)


@pytest.fixture(scope="module")
def sources() -> dict[str, bytes]:
    with TemporaryDirectory(prefix="clip-fixture-") as tmp:
        root = Path(tmp)
        return {
            BASE_URL: synthesize_video(root / "base.mp4", size="320x240", seconds=4, audio=True),
            EDITED_URL: synthesize_video(
                root / "edited.mp4", size="480x360", seconds=2, audio=False
            ),
        }


@dataclass
class _Stages:
    seen: list[ClipStage] = field(default_factory=list)
    live: bool = True
    broken: bool = False

    async def report(self, job_id: uuid.UUID, stage: ClipStage) -> bool:
        self.seen.append(stage)
        if self.broken:
            raise RuntimeError("数据库连接抖了一下")
        return self.live


async def _compose(
    segments: list[dict[str, Any]],
    transport: httpx.AsyncBaseTransport | None,
    *,
    base_url: str = BASE_URL,
    stages: _Stages | None = None,
    codec: MediaCodec = SOFTWARE,
    fetch_url: Callable[[str], str] = as_is,
) -> tuple[str, bytes]:
    store = MemoryObjectStore()
    base = make_job(video_request(), status=STATUS_COMPLETED, output=GenerationOutput(url=base_url))

    async def record_of(job_id: uuid.UUID) -> GenerationJob:
        if job_id != base.id:
            raise NotFound("没有这条记录")
        return base

    provider = FfmpegComposeProvider(
        LocalClipProcessor(
            object_store=store,
            codec=codec,
            fetch_url=fetch_url,
            concurrency=1,
            transport=transport,
        ),
        report_stage=(stages or _Stages()).report,
        record_of=record_of,
    )
    submission = await provider.submit(
        make_job(compose_request(segments=segments), provider="ffmpeg", source_job_id=base.id)
    )
    assert submission.output_url is not None
    key, (content, _) = next(iter(store.objects.items()))
    assert submission.duration_ms == await duration_ms_of(content)
    return key, content


async def _profile(content: bytes) -> tuple[int, int, Fraction, bool]:
    with TemporaryDirectory(prefix="clip-probe-") as tmp:
        path = Path(tmp) / "out.mp4"
        path.write_bytes(content)
        profile = await probe_video(path)
    return profile.width, profile.height, Fraction(profile.frame_rate), profile.has_audio


def _assert_keyframes(actual: list[float], expected: list[float]) -> None:
    assert len(actual) == len(expected), f"关键帧 {actual}，应为 {expected}"
    for got, want in zip(actual, expected, strict=True):
        assert abs(got - want) <= _FRAME + 1e-6, f"关键帧 {actual}，应为 {expected}"


async def test_compose_base_profile_open_ends_tail_skip_and_rewritten_downloads(
    sources: dict[str, bytes],
) -> None:
    # Basic splice: takes base profile & audio track; stores under video-masters/
    key, content = await _compose(
        [
            {"url": BASE_URL, "start": 0, "end": 1},
            {"url": EDITED_URL, "start": 0.3, "end": 1.7},
            {"url": BASE_URL, "start": 3, "end": 4},
        ],
        _client(sources),
    )
    assert key.startswith("iclip/agent/video-masters/")
    assert 3100 <= await duration_ms_of(content) <= 3700
    assert await _profile(content) == (320, 240, 10, True)

    # Open ends, tail-at-end skip, and rewritten internal URL downloads
    _, open_content = await _compose(
        [
            {"url": BASE_URL, "start": 0, "end": 1},
            {"url": EDITED_URL, "start": 0},
            {"url": BASE_URL, "start": 3},
        ],
        _client(sources),
    )
    assert 3800 <= await duration_ms_of(open_content) <= 4200

    base_ms = await duration_ms_of(sources[BASE_URL])
    _, skipped_tail = await _compose(
        [
            {"url": BASE_URL, "start": 0, "end": 2},
            {"url": EDITED_URL, "start": 0},
            {"url": BASE_URL, "start": base_ms / 1000},
        ],
        _client(sources),
    )
    assert 3800 <= await duration_ms_of(skipped_tail) <= 4200

    to_internal = rewriting("https://example.test", "https://iclip.oss-internal.test")
    internal_only = {to_internal(url): body for url, body in sources.items()}
    _, rewritten = await _compose(
        [
            {"url": BASE_URL, "start": 0, "end": 1},
            {"url": EDITED_URL, "start": 0.3, "end": 1.7},
            {"url": BASE_URL, "start": 3, "end": 4},
        ],
        _client(internal_only),
        fetch_url=to_internal,
    )
    assert 3100 <= await duration_ms_of(rewritten) <= 3700


async def test_compose_cross_source_and_excluded_base_profile_and_unreachable_errors() -> None:
    with TemporaryDirectory(prefix="clip-fixture-") as tmp:
        root = Path(tmp)
        silent_base = synthesize_video(
            root / "sbase.mp4", size="320x240", rate=10, seconds=2, audio=False
        )
        audio_other = synthesize_video(
            root / "aother.mp4", size="480x360", rate=25, seconds=4, audio=True
        )
        audio_base = synthesize_video(
            root / "abase.mp4", size="320x240", rate=10, seconds=2, audio=True
        )
        silent_other = synthesize_video(
            root / "sother.mp4", size="480x360", rate=25, seconds=3, audio=False
        )

    # Cross-source composite takes base resolution/fps and keeps audio from contributing clip
    _, cross = await _compose(
        [
            {"url": BASE_URL, "start": 0, "end": 1},
            {"url": OTHER_URL, "start": 0, "end": 3},
            {"url": BASE_URL, "start": 1},
        ],
        _client({BASE_URL: silent_base, OTHER_URL: audio_other}),
    )
    assert 4800 <= await duration_ms_of(cross) <= 5200
    assert await _profile(cross) == (320, 240, 10, True)

    # Base left out of segments still sets profile via probe; missing base/source fails non-retryably
    public = "https://cdn.test"
    async with serving({"base.mp4": audio_base, "other.mp4": silent_other}) as server:
        _, excluded = await _compose(
            [
                {"url": f"{public}/other.mp4", "start": 0, "end": 1},
                {"url": f"{public}/other.mp4", "start": 2},
            ],
            None,
            base_url=f"{public}/base.mp4",
            fetch_url=rewriting(public, server.base_url),
        )
        assert 1800 <= await duration_ms_of(excluded) <= 2200
        assert await _profile(excluded) == (320, 240, 10, False)

        with pytest.raises(ProviderError) as unprobeable:
            await _compose(
                [{"url": server.url("other.mp4"), "start": 0}],
                None,
                base_url=server.url("missing.mp4"),
            )
        assert (unprobeable.value.code, unprobeable.value.retryable) == (
            "MEDIA_SOURCE_UNREACHABLE",
            False,
        )

    with pytest.raises(ProviderError) as unreachable:
        await _compose(
            [{"url": BASE_URL, "start": 0, "end": 1}, {"url": EDITED_URL, "start": 0}],
            _client({}),
        )
    assert (unreachable.value.code, unreachable.value.retryable) == (
        "MEDIA_SOURCE_UNREACHABLE",
        False,
    )


async def test_compose_stage_reporting_and_decode_option_placement(
    sources: dict[str, bytes],
) -> None:
    segs = [{"url": BASE_URL, "start": 0, "end": 1}, {"url": EDITED_URL, "start": 0}]

    normal = _Stages()
    await _compose(segs, _client(sources), stages=normal)
    assert normal.seen == ["fetching", "processing", "uploading"]

    for stages in (_Stages(live=False), _Stages(broken=True)):
        key, content = await _compose(segs, _client(sources), stages=stages)
        assert stages.seen == ["fetching"]
        assert key.startswith("iclip/agent/video-masters/") and await duration_ms_of(content) > 0

    with pytest.raises(ProviderError) as caught:
        await _compose(segs, _client(sources), codec=BROKEN_DECODE)
    assert caught.value.code == "MEDIA_PROCESS_FAILED" and "no-such-accel" in str(caught.value)


@pytest.fixture(scope="module")
def keyframe_sources() -> tuple[dict[str, bytes], dict[str, bytes]]:
    with TemporaryDirectory(prefix="clip-fixture-") as tmp:
        root = Path(tmp)
        keyed = {
            BASE_URL: synthesize_video(
                root / "base.mp4",
                size="320x240",
                seconds=4,
                audio=True,
                keyframes=[0, 0.6, 1.3, 2.2, 3.4],
            ),
            EDITED_URL: synthesize_video(
                root / "edited.mp4",
                size="480x360",
                seconds=2,
                audio=False,
                keyframes=[0, 1.6],
                flip_at=1.25,
            ),
        }
        long_src = {
            BASE_URL: synthesize_video(
                root / "long_base.mp4", size="160x120", seconds=28, audio=False, keyframes=[0]
            ),
            EDITED_URL: synthesize_video(
                root / "long_edited.mp4", size="160x120", seconds=2, audio=False, keyframes=[0]
            ),
        }
        return keyed, long_src


@pytest.mark.parametrize("codec_name", list(CODECS))
async def test_compose_keyframes_follow_sources_and_long_stretches_across_codecs(
    codec_name: str, keyframe_sources: tuple[dict[str, bytes], dict[str, bytes]]
) -> None:
    codec = local_codec(codec_name)
    keyed_sources, long_sources = keyframe_sources
    _, content = await _compose(
        [
            {"url": BASE_URL, "start": 0, "end": 1},
            {"url": EDITED_URL, "start": 0},
            {"url": BASE_URL, "start": 3},
        ],
        _client(keyed_sources),
        codec=codec,
    )
    _assert_keyframes(await keyframes_of(content), [0, 0.6, 1.0, 2.6, 3.0, 3.4])
    assert (await _profile(content))[3]
    await decode_all(content, codec)

    _, long_out = await _compose(
        [{"url": BASE_URL, "start": 0, "end": 27}, {"url": EDITED_URL, "start": 0}],
        _client(long_sources),
        codec=codec,
    )
    _assert_keyframes(await keyframes_of(long_out), [0, 27.0])
