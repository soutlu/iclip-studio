from __future__ import annotations

import httpx
import pytest
from fastapi import FastAPI
from iclip_video.shot_prompt import PROMPT_OPENING
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.platform.outbound.guard import FetchFailed
from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.film import EXPECTED, FILM, FILM_NO_VIEW04, PHOTOS, RUN, VIEW04, run_of
from tests.helpers.media_probe import ScriptedProbe

URL = "/conversations"
FIRST_SHOT = [
    "参考@{view01}，中景，平视，手持跟拍。模特A和模特B在红砖街区的人行道上并肩走向镜头。"
    "模特A低头看鞋说：",
    " 模特B侧头问：",
    " 音效：两人的脚步声与街道环境声。",
]
MUSIC_LINE = next(line for line in FILM.splitlines() if 'id="配乐"' in line)


def say(version: int, text_value: str) -> dict[str, object]:
    lines = [
        {"target": "line:hook", "text": text_value},
        {"target": "line:reply", "text": "鞋底是软的吗？"},
    ]
    edit = {"target": "shot:video01Shots:1", "parts": FIRST_SHOT, "lines": lines}
    return {"filmVersion": version, "edits": [edit]}


async def plant_film(
    client: httpx.AsyncClient,
    engine: AsyncEngine,
    user_id: str,
    run: str = RUN,
    *,
    film: str = FILM,
) -> str:
    created = await client.post(URL, json={"agentId": "director", "title": "鞋款"})
    assert created.status_code == 201, created.text
    conversation = str(created.json()["conversation"]["id"])
    namespace = f"{user_id}/{conversation}"
    async with engine.begin() as conn:
        for path, content in (("film.icml", film), ("film.icrun", run)):
            await conn.execute(
                text(
                    "INSERT INTO agent_runtime.workspace_files "
                    "(namespace, path, content, version, created_at, updated_at) "
                    "VALUES (:ns, :path, :content, 1, now(), now())"
                ),
                {"ns": namespace, "path": path, "content": content},
            )
    return conversation


