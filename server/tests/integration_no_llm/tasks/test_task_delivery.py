from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.tasks.public import TIKTOK_MAX_VIDEO_BYTES
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.pg import connected
from tests.helpers.task_deliveries import build_uploads_app, upload_file
from tests.helpers.tasks import URL, People, act, people_of, producing

NOTHING = "请上传视频或填写交付链接"
FEEDBACK = "背景换成白色，结尾加上品牌标志"
# 交付版本上的动作以调用方看到的待验收版本为条件
V1 = {"expectedVersion": 1}


def _changes(feedback: str, version: int = 1) -> dict[str, Any]:
    return {"expectedVersion": version, "feedback": feedback}


@pytest.fixture
def bucket() -> MemoryObjectStore:
    return MemoryObjectStore()


@pytest.fixture
async def uploads_app(
    base_env: None, engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, bucket: MemoryObjectStore
) -> FastAPI:
    return build_uploads_app(engine, monkeypatch, bucket)


@pytest.fixture
async def people(uploads_app: FastAPI, pg_url: str) -> AsyncGenerator[People]:
    async with people_of(uploads_app, pg_url) as found:
        yield found


async def _post(client: httpx.AsyncClient, task_id: str, action: str, body: Any = None) -> Any:
    return await client.post(f"{URL}/{task_id}/{action}", json=body)


async def _video(
    people: People, bucket: MemoryObjectStore, name: str = "成片-A.mp4", **extra: Any
) -> dict[str, Any]:
    upload = await upload_file(people.producer, bucket, f"cut-{uuid.uuid4()}".encode())
    return {"uploadId": upload["id"], "fileName": name, **extra}


def _user(people: People, who: str) -> dict[str, Any]:
    ids = {"carol": people.creator_id, "peter": people.producer_id}
    return {"id": ids[who], "name": who, "avatarUrl": None, "departments": []}


async def test_a_delivery_is_one_version_with_a_video_a_link_or_both(
    people: People, bucket: MemoryObjectStore
) -> None:
    video_only = await producing(people.creator, people.producer)
    upload = await upload_file(people.producer, bucket, b"first-cut" * 10)
    delivered = await act(
        people.producer,
        video_only["id"],
        "deliver",
        video={"uploadId": upload["id"], "fileName": "  成片-A.MP4 ", "durationMs": 15000},
    )
    assert delivered["status"] == "delivered"
    [only] = delivered["deliveries"]
    assert {key: only[key] for key in only if key not in ("id", "deliveredAt")} == {
        "version": 1,
        "producer": _user(people, "peter"),
        "url": None,
        "video": {
            "url": upload["url"],
            "fileName": f"{delivered['title']}_V1.mp4",
            "sizeBytes": 90,
            "durationMs": 15000,
        },
        "outcome": None,
        "feedback": None,
        "resolvedBy": None,
        "resolvedAt": None,
    }
    detail = (await people.creator.get(f"{URL}/{video_only['id']}")).json()["task"]
    assert detail["deliveries"] == delivered["deliveries"]
    by_ids = await people.stranger.get(URL, params={"ids": [video_only["id"]]})
    assert by_ids.json()["items"][0]["deliveries"] == delivered["deliveries"]

    link_only = await producing(people.creator, people.producer)
    linked = await act(
        people.producer, link_only["id"], "deliver", deliveryUrl="https://drive.example.com/a"
    )
    assert [(item["version"], item["url"], item["video"]) for item in linked["deliveries"]] == [
        (1, "https://drive.example.com/a", None)
    ]

    both = await producing(people.creator, people.producer)
    together = await act(
        people.producer,
        both["id"],
        "deliver",
        video=await _video(people, bucket, "cut.mov"),
        deliveryUrl="https://drive.example.com/b",
    )
    [version] = together["deliveries"]
    assert (version["url"], version["video"]["fileName"]) == (
        "https://drive.example.com/b",
        f"{together['title']}_V1.mov",
    )


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({}, id="empty"),
        pytest.param({"video": None, "deliveryUrl": "   "}, id="blank-link"),
    ],
)
async def test_nothing_to_deliver_is_rejected(people: People, body: dict[str, Any]) -> None:
    task = await producing(people.creator, people.producer)
    response = await _post(people.producer, task["id"], "deliver", body)
    assert (response.status_code, response.json()["detail"]) == (422, NOTHING)
    detail = (await people.producer.get(f"{URL}/{task['id']}")).json()["task"]
    assert (detail["status"], detail["deliveries"]) == ("producing", [])


