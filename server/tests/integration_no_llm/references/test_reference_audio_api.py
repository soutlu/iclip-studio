from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import GenerationJob, GenerationOutput
from iclip.domains.references.models import PEAK_BUCKETS
from iclip.platform.media.process import ffmpeg_available
from tests.helpers.app import (
    OBJECT_STORE_KEYS,
    TEST_OBJECT_STORE,
    make_client,
    make_runtime_config,
)
from tests.helpers.auth import set_roles_in_db
from tests.helpers.generation import MemoryObjectStore, make_job, make_music, video_request
from tests.helpers.media import synthesize_padded_music
from tests.helpers.media_server import serving
from tests.helpers.references import FIXED_PEAKS, FixedMeasurements, upload_audio
from tests.helpers.runtime_backed import build_backed_app

PASSWORD = "password-123"
URL = "/references/audios"
MUSIC_URL = "https://cdn.example.test/iclip/agent/generated-audio/m.wav"
NO_TRAITS: dict[str, Any] = {
    "gender": None,
    "age": None,
    "scenarios": [],
    "mood": None,
    "genre": None,
    "bpm": None,
    "sfxCategory": None,
}
TRAIT_KEYS = tuple(NO_TRAITS)


@pytest.fixture
def bucket() -> MemoryObjectStore:
    return MemoryObjectStore()


@pytest.fixture
def durations() -> FixedMeasurements:
    return FixedMeasurements({MUSIC_URL: 95_000})


@pytest.fixture
async def http(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    bucket: MemoryObjectStore,
    durations: FixedMeasurements,
) -> AsyncGenerator[httpx.AsyncClient]:
    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    app: FastAPI = build_backed_app(
        make_runtime_config(object_store=TEST_OBJECT_STORE),
        engine=engine,
        object_store=bucket,
        reference_audio_measure=durations,
    )
    async with make_client(app) as client:
        yield client


async def login_as(client: httpx.AsyncClient, pg_url: str, username: str, role: str) -> uuid.UUID:
    email = f"{username}@example.com"
    created = await client.post(
        "/auth/register", json={"email": email, "password": PASSWORD, "username": username}
    )
    if created.status_code == 201:
        await set_roles_in_db(pg_url, email, [role])
    logged_in = await client.post("/auth/login", data={"username": username, "password": PASSWORD})
    assert logged_in.status_code == 204, logged_in.text
    return uuid.UUID((await client.get("/users/me")).json()["user"]["id"])


async def own_audio(
    http: httpx.AsyncClient, bucket: MemoryObjectStore, durations: FixedMeasurements, ms: int
) -> str:
    upload_id, url = await upload_audio(http, bucket)
    durations.durations[url] = ms
    return upload_id


def voice(upload_id: str, **fields: Any) -> dict[str, Any]:
    return {"uploadId": upload_id, "title": "温柔女声", "audioKind": "voice", **fields}


async def finished(engine: AsyncEngine, job: GenerationJob, url: str) -> GenerationJob:
    repo = SqlGenerationRepository(engine)
    created = await repo.create(job)
    await repo.mark_completed(
        created.id, output=GenerationOutput(url=url), provider_status="succeeded"
    )
    return created