async def test_film_read_music_text_image_insert_aspect_ratio_and_validation(
    client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    user_id = await login_as_editor(client, pg_url)
    mine = await plant_film(client, engine, user_id, run_of("no-personB"))

    # Read view structure, frames, settings, music description
    read = await client.get(f"{URL}/{mine}/film")
    assert read.status_code == 200, read.text
    film = read.json()["film"]
    assert (film["filmVersion"], film["runVersion"], film["problems"]) == (1, 1, 0)
    assert film["musicDescription"] == (
        "纯音乐，三十三秒，轻快的城市流行节拍，适合鞋款种草短视频的背景音乐，混音干净"
    )
    group, _ = film["groups"]
    assert (group["aspectRatio"], group["seconds"], group["model"]) == (
        "16:9",
        18,
        "mmt-seedance-2-5",
    )
    settings = EXPECTED["states"]["both"]["video01"]["shot"]["global_settings"]
    assert group["prompt"].startswith(
        f"{PROMPT_OPENING}\n\n{settings}\n\n镜头：\n0–6秒 参考@Image8，"
    )
    person = group["frames"][2]
    assert {key: value for key, value in person.items() if key != "prompt"} == {
        "node": "personB",
        "label": "personB",
        "kind": "generated",
        "url": None,
        "number": 3,
        "aspectRatio": "3:4",
        "missing": [],
    }
    assert person["prompt"] == [{"kind": "text", "text": EXPECTED["images"]["personB"]["prompt"]}]
    first_view = group["frames"][7]
    assert (first_view["label"], first_view["missing"]) == ("镜头 1", ["personB"])
    cited = [run for run in first_view["prompt"] if run["kind"] == "image"]
    assert cited[2] == {
        "kind": "image",
        "node": "personB",
        "label": "personB",
        "url": None,
        "number": 3,
    }
    shoe_setting = group["settings"][3]
    assert (shoe_setting["kind"], shoe_setting["label"], shoe_setting["images"]) == (
        "element",
        "产品",
        [],
    )
    photo = group["frames"][0]
    assert (photo["kind"], photo["url"], photo["prompt"], photo["aspectRatio"]) == (
        "photo",
        PHOTOS["modelAPortraitPhoto"],
        None,
        None,
    )
    assert group["shots"][0]["lines"][0]["target"] == "line:hook"

    # Music description absent vs broken project
    for film_xml, expected_music, broken in (
        (FILM.replace(f"{MUSIC_LINE}\n", ""), None, False),
        (FILM.replace("{personB.image}", "{nobody.image}", 1), None, True),
    ):
        cid = await plant_film(client, engine, user_id, film=film_xml)
        got = (await client.get(f"{URL}/{cid}/film")).json()["film"]
        assert got["musicDescription"] == expected_music
        assert (got["problems"] > 0) is broken
        if broken:
            refused = await client.patch(f"{URL}/{cid}/film/text", json=say(1, "改"))
            assert refused.status_code == 422 and "等 AI 导演改好" in refused.json()["detail"]

    # Text edit, optimistic lock 409, empty 422, image clear & replace
    edited = await client.patch(f"{URL}/{mine}/film/text", json=say(1, "这一双，真轻。"))
    assert edited.status_code == 200 and edited.json()["film"]["filmVersion"] == 2
    assert edited.json()["film"]["groups"][0]["shots"][0]["lines"][0]["text"] == "这一双，真轻。"
    assert (await client.patch(f"{URL}/{mine}/film/text", json=say(1, "again"))).status_code == 409
    empty = await client.patch(f"{URL}/{mine}/film/text", json=say(2, " "))
    assert empty.status_code == 422 and empty.json()["detail"]

    cleared = await client.put(
        f"{URL}/{mine}/film/image",
        json={"node": "scene", "url": None, "filmVersion": 2, "runVersion": 1},
    )
    assert cleared.status_code == 200 and cleared.json()["film"]["runVersion"] == 2
    assert cleared.json()["film"]["groups"][0]["frames"][6]["url"] is None
    elsewhere = await client.put(
        f"{URL}/{mine}/film/image",
        json={
            "node": "scene",
            "url": "https://elsewhere.test/a.png",
            "filmVersion": 2,
            "runVersion": 2,
        },
    )
    assert (
        elsewhere.status_code == 200
        and elsewhere.json()["film"]["groups"][0]["frames"][6]["url"]
        == "https://elsewhere.test/a.png"
    )

    # Aspect ratio updates every group & view but not settings images; idempotent, 409, 422
    ratio_cid = await plant_film(client, engine, user_id)
    changed = await client.put(
        f"{URL}/{ratio_cid}/film/aspect-ratio", json={"aspectRatio": "9:16", "filmVersion": 1}
    )
    assert changed.status_code == 200
    changed_film = changed.json()["film"]
    assert (changed_film["filmVersion"], changed_film["runVersion"]) == (2, 1)
    assert [g["aspectRatio"] for g in changed_film["groups"]] == ["9:16", "9:16"]
    aspects = {f["node"]: f["aspectRatio"] for f in changed_film["groups"][0]["frames"]}
    assert (aspects["view01"], aspects["scene"], aspects["personB"]) == ("9:16", "16:9", "3:4")
    same = await client.put(
        f"{URL}/{ratio_cid}/film/aspect-ratio", json={"aspectRatio": "9:16", "filmVersion": 2}
    )
    assert (same.status_code, same.json()["film"]["filmVersion"]) == (200, 2)
    assert (
        await client.put(
            f"{URL}/{ratio_cid}/film/aspect-ratio", json={"aspectRatio": "1:1", "filmVersion": 1}
        )
    ).status_code == 409
    unknown = await client.put(
        f"{URL}/{ratio_cid}/film/aspect-ratio", json={"aspectRatio": "2:3", "filmVersion": 2}
    )
    assert unknown.status_code == 422 and "2:3" in unknown.json()["detail"]

    # Image inserted into text joins before views & malformed requests return 422
    insert_cid = await plant_film(client, engine, user_id)
    corner = "https://cdn.test/corner.jpg"
    insert_edit = {
        "target": "value:video01Setting",
        "text": "纽约红砖街区参考 @{scene}，街角参考 @Image1。",
        "images": [corner],
    }
    inserted = await client.patch(
        f"{URL}/{insert_cid}/film/text", json={"filmVersion": 1, "edits": [insert_edit]}
    )
    assert inserted.status_code == 200
    ins_group = inserted.json()["film"]["groups"][0]
    assert [(f["node"], f["number"]) for f in ins_group["frames"][6:9]] == [
        ("scene", 7),
        ("素材照片1", 8),
        ("view01", 9),
    ]
    assert ins_group["shots"][0]["parts"][0].startswith("参考@Image9，")
    ws_file = await client.get(f"{URL}/{insert_cid}/workspace/file", params={"path": "film.icml"})
    assert f'<media:Image id="素材照片1" src="{corner}"/>' in ws_file.json()["file"]["content"]

    both = {"target": "shot:video01Shots:1", "text": "x", "parts": ["x"], "lines": []}
    bad_edit = await client.patch(
        f"{URL}/{insert_cid}/film/text", json={"filmVersion": 2, "edits": [both]}
    )
    bad_url = await client.put(
        f"{URL}/{insert_cid}/film/image",
        json={"node": "shoeFrontPhoto", "url": "ftp://x/y.png", "filmVersion": 2, "runVersion": 1},
    )
    bad_insert = await client.patch(
        f"{URL}/{insert_cid}/film/text",
        json={
            "filmVersion": 2,
            "edits": [{"target": "value:video01Setting", "text": "x", "images": ["ftp://x/y.png"]}],
        },
    )
    assert (bad_edit.status_code, bad_url.status_code, bad_insert.status_code) == (422, 422, 422)


async def test_film_checks_only_new_images_and_a_bad_one_writes_nothing(
    client: httpx.AsyncClient,
    engine: AsyncEngine,
    pg_url: str,
    media_probe: ScriptedProbe,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("iclip.platform.outbound.media_check.RETRY_DELAY_SECONDS", 0.0)
    user_id = await login_as_editor(client, pg_url)

    # Opening the page checks no address; a dead image already in the film still shows
    dead = "https://gone.test/model.jpg"
    mine = await plant_film(
        client, engine, user_id, film=FILM.replace(PHOTOS["modelAPortraitPhoto"], dead)
    )
    opened = (await client.get(f"{URL}/{mine}/film")).json()["film"]
    assert (opened["problems"], opened["groups"][0]["frames"][0]["url"]) == (0, dead)

    def insert(target: str, url: str) -> dict[str, object]:
        edit = {"target": target, "text": "街 @{scene}，角 @Image1。", "images": [url]}
        return {"filmVersion": 1, "edits": [edit]}

    unused = await client.patch(
        f"{URL}/{mine}/film/text",
        json=insert("value:view01Setting", "https://cdn.test/unchecked.png"),
    )
    assert unused.status_code == 422
    assert "仅支持在视频描述文本中插入图片" in unused.json()["detail"]
    assert media_probe.asked == []

    for url, answer, reason in (
        ("https://cdn.test/dead.png", FetchFailed("404"), "无法访问"),
        ("https://cdn.test/page.png", "text/html", "不是图片"),
    ):
        media_probe.answers[url] = answer
        inserted = await client.patch(
            f"{URL}/{mine}/film/text", json=insert("value:video01Setting", url)
        )
        chosen = await client.put(
            f"{URL}/{mine}/film/image",
            json={"node": "scene", "url": url, "filmVersion": 1, "runVersion": 1},
        )
        assert (inserted.status_code, chosen.status_code) == (422, 422)
        assert reason in inserted.json()["detail"] and reason in chosen.json()["detail"]
    assert (await client.get(f"{URL}/{mine}/film")).json()["film"] == opened

    # A chosen view is written into both the film and the run
    view_cid = await plant_film(client, engine, user_id, run_of("no-view04"), film=FILM_NO_VIEW04)
    added = await client.put(
        f"{URL}/{view_cid}/film/image",
        json={"node": "view04", "url": VIEW04, "filmVersion": 1, "runVersion": 1},
    )
    assert added.status_code == 200, added.text
    film = added.json()["film"]
    assert (film["filmVersion"], film["runVersion"]) == (2, 2)
    assert {f["node"]: f["url"] for f in film["groups"][1]["frames"]}["view04"] == VIEW04


async def test_film_permissions_and_generation_guards(
    app: FastAPI, client: httpx.AsyncClient, engine: AsyncEngine, pg_url: str
) -> None:
    user_id = await login_as_editor(client, pg_url)
    mine = await plant_film(client, engine, user_id)
    empty = (await client.post(URL, json={"agentId": "director"})).json()["conversation"]["id"]
    edit = say(1, "x")
    aspect = {"aspectRatio": "9:16", "filmVersion": 1}
    image_gen = {"node": "scene", "filmVersion": 1, "runVersion": 1}
    video_gen = {
        "video": "video01",
        "model": "mmt-seedance-2-5",
        "resolution": "720p",
        "generateAudio": True,
        "filmVersion": 1,
        "runVersion": 1,
    }

    assert (await client.get(f"{URL}/{empty}/film")).status_code == 404
    for path, body in (("image-generations", image_gen), ("video-generations", video_gen)):
        refused = await client.post(f"{URL}/{mine}/film/{path}", json=body)
        assert refused.status_code == 422 and refused.json()["detail"]
    too_many = {
        **image_gen,
        "prompt": {"text": "x", "referenceImageUrls": ["https://a.test/1.png"] * 11},
    }
    assert (
        await client.post(f"{URL}/{mine}/film/image-generations", json=too_many)
    ).status_code == 422

    async with make_client(app) as stranger:
        await login_as_editor(stranger, pg_url, username="mallory")
        assert (await stranger.get(f"{URL}/{mine}/film")).status_code == 404
        assert (await stranger.patch(f"{URL}/{mine}/film/text", json=edit)).status_code == 404
        assert (
            await stranger.put(f"{URL}/{mine}/film/aspect-ratio", json=aspect)
        ).status_code == 404

    async with make_client(app) as governor:
        await register_and_login(governor, username="gov", email="gov@example.com")
        await set_roles_in_db(pg_url, "gov@example.com", ["root"])
        assert (await governor.get(f"{URL}/{mine}/film")).status_code == 200
        assert (await governor.patch(f"{URL}/{mine}/film/text", json=edit)).status_code == 403
        assert (
            await governor.put(f"{URL}/{mine}/film/aspect-ratio", json=aspect)
        ).status_code == 403
        assert (
            await governor.post(f"{URL}/{mine}/film/image-generations", json=image_gen)
        ).status_code == 403

    assert (await client.get(f"{URL}/{mine}/film")).json()["film"]["filmVersion"] == 1
