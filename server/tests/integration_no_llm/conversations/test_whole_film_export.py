from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.conversations.infra_sql import SqlConversationRepository
from iclip.domains.generation.infra_sql import SqlGenerationRepository
from iclip.domains.generation.models import (
    STATUS_COMPLETED,
    STATUS_FAILED,
    STATUS_SUBMITTED,
    GenerationJob,
)
from iclip.domains.generation.queue import GenerationQueue, StillRunning
from iclip.domains.generation.render import PROVIDER_NAME
from iclip.domains.generation.schemas import (
    KIND_VIDEO,
    KIND_WHOLE_FILM,
    OPERATION_ENHANCE,
    OPERATION_RENDER,
    WholeFilmAudioSource,
    WholeFilmRequest,
    WholeFilmVideoSource,
)
from iclip.domains.generation.video import PROVIDER_NAME as VIDEO_PROVIDER_NAME
from iclip.domains.references.infra_sql import SqlReferenceAudioStore
from iclip.domains.references.models import AudioTraits, NewReferenceAudio
from iclip.domains.tracking.models import VIDEO_DOWNLOADED
from iclip.domains.uploads.infra_sql import SqlUploadRepository
from iclip.domains.uploads.models import MediaUpload
from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.fork_lineage import complete, finished, make_user, open_conversation
from tests.helpers.generation import make_enhancement, make_job, make_music, video_request
from tests.helpers.render import StubRender
from tests.helpers.whole_film import build_whole_film_app

URL = "/conversations"
PUBLIC = "https://cdn.example.test"
INTERNAL_HOST = "iclip-test.oss-ap-southeast-1-internal.aliyuncs.com"
OWN_BUCKET_URL = f"{PUBLIC}/iclip/agent/videos/composed.mp4"
UNKNOWN_MUSIC_URL = "https://example.test/somewhere/music.wav"
COMPONENT = '<div data-composition-id="title-card"><h1>标题</h1></div>'


@pytest.fixture
def render() -> StubRender:
    return StubRender()


@pytest.fixture
async def export_app(
    base_env: None, engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, render: StubRender
) -> FastAPI:
    return await build_whole_film_app(monkeypatch, engine, render)


@pytest.fixture
async def client(export_app: FastAPI) -> AsyncGenerator[httpx.AsyncClient]:
    async with make_client(export_app) as http:
        yield http


@pytest.fixture
def queue(export_app: FastAPI) -> GenerationQueue:
    return export_app.state.generation.queue


@pytest.fixture
def generations(engine: AsyncEngine) -> SqlGenerationRepository:
    return SqlGenerationRepository(engine)


def exports_url(conversation_id: uuid.UUID | str, export_id: str | None = None) -> str:
    base = f"{URL}/{conversation_id}/whole-film/exports"
    return base if export_id is None else f"{base}/{export_id}"


async def new_conversation(http: httpx.AsyncClient) -> uuid.UUID:
    created = await http.post(URL, json={"agentId": "director"})
    assert created.status_code == 201, created.text
    return uuid.UUID(created.json()["conversation"]["id"])


async def put_project_file(
    http: httpx.AsyncClient, conversation_id: uuid.UUID, path: str, content: str
) -> None:
    created = await http.post(
        f"{URL}/{conversation_id}/final-cut/files", json={"path": path, "content": content}
    )
    assert created.status_code == 201, created.text


def main_file(*, videos: tuple[str, ...] = (), audios: tuple[str, ...] = ()) -> str:
    clips = [
        f'<video id="v{index}" class="clip" src="{url}" data-start="{index * 2}"'
        ' data-duration="2" data-track-index="0" muted playsinline></video>'
        for index, url in enumerate(videos)
    ] + [
        f'<audio id="a{index}" class="clip" src="{url}" data-start="0" data-duration="2"'
        ' data-track-index="1"></audio>'
        for index, url in enumerate(audios)
    ]
    return (
        '<!doctype html><html><head><meta charset="utf-8"></head><body>'
        '<div id="film" data-composition-id="film" data-width="1080" data-height="1920">'
        + "".join(clips)
        + "</div></body></html>"
    )


async def latest(http: httpx.AsyncClient, conversation_id: uuid.UUID) -> dict[str, Any] | None:
    found = await http.get(exports_url(conversation_id, "latest"))
    assert found.status_code == 200, found.text
    return found.json()["export"]


