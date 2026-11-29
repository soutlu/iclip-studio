from __future__ import annotations

import io
import math
import re
import subprocess
import uuid
import wave
from array import array
from dataclasses import dataclass, replace
from pathlib import Path
from tempfile import TemporaryDirectory

import httpx
import pytest

from iclip.common.final_cut import TargetLocale
from iclip.domains.generation.dubbing import (
    MAX_REFERENCE_MS,
    PROVIDER_NAME,
    DubbingProvider,
    reference_window,
)
from iclip.domains.generation.model_groups import ModelGroup, ModelGroups
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    GenerationJob,
    GenerationOutput,
)
from iclip.domains.generation.provider import ProviderError
from iclip.domains.generation.schemas import (
    DubbedLine,
    DubbingLine,
    DubbingOriginalReference,
    DubbingSpeechSpan,
    DubbingUploadReference,
    DubbingVoiceReference,
    SpeechRequest,
)
from iclip.platform.media.process import ffmpeg_available
from tests.helpers.fetch_url import as_is
from tests.helpers.generation import MemoryObjectStore, make_dubbing, make_job
from tests.helpers.media import synthesize_video

pytestmark = [
    pytest.mark.anyio,
    pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe"),
]

VIDEO_URL = "https://cdn.example.test/iclip/agent/video-masters/take.mp4"
VOICE_URL = "https://cdn.example.test/iclip/agent/uploads/voice.wav"
RATE = 48_000
MS_PER_CHAR = 100
TAIL_MS = 400
LENGTH_TOLERANCE_MS = 50
AUDIBLE_DB = -40.0
SILENT_DB = -60.0