async def test_audio_auth_sources_length_bounds_and_malformed_bodies(
    http: httpx.AsyncClient,
    pg_url: str,
    engine: AsyncEngine,
    bucket: MemoryObjectStore,
    durations: FixedMeasurements,
) -> None:
    for path in (URL, f"{URL}/filters", f"{URL}/{uuid.uuid4()}"):
        assert (await http.get(path)).status_code == 401

    maya = await login_as(http, pg_url, "maya", "editor")

    # Length bounds and unmeasurable duration checks
    for audio_kind, ms, expected in (
        ("voice", 2_000, 422),
        ("voice", 3_000, 201),
        ("voice", 30_000, 201),
        ("voice", 31_000, 422),
        ("bgm", 31_000, 201),
        ("sfx", 500, 201),
        ("voice", None, 422),
    ):
        before = (await http.get(URL)).json()["total"]
        uid, url = await upload_audio(http, bucket)
        if ms is not None:
            durations.durations[url] = ms
        res = await http.post(URL, json=voice(uid, audioKind=audio_kind))
        assert res.status_code == expected, (audio_kind, ms, res.text)
        if expected == 422:
            assert (await http.get(URL)).json()["total"] == before

    # Malformed request bodies
    valid_uid = await own_audio(http, bucket, durations, 5_000)
    for bad in (
        {"audioKind": "bgm", "transcript": "这句不该有"},
        {"audioKind": "piano"},
        {"title": "   "},
        {"sourceJobId": str(uuid.uuid4())},
        {"locale": "ja"},
        {"mood": "warm"},
        {"sfxCategory": "ui"},
        {"audioKind": "bgm", "gender": "female"},
        {"audioKind": "sfx", "bpm": 100},
        {"scenarios": ["social", "trailers", "wellness"]},
        {"scenarios": ["social", "social"]},
        {"audioKind": "bgm", "bpm": 301},
    ):
        assert (await http.post(URL, json=voice(valid_uid, **bad))).status_code == 422, bad

    # Own upload creates distinct reference audios with measured length and peaks
    upload_id = await own_audio(http, bucket, durations, 12_340)
    created = await http.post(
        URL, json=voice(upload_id, description="门店口播", locale="zh", transcript="欢迎光临")
    )
    again = await http.post(URL, json=voice(upload_id))
    assert created.status_code == 201 and again.status_code == 201
    body = created.json()
    assert {key: body[key] for key in ("title", "description", "durationMs")} == {
        "title": "温柔女声",
        "description": "门店口播",
        "durationMs": 12_340,
    }
    assert (body["audioKind"], body["locale"], body["transcript"]) == ("voice", "zh", "欢迎光临")
    assert body["peaks"] == list(FIXED_PEAKS)
    assert {key: body[key] for key in TRAIT_KEYS} == NO_TRAITS
    assert (body["uploadId"], body["sourceJobId"], body["userName"], body["canEdit"]) == (
        upload_id,
        None,
        "maya",
        True,
    )
    assert again.json()["id"] != body["id"]

    # Finished music job succeeds; non-music job & non-audio/missing/others' uploads are 404
    music = await finished(engine, make_music(owner_user_id=maya, conversation_id=None), MUSIC_URL)
    take = await finished(
        engine, make_job(video_request(), owner_user_id=maya), "https://cdn.example.test/t.mp4"
    )
    from_music = await http.post(
        URL, json={"sourceJobId": str(music.id), "title": "轻快", "audioKind": "bgm"}
    )
    assert from_music.status_code == 201
    assert (
        from_music.json()["url"],
        from_music.json()["sourceJobId"],
        from_music.json()["durationMs"],
    ) == (MUSIC_URL, str(music.id), 95_000)
    assert (
        await http.post(URL, json={"sourceJobId": str(take.id), "title": "x", "audioKind": "bgm"})
    ).status_code == 404

    signed = await http.post("/uploads/sign", json={"contentType": "video/mp4"})
    video_id = signed.json()["uploadId"]
    await bucket.put_public_object(
        object_key=f"iclip/agent/uploads/{video_id}.mp4", content=b"x", content_type="video/mp4"
    )
    assert (await http.post(f"/uploads/{video_id}/confirm")).status_code == 200
    assert (await http.post(URL, json=voice(video_id))).status_code == 404
    assert (await http.post(URL, json=voice(str(uuid.uuid4())))).status_code == 404

    await login_as(http, pg_url, "sara", "editor")
    assert (
        await http.post(URL, json={"sourceJobId": str(music.id), "title": "x", "audioKind": "bgm"})
    ).status_code == 404
    assert (await http.post(URL, json=voice(upload_id))).status_code == 404