async def started_export(
    http: httpx.AsyncClient, generations: SqlGenerationRepository, owner: uuid.UUID
) -> tuple[uuid.UUID, str]:
    conversation = await new_conversation(http)
    take = await finished(generations, owner, conversation, f"take-{uuid.uuid4()}")
    await put_project_file(
        http, conversation, "index.html", main_file(videos=(take.output.url or "",))
    )
    started = await http.post(exports_url(conversation))
    assert started.status_code == 202, started.text
    return conversation, started.json()["exportId"]


async def record(generations: SqlGenerationRepository, export_id: str) -> GenerationJob:
    return await generations.get(uuid.UUID(export_id), owner=None)


async def submitted_hours_ago(engine: AsyncEngine, job_id: uuid.UUID, hours: int) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE iclip.generation_jobs"
                " SET submitted_at = now() - make_interval(hours => :hours) WHERE id = :id"
            ),
            {"id": job_id, "hours": hours},
        )


def _whole_film(owner: uuid.UUID, conversation: uuid.UUID) -> GenerationJob:
    return make_job(
        WholeFilmRequest(videos=[], audios=[]),
        owner_user_id=owner,
        conversation_id=conversation,
        provider=PROVIDER_NAME,
    )


async def _attached_upload(
    engine: AsyncEngine, owner: uuid.UUID, conversation_id: uuid.UUID | None, url: str
) -> MediaUpload:
    return await SqlUploadRepository(engine).insert(
        MediaUpload(
            id=uuid.uuid4(),
            owner_user_id=owner,
            api_key_id=None,
            conversation_id=conversation_id,
            kind="audio",
            url=url,
            content_type="audio/mpeg",
            size_bytes=10,
            duration_ms=30_000,
            width=None,
            height=None,
            content_md5=None,
            created_at=datetime.now(UTC),
        )
    )


async def _library_audio(engine: AsyncEngine, owner: uuid.UUID, url: str) -> uuid.UUID:
    audio = await SqlReferenceAudioStore(engine).insert(
        NewReferenceAudio(
            url=url,
            title="配乐",
            description=None,
            duration_ms=30_000,
            owner_user_id=owner,
            api_key_id=None,
            upload_id=None,
            source_job_id=None,
            audio_kind="bgm",
            locale=None,
            transcript=None,
            traits=AudioTraits(),
            peaks=(1.0,),
        )
    )
    return audio.id