def tone(ms: int, *, frequency: int = 440, silence_ms: int = 0) -> bytes:
    samples = array(
        "h",
        (
            int(12_000 * math.sin(2 * math.pi * frequency * i / RATE))
            for i in range(RATE * ms // 1000)
        ),
    )
    samples.extend([0] * (RATE * silence_ms // 1000))
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(samples.tobytes())
    return buffer.getvalue()


@dataclass(frozen=True, slots=True)
class WavShape:
    channels: int
    rate: int
    duration_ms: int


def wav_shape(content: bytes) -> WavShape:
    with wave.open(io.BytesIO(content), "rb") as source:
        return WavShape(
            channels=source.getnchannels(),
            rate=source.getframerate(),
            duration_ms=round(source.getnframes() * 1000 / source.getframerate()),
        )


@dataclass(frozen=True, slots=True)
class Synthesis:
    text: str
    reference: bytes
    locale: TargetLocale | None
    api_key: str


class CharTimedSynthesizer:
    def __init__(self) -> None:
        self.calls: list[Synthesis] = []

    async def synthesize(
        self, text: str, *, reference: bytes, locale: TargetLocale | None, api_key: str
    ) -> bytes:
        self.calls.append(Synthesis(text=text, reference=reference, locale=locale, api_key=api_key))
        return tone(len(text) * MS_PER_CHAR, silence_ms=TAIL_MS)


class Files:
    def __init__(self, files: dict[str, bytes]) -> None:
        self.files = files
        self.requested: list[str] = []

    def transport(self) -> httpx.MockTransport:
        def handler(request: httpx.Request) -> httpx.Response:
            url = str(request.url)
            self.requested.append(url)
            return (
                httpx.Response(404)
                if url not in self.files
                else httpx.Response(200, content=self.files[url])
            )

        return httpx.MockTransport(handler)


@pytest.fixture(scope="module")
def media_samples() -> dict[str, bytes]:
    with TemporaryDirectory(prefix="dubbing-fixture-") as tmp:
        root = Path(tmp)
        return {
            "video12": synthesize_video(root / "v12.mp4", size="160x120", seconds=12, audio=True),
            "silent6": synthesize_video(root / "s6.mp4", size="160x120", seconds=6, audio=False),
            "voice15": tone(15_000, frequency=220),
            "voice5": tone(5_000, frequency=220),
        }


def take() -> GenerationJob:
    return make_job(status=STATUS_COMPLETED, output=GenerationOutput(url=VIDEO_URL))


async def _nobody_is_grouped(_user_id: uuid.UUID) -> str | None:
    return None


GROUPS = ModelGroups(
    ModelGroup(name="default", video_api_key="vk-default", video_models={}, speech_api_key="dub"),
    (ModelGroup(name="mkt", video_api_key="vk-mkt", video_models={}, speech_api_key="dub-mkt"),),
    group_of=_nobody_is_grouped,
)


def provider(
    files: Files, synthesizer: CharTimedSynthesizer, store: MemoryObjectStore
) -> DubbingProvider:
    return DubbingProvider(
        synthesizer,
        object_store=store,
        fetch_url=as_is,
        model_groups=GROUPS,
        transport=files.transport(),
    )


def line(start_ms: int, end_ms: int, chars: int) -> DubbingLine:
    return DubbingLine(start_ms=start_ms, end_ms=end_ms, text="a" * chars)


def mean_volume_db(path: Path, start_ms: int, end_ms: int) -> float:
    run = subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-nostats",
            "-ss", f"{start_ms / 1000:.3f}", "-t", f"{(end_ms - start_ms) / 1000:.3f}",
            "-i", str(path), "-af", "volumedetect", "-f", "null", "-",
        ],
        check=True,
        capture_output=True,
    )  # fmt: skip
    return float(re.findall(r"mean_volume: (-?[\d.]+) dB", run.stderr.decode())[-1])


def duration_ms(path: Path) -> int:
    probe = subprocess.run(
        [
            "ffprobe", "-v", "error", "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1", str(path),
        ],
        check=True,
        capture_output=True,
    )  # fmt: skip
    return round(float(probe.stdout) * 1000)


async def test_dubbing_line_fitting_slot_end_fade_and_group_keys(
    tmp_path: Path, media_samples: dict[str, bytes]
) -> None:
    lines = [
        line(500, 1_500, 10),
        line(2_500, 3_500, 20),
        line(4_500, 5_000, 30),
        line(6_000, 6_500, 5),
    ]
    job = make_dubbing(
        take(),
        lines,
        duration_ms=8_000,
        reference=DubbingVoiceReference(
            kind="reference_audio", reference_id=uuid.uuid4(), url=VOICE_URL, transcript="你好"
        ),
    )
    files = Files({VOICE_URL: media_samples["voice15"]})
    synthesizer = CharTimedSynthesizer()
    store = MemoryObjectStore()

    submission = await provider(files, synthesizer, store).submit(job)
    assert submission.dubbed_lines == (
        DubbedLine(index=0, speed=1.0, trimmed=False),
        DubbedLine(index=1, speed=1.2, trimmed=False),
        DubbedLine(index=2, speed=1.25, trimmed=True),
        DubbedLine(index=3, speed=1.0, trimmed=False),
    )
    key = f"iclip/agent/generated-dubbing/{job.id}.m4a"
    assert submission.output_url == store.public_url(key)
    content, content_type = store.objects[key]
    assert content_type == "audio/mp4"
    track = tmp_path / "dubbing.m4a"
    track.write_bytes(content)
    assert abs(duration_ms(track) - 8_000) <= LENGTH_TOLERANCE_MS
    assert (
        submission.duration_ms is not None
        and abs(submission.duration_ms - 8_000) <= LENGTH_TOLERANCE_MS
    )
    heard = {
        span: mean_volume_db(track, *span)
        for span in [
            (100, 400),
            (700, 1_300),
            (1_700, 2_400),
            (2_600, 4_000),
            (4_250, 4_450),
            (4_600, 5_400),
            (5_700, 5_900),
            (6_100, 6_400),
            (6_700, 7_900),
        ]
    }
    assert [s for s, db in heard.items() if db > AUDIBLE_DB] == [
        (700, 1_300),
        (2_600, 4_000),
        (4_600, 5_400),
        (5_700, 5_900),
        (6_100, 6_400),
    ]
    assert [s for s, db in heard.items() if db < SILENT_DB] == [
        (100, 400),
        (1_700, 2_400),
        (4_250, 4_450),
        (6_700, 7_900),
    ]
    assert mean_volume_db(track, 5_960, 6_000) < heard[(5_700, 5_900)] - 6
    assert [c.text for c in synthesizer.calls] == [item.text for item in lines]
    assert {c.locale for c in synthesizer.calls} == {"en"}
    assert wav_shape(synthesizer.calls[0].reference) == WavShape(1, RATE, MAX_REFERENCE_MS)
    assert files.requested == [VOICE_URL]

    # Explicit slot_end_ms trims earlier and leaves silence until next line
    slot_job = make_dubbing(
        take(),
        [
            DubbingLine(start_ms=500, end_ms=1_500, text="a" * 20, slot_end_ms=2_000),
            line(4_000, 4_500, 5),
        ],
        duration_ms=6_000,
        reference=DubbingUploadReference(kind="upload", upload_id=uuid.uuid4(), url=VOICE_URL),
    )
    slot_store = MemoryObjectStore()
    slot_sub = await provider(
        Files({VOICE_URL: media_samples["voice5"]}), CharTimedSynthesizer(), slot_store
    ).submit(slot_job)
    assert slot_sub.dubbed_lines == (
        DubbedLine(index=0, speed=1.25, trimmed=True),
        DubbedLine(index=1, speed=1.0, trimmed=False),
    )
    slot_track = tmp_path / "slot.m4a"
    slot_track.write_bytes(
        slot_store.objects[f"iclip/agent/generated-dubbing/{slot_job.id}.m4a"][0]
    )
    assert abs(duration_ms(slot_track) - 6_000) <= LENGTH_TOLERANCE_MS
    slot_heard = {
        span: mean_volume_db(slot_track, *span)
        for span in [(700, 1_800), (2_100, 3_900), (4_100, 4_400), (5_000, 5_900)]
    }
    assert [s for s, db in slot_heard.items() if db > AUDIBLE_DB] == [(700, 1_800), (4_100, 4_400)]
    assert [s for s, db in slot_heard.items() if db < SILENT_DB] == [(2_100, 3_900), (5_000, 5_900)]

    # Group API key routing (mkt vs default)
    for group, expected_key in (("mkt", "dub-mkt"), (None, "dub")):
        g_job = replace(
            make_dubbing(
                take(),
                [line(0, 1_000, 3), line(1_500, 2_500, 3)],
                duration_ms=3_000,
                reference=DubbingUploadReference(
                    kind="upload", upload_id=uuid.uuid4(), url=VOICE_URL
                ),
            ),
            model_group=group,
        )
        g_synth = CharTimedSynthesizer()
        await provider(
            Files({VOICE_URL: media_samples["voice5"]}), g_synth, MemoryObjectStore()
        ).submit(g_job)
        assert [c.api_key for c in g_synth.calls] == [expected_key, expected_key]


async def test_original_voice_reference_window_spans_and_error_guards(
    media_samples: dict[str, bytes],
) -> None:
    lines = [line(500, 1_500, 5), line(6_000, 9_000, 5), line(9_200, 11_800, 5)]
    synth = CharTimedSynthesizer()
    sub = await provider(
        Files({VIDEO_URL: media_samples["video12"]}), synth, MemoryObjectStore()
    ).submit(make_dubbing(take(), lines, duration_ms=12_000))
    window = reference_window(lines, 12_000)
    assert (window.start_ms, window.end_ms) == (6_000, 11_800)
    shape = wav_shape(synth.calls[0].reference)
    assert (shape.channels, shape.rate) == (1, RATE)
    assert abs(shape.duration_ms - (window.end_ms - window.start_ms)) <= LENGTH_TOLERANCE_MS
    assert sub.dubbed_lines is not None and len(sub.dubbed_lines) == 3

    # Explicit speech spans override single short line
    spans = [
        DubbingSpeechSpan(start_ms=500, end_ms=1_500),
        DubbingSpeechSpan(start_ms=6_000, end_ms=9_000),
        DubbingSpeechSpan(start_ms=9_200, end_ms=11_800),
    ]
    span_synth = CharTimedSynthesizer()
    span_sub = await provider(
        Files({VIDEO_URL: media_samples["video12"]}), span_synth, MemoryObjectStore()
    ).submit(
        make_dubbing(
            take(),
            [line(500, 1_500, 5)],
            duration_ms=12_000,
            reference=DubbingOriginalReference(kind="original", spans=spans),
        )
    )
    assert span_sub.dubbed_lines == (DubbedLine(index=0, speed=1.0, trimmed=False),)
    assert (
        abs(wav_shape(span_synth.calls[0].reference).duration_ms - (11_800 - 6_000))
        <= LENGTH_TOLERANCE_MS
    )

    # Too little speech fails before downloading; silent video fails with DUBBING_REFERENCE_SILENT
    short_files = Files({VIDEO_URL: media_samples["video12"]})
    short_synth = CharTimedSynthesizer()
    with pytest.raises(ProviderError) as short_err:
        await provider(short_files, short_synth, MemoryObjectStore()).submit(
            make_dubbing(
                take(),
                [line(0, 1_000, 5), line(5_000, 6_500, 5)],
                duration_ms=12_000,
                provider=PROVIDER_NAME,
            )
        )
    assert (short_err.value.code, short_err.value.retryable) == (
        "DUBBING_REFERENCE_TOO_SHORT",
        False,
    )
    assert short_synth.calls == [] and short_files.requested == []

    silent_synth = CharTimedSynthesizer()
    with pytest.raises(ProviderError) as silent_err:
        await provider(
            Files({VIDEO_URL: media_samples["silent6"]}), silent_synth, MemoryObjectStore()
        ).submit(make_dubbing(take(), [line(0, 4_000, 5)], duration_ms=6_000))
    assert silent_err.value.code == "DUBBING_REFERENCE_SILENT" and silent_synth.calls == []


async def test_speech_synthesis_unbounded_and_limited_speedup_or_trim(
    tmp_path: Path, media_samples: dict[str, bytes]
) -> None:
    def speech(chars: int, *, max_duration_ms: int | None = None) -> GenerationJob:
        return make_job(
            SpeechRequest(
                text="a" * chars,
                reference=DubbingVoiceReference(
                    kind="reference_audio", reference_id=uuid.uuid4(), url=VOICE_URL
                ),
                max_duration_ms=max_duration_ms,
            )
        )

    free_job = speech(20)
    free_files = Files({VOICE_URL: media_samples["voice15"]})
    free_synth = CharTimedSynthesizer()
    free_store = MemoryObjectStore()
    free_sub = await provider(free_files, free_synth, free_store).submit(free_job)
    assert free_sub.dubbed_lines == (DubbedLine(index=0, speed=1.0, trimmed=False),)
    assert (
        free_sub.duration_ms is not None
        and abs(free_sub.duration_ms - 2_400) <= LENGTH_TOLERANCE_MS
    )
    assert free_sub.output_url == free_store.public_url(
        f"iclip/agent/generated-dubbing/{free_job.id}.m4a"
    )
    assert [(c.text, c.locale) for c in free_synth.calls] == [("a" * 20, None)]
    assert wav_shape(free_synth.calls[0].reference).duration_ms == MAX_REFERENCE_MS
    assert free_files.requested == [VOICE_URL]

    for limit_ms, fitted in (
        (2_000, DubbedLine(index=0, speed=1.2, trimmed=False)),
        (1_500, DubbedLine(index=0, speed=1.25, trimmed=True)),
    ):
        lim_job = speech(20, max_duration_ms=limit_ms)
        lim_store = MemoryObjectStore()
        lim_sub = await provider(
            Files({VOICE_URL: media_samples["voice5"]}), CharTimedSynthesizer(), lim_store
        ).submit(lim_job)
        assert lim_sub.dubbed_lines == (fitted,)
        audio = tmp_path / f"speech-{limit_ms}.m4a"
        audio.write_bytes(lim_store.objects[f"iclip/agent/generated-dubbing/{lim_job.id}.m4a"][0])
        assert abs(duration_ms(audio) - limit_ms) <= LENGTH_TOLERANCE_MS
        assert mean_volume_db(audio, 100, 1_300) > AUDIBLE_DB