async def test_audio_list_filters_traits_and_pagination(
    http: httpx.AsyncClient,
    pg_url: str,
    engine: AsyncEngine,
    bucket: MemoryObjectStore,
    durations: FixedMeasurements,
) -> None:
    await login_as(http, pg_url, "maya", "editor")
    added: dict[str, str] = {}
    for name, kind, locale, title in (
        ("zh_voice", "voice", "zh", "中文女声"),
        ("en_voice", "voice", "en", "English voice"),
        ("bgm", "bgm", None, "夏日配乐"),
    ):
        uid = await own_audio(http, bucket, durations, 5_000)
        added[name] = (
            await http.post(
                URL, json={"uploadId": uid, "title": title, "audioKind": kind, "locale": locale}
            )
        ).json()["id"]
    await login_as(http, pg_url, "sara", "editor")
    sara_uid = await own_audio(http, bucket, durations, 5_000)
    saras = (
        await http.post(URL, json={"uploadId": sara_uid, "title": "音效", "audioKind": "sfx"})
    ).json()["id"]
    removed = (
        await http.post(URL, json={"uploadId": sara_uid, "title": "删掉", "audioKind": "sfx"})
    ).json()["id"]
    assert (await http.delete(f"{URL}/{removed}")).status_code == 204

    async def ordered_ids(**params: Any) -> list[str]:
        res = await http.get(URL, params=params)
        assert res.status_code == 200, res.text
        return [item["id"] for item in res.json()["items"]]

    assert await ordered_ids() == [saras, added["bgm"], added["en_voice"], added["zh_voice"]]
    assert await ordered_ids(audioKind="voice") == [added["en_voice"], added["zh_voice"]]
    assert await ordered_ids(locale="zh") == [added["zh_voice"]]
    assert await ordered_ids(userName="sara") == [saras]
    assert await ordered_ids(q="配乐") == [added["bgm"]]
    first = (await http.get(URL, params={"limit": 2})).json()
    rest = (await http.get(URL, params={"limit": 2, "cursor": first["nextCursor"]})).json()
    assert (first["total"], rest["total"]) == (4, None)
    assert [i["id"] for i in first["items"] + rest["items"]] == await ordered_ids()
    assert (await http.get(URL, params={"audioKind": "piano"})).status_code == 422
    assert (await http.get(f"{URL}/filters")).json() == {
        "audioKinds": [
            {"audioKind": "voice", "count": 2},
            {"audioKind": "bgm", "count": 1},
            {"audioKind": "sfx", "count": 1},
        ],
        "owners": [{"userName": "maya", "count": 3}, {"userName": "sara", "count": 1}],
    }

    # Trait filtering: OR within parameter, AND across parameters, BPM tempo bands
    async with engine.begin() as conn:
        await conn.execute(text("TRUNCATE iclip.references CASCADE"))
    await login_as(http, pg_url, "maya", "editor")

    async def add(**fields: Any) -> str:
        uid = await own_audio(http, bucket, durations, 5_000)
        res = await http.post(URL, json={"uploadId": uid, "title": "x", **fields})
        assert res.status_code == 201, res.text
        return str(res.json()["id"])

    zh_young = await add(
        audioKind="voice",
        locale="zh",
        gender="female",
        age="young",
        scenarios=["commercials", "social"],
    )
    en_senior = await add(
        audioKind="voice", locale="en", gender="male", age="senior", scenarios=["documentaries"]
    )
    unset_locale = await add(audioKind="voice", gender="female", age="middle")
    bpm_89 = await add(audioKind="bgm", bpm=89, mood="warm", genre="piano")
    bpm_90 = await add(audioKind="bgm", bpm=90, mood="epic", genre="orchestral")
    bpm_120 = await add(audioKind="bgm", bpm=120, mood="warm", genre="acoustic")
    bpm_121 = await add(audioKind="bgm", bpm=121, mood="relaxed")
    await add(audioKind="bgm", mood="relaxed")
    await add(audioKind="sfx", sfxCategory="transition")
    impact = await add(audioKind="sfx", sfxCategory="impact")

    async def id_set(**params: Any) -> set[str]:
        return set(await ordered_ids(**params))

    assert await id_set(gender="female") == {zh_young, unset_locale}
    assert await id_set(gender=["female", "male"]) == {zh_young, en_senior, unset_locale}
    assert await id_set(gender="female", age="young") == {zh_young}
    assert await id_set(scenario="social") == {zh_young}
    assert await id_set(scenario=["social", "documentaries"]) == {zh_young, en_senior}
    assert await id_set(audioKind="voice", locale="none") == {unset_locale}
    assert await id_set(audioKind="voice", locale=["zh", "none"]) == {zh_young, unset_locale}
    assert await id_set(tempo="slow") == {bpm_89}
    assert await id_set(tempo="medium") == {bpm_90, bpm_120}
    assert await id_set(tempo="fast") == {bpm_121}
    assert await id_set(tempo=["slow", "fast"]) == {bpm_89, bpm_121}
    assert await id_set(mood="warm") == {bpm_89, bpm_120}
    assert await id_set(mood=["warm", "relaxed"], genre="piano") == {bpm_89}
    assert await id_set(sfxCategory="impact") == {impact}
    assert (await http.get(URL, params={"mood": "relaxed"})).json()["total"] == 2
    for bad in ({"tempo": "quick"}, {"locale": "ja"}, {"scenario": "ads"}):
        assert (await http.get(URL, params=bad)).status_code == 422, bad