async def test_export_lifecycle_audio_source_matching_and_handover_snapshot(
    client: httpx.AsyncClient,
    pg_url: str,
    engine: AsyncEngine,
    generations: SqlGenerationRepository,
    render: StubRender,
    queue: GenerationQueue,
) -> None:
    owner = uuid.UUID(await login_as_editor(client, pg_url))
    mine, other = await new_conversation(client), await new_conversation(client)

    # Full render lifecycle: accept -> submit (with internal media URLs & presigned upload) -> poll -> done
    take = await complete(
        generations,
        await generations.create(
            make_job(video_request(), owner_user_id=owner, conversation_id=mine)
        ),
        OWN_BUCKET_URL,
    )
    film = main_file(videos=(OWN_BUCKET_URL,), audios=(UNKNOWN_MUSIC_URL,))
    await put_project_file(client, mine, "index.html", film)
    await put_project_file(client, mine, "compositions/title-card.html", COMPONENT)
    assert (
        await client.put(f"{URL}/{mine}/completion", json={"completed": True})
    ).status_code == 200

    started = await client.post(exports_url(mine))
    assert started.status_code == 202, started.text
    export_id = started.json()["exportId"]
    assert started.json() == {"exportId": export_id}
    pending = await record(generations, export_id)
    assert (pending.kind, pending.operation, pending.provider) == (
        KIND_WHOLE_FILM,
        OPERATION_RENDER,
        PROVIDER_NAME,
    )
    assert pending.request == WholeFilmRequest(
        videos=[WholeFilmVideoSource(job_id=take.id, url=OWN_BUCKET_URL)], audios=[]
    )
    assert (await client.get(f"{URL}/{mine}")).json()["conversation"]["completedAt"] is not None
    assert await latest(client, mine) == {
        "id": export_id,
        "locale": None,
        "resolution": None,
        "status": "queued",
        "progress": None,
        "queuePosition": None,
        "error": None,
        "downloadUrl": None,
    }
    assert render.submitted == []

    await queue.run_submit(export_id)
    (payload,) = render.submitted
    key = f"iclip/agent/whole-films/{export_id}.mp4"
    assert (payload["id"], payload["conversationId"]) == (export_id, str(mine))
    assert sorted(payload["files"], key=lambda file: file["path"]) == [
        {"path": "compositions/title-card.html", "content": COMPONENT},
        {"path": "index.html", "content": film},
    ]
    assert payload["media"] == {
        OWN_BUCKET_URL: {"url": f"https://{INTERNAL_HOST}/iclip/agent/videos/composed.mp4"},
        UNKNOWN_MUSIC_URL: {"url": UNKNOWN_MUSIC_URL},
    }
    assert payload["locale"] is None and "resolution" in payload and payload["resolution"] is None
    upload = urlsplit(payload["upload"]["url"])
    assert (upload.netloc, upload.path) == (INTERNAL_HOST, f"/{key}")
    expires = datetime.fromtimestamp(int(parse_qs(upload.query)["Expires"][0]), UTC)
    assert timedelta(hours=5, minutes=59) < expires - datetime.now(UTC) <= timedelta(hours=6)
    assert payload["upload"]["headers"] == {"Content-Type": "video/mp4"}
    assert (await record(generations, export_id)).status == STATUS_SUBMITTED

    render.advance(export_id, status="rendering", progress=0.4, queuePosition=None)
    assert (await latest(client, mine)) == {
        "id": export_id,
        "locale": None,
        "resolution": None,
        "status": "rendering",
        "progress": 0.4,
        "queuePosition": None,
        "error": None,
        "downloadUrl": None,
    }
    with pytest.raises(StillRunning):
        await queue.run_poll(export_id)
    assert (await record(generations, export_id)).provider_status == "rendering"

    render.advance(export_id, status="done", progress=1.0)
    await queue.run_poll(export_id)
    done = await record(generations, export_id)
    assert (done.status, done.output.url) == (STATUS_COMPLETED, f"{PUBLIC}/{key}")
    assert await latest(client, mine) == {
        "id": export_id,
        "locale": None,
        "resolution": None,
        "status": "done",
        "progress": None,
        "queuePosition": None,
        "error": None,
        "downloadUrl": f"{PUBLIC}/{key}",
    }

    # Handover reads the latest edited project at submit time
    render.submitted.clear()
    snap_conv, snap_id = await started_export(client, generations, owner)
    later = main_file(videos=("https://example.test/later.mp4",))
    stored = (
        await client.get(
            f"{URL}/{snap_conv}/workspace/file", params={"path": "final-cut/index.html"}
        )
    ).json()["file"]
    assert (
        await client.put(
            f"{URL}/{snap_conv}/workspace/file",
            json={
                "path": "final-cut/index.html",
                "content": later,
                "expectedVersion": stored["version"],
            },
        )
    ).status_code == 200
    await queue.run_submit(snap_id)
    assert render.submitted[-1]["files"] == [{"path": "index.html", "content": later}]
    assert list(render.submitted[-1]["media"]) == ["https://example.test/later.mp4"]

    # Audio matching precedence: conversation generation > conversation upload > reference audio library
    audio_conv = await new_conversation(client)
    music = await finished(generations, owner, audio_conv, "music", make_music().request)
    elsewhere = await finished(generations, owner, other, "elsewhere", make_music().request)
    uploaded = await _attached_upload(
        engine, owner, audio_conv, f"{PUBLIC}/iclip/agent/uploads/a.mp3"
    )
    loose = await _attached_upload(engine, owner, None, f"{PUBLIC}/iclip/agent/uploads/b.mp3")
    library_only = f"{PUBLIC}/iclip/agent/uploads/lib.mp3"
    removed = f"{PUBLIC}/iclip/agent/uploads/gone.mp3"
    for url in (music.output.url or "", uploaded.url):
        await _library_audio(engine, owner, url)
    from_other = await _library_audio(engine, owner, elsewhere.output.url or "")
    in_library = await _library_audio(engine, owner, library_only)
    assert await SqlReferenceAudioStore(engine).remove(await _library_audio(engine, owner, removed))
    urls = (
        music.output.url or "",
        uploaded.url,
        elsewhere.output.url or "",
        loose.url,
        library_only,
        removed,
    )
    await put_project_file(client, audio_conv, "index.html", main_file(audios=urls))
    audio_started = await client.post(exports_url(audio_conv))
    assert audio_started.status_code == 202
    exported = await record(generations, audio_started.json()["exportId"])
    assert exported.request == WholeFilmRequest(
        videos=[],
        audios=[
            WholeFilmAudioSource(source_kind="generation", source_id=music.id, url=urls[0]),
            WholeFilmAudioSource(source_kind="upload", source_id=uploaded.id, url=uploaded.url),
            WholeFilmAudioSource(source_kind="reference", source_id=from_other, url=urls[2]),
            WholeFilmAudioSource(source_kind="reference", source_id=in_library, url=library_only),
        ],
    )