@pytest.mark.parametrize(
    ("platform", "size_bytes", "taken"),
    [
        pytest.param("TikTok", TIKTOK_MAX_VIDEO_BYTES + 1, False, id="tiktok-over"),
        pytest.param(" tiktok ", TIKTOK_MAX_VIDEO_BYTES + 1, False, id="tiktok-any-case"),
        pytest.param("TikTok", TIKTOK_MAX_VIDEO_BYTES, True, id="tiktok-exactly-100-mb"),
        pytest.param("Instagram", TIKTOK_MAX_VIDEO_BYTES + 1, True, id="other-platform"),
    ],
)
async def test_a_tiktok_task_takes_videos_up_to_100_mb(
    people: People,
    bucket: MemoryObjectStore,
    pg_url: str,
    platform: str,
    size_bytes: int,
    taken: bool,
) -> None:
    task = await producing(people.creator, people.producer, platform=platform)
    upload = await upload_file(people.producer, bucket, b"large-cut")
    # 台账记的大小才是交付时核对的大小，改它就不用真传 100 MB
    async with connected(pg_url) as conn:
        await conn.execute(
            text("UPDATE iclip.media_uploads SET size_bytes = :size WHERE id = :id"),
            {"size": size_bytes, "id": uuid.UUID(upload["id"])},
        )

    response = await _post(
        people.producer,
        task["id"],
        "deliver",
        {"video": {"uploadId": upload["id"], "fileName": "cut.mp4"}},
    )

    if taken:
        assert response.status_code == 200, response.text
        assert response.json()["task"]["deliveries"][0]["video"]["sizeBytes"] == size_bytes
        return
    assert (response.status_code, response.json()["detail"]) == (
        422,
        "投放平台为 TikTok 的需求单，交付视频不能超过 100 MB",
    )
    detail = (await people.producer.get(f"{URL}/{task['id']}")).json()["task"]
    assert (detail["status"], detail["deliveries"]) == ("producing", [])


async def test_only_own_video_uploads_can_be_delivered(
    people: People, bucket: MemoryObjectStore
) -> None:
    task = await producing(people.creator, people.producer)
    theirs = await upload_file(people.stranger, bucket, b"theirs")
    image = await upload_file(
        people.producer, bucket, b"image", content_type="image/png", ext="png"
    )
    for unusable in (theirs["id"], image["id"], str(uuid.uuid4())):
        response = await _post(
            people.producer,
            task["id"],
            "deliver",
            {
                "video": {"uploadId": unusable, "fileName": "b.mp4"},
                "deliveryUrl": "https://drive.example.com/x",
            },
        )
        assert (response.status_code, response.json()["detail"]) == (
            422,
            "视频须为本人上传的视频",
        )
    detail = (await people.producer.get(f"{URL}/{task['id']}")).json()["task"]
    assert (detail["status"], detail["deliveries"]) == ("producing", [])


async def test_changes_requested_reopen_the_task_and_the_next_delivery_is_v2(
    people: People, bucket: MemoryObjectStore
) -> None:
    task = await producing(people.creator, people.producer)
    await act(people.producer, task["id"], "deliver", video=await _video(people, bucket))

    for outsider in (people.producer, people.stranger):
        refused = await _post(outsider, task["id"], "request-changes", _changes(FEEDBACK))
        assert (refused.status_code, refused.json()["detail"]) == (
            403,
            "只有下单人可以提修改意见",
        )
    for blank in ("", "  \n "):
        refused = await _post(people.creator, task["id"], "request-changes", _changes(blank))
        assert (refused.status_code, refused.json()["detail"]) == (422, "请填写修改意见")
    too_long = await _post(people.creator, task["id"], "request-changes", _changes("改" * 2001))
    assert too_long.status_code == 422

    reopened = await act(people.creator, task["id"], "request-changes", feedback=f"  {FEEDBACK} ")
    assert reopened["status"] == "producing"
    [first] = reopened["deliveries"]
    assert (first["outcome"], first["feedback"], first["resolvedBy"]) == (
        "changes_requested",
        FEEDBACK,
        _user(people, "carol"),
    )
    assert first["resolvedAt"] is not None

    again = await _post(people.creator, task["id"], "request-changes", _changes(FEEDBACK))
    assert (again.status_code, again.json()["detail"]) == (
        409,
        "只有待验收的需求单可以提修改意见",
    )

    second = await act(
        people.producer, task["id"], "deliver", video=await _video(people, bucket, "v2.mp4")
    )
    assert second["status"] == "delivered"
    assert [
        (item["version"], item["video"]["fileName"], item["outcome"])
        for item in second["deliveries"]
    ] == [
        (1, f"{task['title']}_V1.mp4", "changes_requested"),
        (2, f"{task['title']}_V2.mp4", None),
    ]
    assert second["deliveries"][0] == first


async def test_an_accepted_task_is_final(people: People, bucket: MemoryObjectStore) -> None:
    task = await producing(people.creator, people.producer)
    await act(people.producer, task["id"], "deliver", video=await _video(people, bucket))
    for outsider in (people.producer, people.stranger):
        refused = await _post(outsider, task["id"], "accept", V1)
        assert (refused.status_code, refused.json()["detail"]) == (403, "只有下单人可以验收")

    accepted = await act(people.creator, task["id"], "accept")
    assert accepted["status"] == "accepted"
    [version] = accepted["deliveries"]
    assert (version["outcome"], version["feedback"], version["resolvedBy"]) == (
        "accepted",
        None,
        _user(people, "carol"),
    )

    attempts = [
        await _post(people.producer, task["id"], "deliver", {"deliveryUrl": "https://e.com/2"}),
        await _post(people.producer, task["id"], "withdraw-delivery", V1),
        await _post(people.creator, task["id"], "accept", V1),
        await _post(people.creator, task["id"], "request-changes", _changes(FEEDBACK)),
    ]
    assert [response.status_code for response in attempts] == [409, 409, 409, 409]
    assert (await people.creator.get(f"{URL}/{task['id']}")).json()["task"] == accepted