async def test_audio_traits_editing_legacy_row_and_permissions(
    http: httpx.AsyncClient,
    pg_url: str,
    engine: AsyncEngine,
    bucket: MemoryObjectStore,
    durations: FixedMeasurements,
) -> None:
    maya = await login_as(http, pg_url, "maya", "editor")

    # Legacy row stored without traits or peaks reads as unset and edits cleanly
    legacy_id = uuid.uuid4()
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO iclip.references (id, kind, title, url, duration_ms, owner_user_id)"
                " VALUES (:id, 'audio', '旧配乐', 'https://cdn.example.test/old.mp3', 5000, :owner)"
            ),
            {"id": legacy_id, "owner": maya},
        )
        await conn.execute(
            text(
                "INSERT INTO iclip.reference_audios (reference_id, audio_kind) VALUES (:id, 'bgm')"
            ),
            {"id": legacy_id},
        )
    listed = (await http.get(URL)).json()["items"]
    assert [(item["id"], item["peaks"]) for item in listed] == [(str(legacy_id), None)]
    assert {key: listed[0][key] for key in TRAIT_KEYS} == NO_TRAITS
    legacy_edit = await http.patch(f"{URL}/{legacy_id}", json={"mood": "warm"})
    assert (legacy_edit.status_code, legacy_edit.json()["mood"], legacy_edit.json()["peaks"]) == (
        200,
        "warm",
        None,
    )
    assert (await http.delete(f"{URL}/{legacy_id}")).status_code == 204

    # Traits set/changed/cleared within kind
    voice_uid = await own_audio(http, bucket, durations, 5_000)
    voice_id = (
        await http.post(
            URL,
            json=voice(
                voice_uid,
                description="旧备注",
                transcript="旧台词",
                gender="female",
                age="young",
                scenarios=["social", "explainers"],
            ),
        )
    ).json()["id"]
    bgm_id = (
        await http.post(
            URL,
            json={
                "uploadId": await own_audio(http, bucket, durations, 5_000),
                "title": "配乐",
                "audioKind": "bgm",
                "mood": "epic",
                "genre": "orchestral",
                "bpm": 128,
            },
        )
    ).json()["id"]
    sfx = await http.post(
        URL,
        json={
            "uploadId": await own_audio(http, bucket, durations, 5_000),
            "title": "提示音",
            "audioKind": "sfx",
            "sfxCategory": "ui",
        },
    )
    assert sfx.json()["sfxCategory"] == "ui"

    def traits(response: httpx.Response) -> dict[str, Any]:
        assert response.status_code == 200, response.text
        assert response.json()["peaks"] == list(FIXED_PEAKS)
        return {key: response.json()[key] for key in TRAIT_KEYS}

    vpath, bpath = f"{URL}/{voice_id}", f"{URL}/{bgm_id}"
    assert traits(await http.get(vpath)) == {
        **NO_TRAITS,
        "gender": "female",
        "age": "young",
        "scenarios": ["social", "explainers"],
    }
    assert traits(await http.get(bpath)) == {
        **NO_TRAITS,
        "mood": "epic",
        "genre": "orchestral",
        "bpm": 128,
    }
    assert traits(await http.patch(vpath, json={"age": "senior", "scenarios": ["wellness"]})) == {
        **NO_TRAITS,
        "gender": "female",
        "age": "senior",
        "scenarios": ["wellness"],
    }
    assert traits(await http.patch(vpath, json={"gender": None, "scenarios": []})) == {
        **NO_TRAITS,
        "age": "senior",
    }
    no_bpm = await http.patch(bpath, json={"bpm": None})
    assert traits(no_bpm) == {**NO_TRAITS, "mood": "epic", "genre": "orchestral"}
    assert (await http.patch(bpath, json={"gender": "male"})).status_code == 422
    assert traits(await http.patch(bpath, json={"gender": None, "scenarios": []})) == traits(no_bpm)

    # Owner, colleague, viewer, governor permissions & delete
    await login_as(http, pg_url, "sara", "editor")
    seen = await http.get(vpath)
    assert (seen.status_code, seen.json()["canEdit"]) == (200, False)
    assert (await http.patch(vpath, json={"title": "抢改"})).status_code == 403
    assert (await http.delete(vpath)).status_code == 403

    # 默认角色可以上传，但不能拿别人的上传建参考
    await login_as(http, pg_url, "vera", "viewer")
    assert (await http.get(URL)).json()["canUpload"] is True
    assert (await http.post(URL, json=voice(voice_uid))).status_code == 404
    await login_as(http, pg_url, "nora", "viewer")
    await set_roles_in_db(pg_url, "nora@example.com", [])
    assert (await http.post(URL, json=voice(voice_uid))).status_code == 403

    await login_as(http, pg_url, "maya", "editor")
    edited = await http.patch(
        vpath, json={"title": "新标题", "description": None, "locale": "en", "transcript": "Hi"}
    )
    assert {k: edited.json()[k] for k in ("title", "description", "locale", "transcript")} == {
        "title": "新标题",
        "description": None,
        "locale": "en",
        "transcript": "Hi",
    }
    untouched = await http.patch(vpath, json={"locale": "de"})
    assert (untouched.json()["title"], untouched.json()["locale"]) == ("新标题", "de")
    assert (await http.patch(vpath, json={"title": None})).status_code == 422
    assert (await http.patch(bpath, json={"transcript": "不该有"})).status_code == 422

    await login_as(http, pg_url, "ada", "admin")
    assert (await http.patch(vpath, json={"title": "治理者改的"})).status_code == 200

    await login_as(http, pg_url, "maya", "editor")
    assert (await http.delete(vpath)).status_code == 204
    assert (await http.get(vpath)).status_code == 404
    assert (await http.patch(vpath, json={"title": "x"})).status_code == 404
    assert (await http.delete(f"{URL}/{sfx.json()['id']}")).status_code == 204
    assert [item["id"] for item in (await http.get(URL)).json()["items"]] == [bgm_id]