async def test_export_locale_resolution_and_validation_guards(
    client: httpx.AsyncClient,
    pg_url: str,
    generations: SqlGenerationRepository,
    render: StubRender,
    queue: GenerationQueue,
) -> None:
    await login_as_editor(client, pg_url)

    # Empty final-cut (no index.html) rejected without record
    empty_conv = await new_conversation(client)
    await put_project_file(client, empty_conv, "compositions/title-card.html", COMPONENT)
    empty_res = await client.post(exports_url(empty_conv))
    assert (empty_res.status_code, empty_res.json()) == (
        422,
        {"detail": "final-cut 暂无内容，无法导出"},
    )
    assert await latest(client, empty_conv) is None

    # Invalid locales and resolutions rejected without record; locale=None allowed
    guard_conv = await new_conversation(client)
    await put_project_file(client, guard_conv, "index.html", main_file())
    await put_project_file(client, guard_conv, "locales/en.json", "{}\n")
    missing_de = await client.post(exports_url(guard_conv), json={"locale": "de"})
    missing_zh = await client.post(exports_url(guard_conv), json={"locale": "zh"})
    unsupported = await client.post(exports_url(guard_conv), json={"locale": "ja"})
    assert (missing_de.status_code, missing_zh.status_code, unsupported.status_code) == (
        422,
        422,
        422,
    )
    assert (
        missing_de.json()["detail"] == missing_zh.json()["detail"] and missing_de.json()["detail"]
    )
    for bad_res in ("720P", "4k", "portrait-720p", 720):
        assert (
            await client.post(exports_url(guard_conv), json={"resolution": bad_res})
        ).status_code == 422
    assert await latest(client, guard_conv) is None and render.submitted == []

    source = await client.post(exports_url(guard_conv), json={"locale": None})
    assert source.status_code == 202
    shown = await latest(client, guard_conv)
    assert shown is not None and shown["locale"] is None

    # Valid locales (en, zh) & resolution tier forwarded intact
    for locale, line in (("en", "Hello"), ("zh", "你好")):
        render.submitted.clear()
        conv = await new_conversation(client)
        film = main_file()
        table = f'{{\n  "cap_a1": "{line}"\n}}\n'
        await put_project_file(client, conv, "index.html", film)
        await put_project_file(client, conv, f"locales/{locale}.json", table)
        started = await client.post(exports_url(conv), json={"locale": locale})
        assert started.status_code == 202
        export_id = started.json()["exportId"]
        pending = await record(generations, export_id)
        assert isinstance(pending.request, WholeFilmRequest) and pending.request.locale == locale
        assert (await latest(client, conv) or {})["locale"] == locale
        await queue.run_submit(export_id)
        (payload,) = render.submitted
        assert payload["locale"] == locale
        assert sorted(payload["files"], key=lambda file: file["path"]) == [
            {"path": "index.html", "content": film},
            {"path": f"locales/{locale}.json", "content": table},
        ]

    render.submitted.clear()
    res_conv = await new_conversation(client)
    await put_project_file(client, res_conv, "index.html", main_file())
    res_started = await client.post(exports_url(res_conv), json={"resolution": "720p"})
    assert res_started.status_code == 202
    res_id = res_started.json()["exportId"]
    res_rec = await record(generations, res_id)
    assert isinstance(res_rec.request, WholeFilmRequest)
    assert (res_rec.request.locale, res_rec.request.resolution) == (None, "720p")
    assert (await latest(client, res_conv) or {})["resolution"] == "720p"
    await queue.run_submit(res_id)
    assert render.submitted[-1]["resolution"] == "720p"