async def test_withdrawn_versions_stay_and_keep_their_number(
    people: People, bucket: MemoryObjectStore
) -> None:
    task = await producing(people.creator, people.producer)
    upload = await _video(people, bucket)
    first = await act(people.producer, task["id"], "deliver", video=upload)

    reopened = await act(people.producer, task["id"], "withdraw-delivery")
    assert reopened["status"] == "producing"
    [withdrawn] = reopened["deliveries"]
    assert withdrawn["id"] == first["deliveries"][0]["id"]
    assert (withdrawn["outcome"], withdrawn["resolvedBy"]) == ("withdrawn", _user(people, "peter"))
    assert withdrawn["video"] == first["deliveries"][0]["video"]

    # 同一个上传可以再交付，记成下一版，版本号不复用
    again = await act(people.producer, task["id"], "deliver", video=upload)
    assert [(item["version"], item["outcome"]) for item in again["deliveries"]] == [
        (1, "withdrawn"),
        (2, None),
    ]
    assert again["deliveries"][1]["video"]["fileName"] == f"{task['title']}_V2.mp4"


async def test_events_show_each_version_and_its_outcome_newest_first(
    people: People, bucket: MemoryObjectStore
) -> None:
    task = await producing(people.creator, people.producer)
    await act(people.producer, task["id"], "deliver", deliveryUrl="https://drive.example.com/1")
    await act(people.producer, task["id"], "withdraw-delivery")
    await act(people.producer, task["id"], "deliver", video=await _video(people, bucket))
    await act(people.creator, task["id"], "request-changes", feedback=FEEDBACK)
    await act(people.producer, task["id"], "deliver", video=await _video(people, bucket))
    done = await act(people.creator, task["id"], "accept")

    events = [(event["kind"], event["user"]["name"], event["version"]) for event in done["events"]]
    assert events == [
        ("accepted", "carol", 3),
        ("delivered", "peter", 3),
        ("changes_requested", "carol", 2),
        ("delivered", "peter", 2),
        ("delivery_withdrawn", "peter", 1),
        ("delivered", "peter", 1),
        ("claimed", "peter", None),
        ("submitted", "carol", None),
    ]
    moments = [event["at"] for event in done["events"]]
    assert moments == sorted(moments, reverse=True)


async def test_delivery_actions_apply_only_to_the_version_the_caller_saw(people: People) -> None:
    task = await producing(people.creator, people.producer)
    await act(people.producer, task["id"], "deliver", deliveryUrl="https://drive.example.com/1")
    await act(people.producer, task["id"], "withdraw-delivery", expectedVersion=1)
    await act(people.producer, task["id"], "deliver", deliveryUrl="https://drive.example.com/2")

    # 页面停在第 1 版的人，其间制作人撤回并交付了第 2 版
    stale = [
        await _post(people.creator, task["id"], "accept", V1),
        await _post(people.creator, task["id"], "request-changes", _changes(FEEDBACK)),
        await _post(people.producer, task["id"], "withdraw-delivery", V1),
    ]
    for response in stale:
        body = response.json()
        assert (response.status_code, body["code"]) == (409, "task_delivery_changed")
        assert "第 2 版" in body["detail"]
    detail = (await people.creator.get(f"{URL}/{task['id']}")).json()["task"]
    assert (detail["status"], [item["outcome"] for item in detail["deliveries"]]) == (
        "delivered",
        ["withdrawn", None],
    )

    reopened = await act(people.producer, task["id"], "withdraw-delivery", expectedVersion=2)
    assert reopened["deliveries"][-1]["outcome"] == "withdrawn"
    await act(people.producer, task["id"], "deliver", deliveryUrl="https://drive.example.com/3")
    sent_back = await act(
        people.creator, task["id"], "request-changes", **_changes(FEEDBACK, version=3)
    )
    assert sent_back["deliveries"][-1]["outcome"] == "changes_requested"
    await act(people.producer, task["id"], "deliver", deliveryUrl="https://drive.example.com/4")
    done = await act(people.creator, task["id"], "accept", expectedVersion=4)
    assert (done["status"], done["deliveries"][-1]["outcome"]) == ("accepted", "accepted")


async def test_without_object_store_only_links_are_delivered(app: FastAPI, pg_url: str) -> None:
    async with people_of(app, pg_url) as people:
        task = await producing(people.creator, people.producer)
        refused = await _post(
            people.producer,
            task["id"],
            "deliver",
            {"video": {"uploadId": str(uuid.uuid4()), "fileName": "a.mp4"}},
        )
        assert (refused.status_code, refused.json()["code"]) == (
            409,
            "delivery_uploads_unconfigured",
        )
        delivered = await act(
            people.producer, task["id"], "deliver", deliveryUrl="https://drive.example.com/a"
        )
        assert delivered["status"] == "delivered"