@pytest.mark.skipif(not ffmpeg_available(), reason="本机 PATH 上没有 ffmpeg/ffprobe")
async def test_an_added_audio_carries_the_waveform_measured_from_its_file(
    base_env: None,
    engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    bucket: MemoryObjectStore,
    pg_url: str,
) -> None:
    for name, value in OBJECT_STORE_KEYS.items():
        monkeypatch.setenv(name, value)
    app = build_backed_app(
        make_runtime_config(object_store=TEST_OBJECT_STORE), engine=engine, object_store=bucket
    )
    with TemporaryDirectory(prefix="reference-peaks-") as tmp:
        tone = synthesize_padded_music(Path(tmp) / "tone.wav", lead=1.0, body=2.0, tail=0.5)
    async with (
        serving({"tone.wav": tone, "broken.m4a": b"not audio at all"}) as server,
        make_client(app) as client,
    ):
        maya = await login_as(client, pg_url, "maya", "editor")
        music = await finished(
            engine, make_music(owner_user_id=maya, conversation_id=None), server.url("tone.wav")
        )
        broken = await finished(
            engine, make_music(owner_user_id=maya, conversation_id=None), server.url("broken.m4a")
        )
        created = await client.post(
            URL, json={"sourceJobId": str(music.id), "title": "提示音", "audioKind": "bgm"}
        )
        unreadable = await client.post(
            URL, json={"sourceJobId": str(broken.id), "title": "坏的", "audioKind": "bgm"}
        )
        stored = (await client.get(f"{URL}/{created.json()['id']}")).json()

    assert created.status_code == 201, created.text
    assert abs(stored["durationMs"] - 3_500) <= 100
    peaks = stored["peaks"]
    assert (len(peaks), max(peaks)) == (PEAK_BUCKETS, 1.0)
    assert (peaks[0], peaks[-1]) == (0.0, 0.0)
    assert min(peaks[40:100]) > 0.9
    assert unreadable.status_code == 422, unreadable.text