async def test_export_failures_cancel_and_render_lane_timeout(
    client: httpx.AsyncClient,
    pg_url: str,
    engine: AsyncEngine,
    generations: SqlGenerationRepository,
    render: StubRender,
    queue: GenerationQueue,
) -> None:
    owner = uuid.UUID(await login_as_editor(client, pg_url))

    # Render failure, lost export, submit rejection, outage, missing index.html at handover
    failing, failed_id = await started_export(client, generations, owner)
    lost, lost_id = await started_export(client, generations, owner)
    await queue.run_submit(failed_id)
    await queue.run_submit(lost_id)
    error = {"code": "media-unreachable", "message": "取不到素材"}
    render.advance(failed_id, status="failed", queuePosition=None, error=error)
    del render.exports[lost_id]
    await queue.run_poll(failed_id)
    await queue.run_poll(lost_id)
    failed_latest = await latest(client, failing)
    assert failed_latest is not None
    assert (failed_latest["status"], failed_latest["error"], failed_latest["downloadUrl"]) == (
        "failed",
        error,
        None,
    )
    assert (await record(generations, lost_id)).error_code == "RENDER_LOST"
    assert (await latest(client, lost) or {})["error"]["code"] == "RENDER_LOST"

    render.submitted.clear()
    render.reject = ("missing-media", "素材「x」缺少下载地址")
    refused_in, refused_id = await started_export(client, generations, owner)
    await queue.run_submit(refused_id)
    refused = await record(generations, refused_id)
    assert (refused.status, refused.error_code, refused.error_message) == (
        STATUS_FAILED,
        "RENDER_REJECTED",
        "素材「x」缺少下载地址",
    )
    assert (await latest(client, refused_in) or {})["error"] == {
        "code": "RENDER_REJECTED",
        "message": "素材「x」缺少下载地址",
    }

    render.reject = None
    _, down_id = await started_export(client, generations, owner)
    render.down = True
    await queue.run_submit(down_id)
    assert (await record(generations, down_id)).error_code == "RENDER_UNAVAILABLE"
    render.down = False

    empty_conv = await new_conversation(client)
    await put_project_file(client, empty_conv, "compositions/title-card.html", COMPONENT)
    empty_id = str((await generations.create(_whole_film(owner, empty_conv))).id)
    await queue.run_submit(empty_id)
    emptied = await record(generations, empty_id)
    assert (emptied.status, emptied.error_code, emptied.error_message) == (
        STATUS_FAILED,
        "FINAL_CUT_EMPTY",
        "final-cut 暂无内容，无法导出",
    )
    assert render.submitted == []

    # Cancel state machine: queued, handed over (down->502, up->204), lost, submitting->409, done->204
    waiting_in, waiting_id = await started_export(client, generations, owner)
    assert (await client.delete(exports_url(waiting_in, waiting_id))).status_code == 204
    assert (await latest(client, waiting_in) or {})["status"] == "cancelled"
    await queue.run_submit(waiting_id)
    assert render.submitted == [] and render.cancelled == []
    assert (await record(generations, waiting_id)).error_code == "CANCELLED"

    handed_in, handed_id = await started_export(client, generations, owner)
    await queue.run_submit(handed_id)
    render.down = True
    assert (await client.delete(exports_url(handed_in, handed_id))).status_code == 502
    assert (await record(generations, handed_id)).status == STATUS_SUBMITTED
    render.down = False
    assert (await client.delete(exports_url(handed_in, handed_id))).status_code == 204
    assert render.cancelled == [handed_id] and render.exports[handed_id]["status"] == "cancelled"
    await queue.run_poll(handed_id)
    assert (await record(generations, handed_id)).error_code == "CANCELLED"

    forgotten_in, forgotten_id = await started_export(client, generations, owner)
    await queue.run_submit(forgotten_id)
    del render.exports[forgotten_id]
    assert (await client.delete(exports_url(forgotten_in, forgotten_id))).status_code == 204
    assert (await record(generations, forgotten_id)).error_code == "CANCELLED"

    busy_in, busy_id = await started_export(client, generations, owner)
    await generations.mark_submitting(uuid.UUID(busy_id))
    busy = await client.delete(exports_url(busy_in, busy_id))
    assert busy.status_code == 409 and busy.json()["detail"]

    finished_in, finished_id = await started_export(client, generations, owner)
    await queue.run_submit(finished_id)
    render.advance(finished_id, status="done", progress=1.0)
    await queue.run_poll(finished_id)
    assert (await client.delete(exports_url(finished_in, finished_id))).status_code == 204
    assert (await record(generations, finished_id)).status == STATUS_COMPLETED

    # Render lane waits 6h while video lane keeps default timeout
    _, slow_id = await started_export(client, generations, owner)
    await queue.run_submit(slow_id)
    video = await generations.create(make_job(owner_user_id=owner, provider=VIDEO_PROVIDER_NAME))
    await generations.mark_submitting(video.id)
    await generations.mark_submitted(video.id, provider_task_id="v-1", provider_status="queued")
    await submitted_hours_ago(engine, uuid.UUID(slow_id), 2)
    await submitted_hours_ago(engine, video.id, 2)
    with pytest.raises(StillRunning):
        await queue.run_poll(slow_id)
    await queue.run_poll(str(video.id))
    assert (await record(generations, slow_id)).status == STATUS_SUBMITTED
    assert (await generations.get(video.id, owner=None)).error_code == "PROVIDER_TIMEOUT"
    await submitted_hours_ago(engine, uuid.UUID(slow_id), 7)
    await queue.run_poll(slow_id)
    timed_out = await record(generations, slow_id)
    assert (timed_out.status, timed_out.error_code) == (STATUS_FAILED, "PROVIDER_TIMEOUT")
    assert timed_out.error_message is not None and "21600" in timed_out.error_message


async def test_latest_scoping_hd_exclusion_and_owner_permissions(
    export_app: FastAPI,
    client: httpx.AsyncClient,
    pg_url: str,
    engine: AsyncEngine,
    generations: SqlGenerationRepository,
) -> None:
    owner = uuid.UUID(await login_as_editor(client, pg_url))
    mine, another = await new_conversation(client), await new_conversation(client)
    assert await latest(client, mine) is None

    own = await complete(
        generations, await generations.create(_whole_film(owner, mine)), f"{PUBLIC}/own.mp4"
    )
    enhancement = await generations.create(make_enhancement(own, owner_user_id=owner))
    assert (enhancement.kind, enhancement.operation) == (KIND_VIDEO, OPERATION_ENHANCE)
    fork = await open_conversation(SqlConversationRepository(engine), owner, forked_from=mine)
    stranger_id = await make_user(engine)
    await generations.create(_whole_film(stranger_id, mine))
    await generations.create(_whole_film(owner, another))

    found = await latest(client, mine)
    assert found is not None
    assert (found["id"], found["status"], found["downloadUrl"]) == (
        str(own.id),
        "done",
        f"{PUBLIC}/own.mp4",
    )
    assert await latest(client, fork.id) is None
    assert (await latest(client, another) or {})["id"] != str(own.id)
    # 不带浏览器请求头的读取当作程序取走，只记有成片地址的那一次导出。
    async with engine.connect() as conn:
        taken = await conn.execute(
            text("SELECT job_id, user_id FROM iclip.tracking_events WHERE name = :name"),
            {"name": VIDEO_DOWNLOADED},
        )
        assert [tuple(row) for row in taken] == [(own.id, owner)]
    assert (await client.delete(exports_url(mine, str(enhancement.id)))).status_code == 404
    assert (await record(generations, str(enhancement.id))).error_code is None

    # Owner-only permissions & cross-conversation cancel 404
    started_conv, export_id = await started_export(client, generations, owner)
    async with make_client(export_app) as stranger, make_client(export_app) as governor:
        await login_as_editor(stranger, pg_url, username="mallory")
        await register_and_login(governor, username="gov", email="gov@example.com")
        await set_roles_in_db(pg_url, "gov@example.com", ["root"])
        for http, status in ((stranger, 404), (governor, 403)):
            assert (await http.post(exports_url(started_conv))).status_code == status
            assert (await http.get(exports_url(started_conv, "latest"))).status_code == status
            assert (await http.delete(exports_url(started_conv, export_id))).status_code == status
    assert (await client.delete(exports_url(another, export_id))).status_code == 404
    assert (await client.delete(exports_url(started_conv, str(uuid.uuid4())))).status_code == 404
    assert (await record(generations, export_id)).error_code is None


@pytest.fixture
async def unrendered_app(
    base_env: None, engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, render: StubRender
) -> FastAPI:
    return await build_whole_film_app(monkeypatch, engine, render, render_url=None)


async def test_exports_are_unavailable_without_a_render_service(
    unrendered_app: FastAPI, pg_url: str
) -> None:
    async with make_client(unrendered_app) as http:
        await login_as_editor(http, pg_url)
        mine = await new_conversation(http)
        started = await http.post(exports_url(mine))
        read = await http.get(exports_url(mine, "latest"))
        cancelled = await http.delete(exports_url(mine, str(uuid.uuid4())))

    assert started.status_code == 422 and started.json()["detail"]
    assert read.status_code == 422
    assert cancelled.status_code == 422
