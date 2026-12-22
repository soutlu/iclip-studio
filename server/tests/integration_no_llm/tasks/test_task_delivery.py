from __future__ import annotations

import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from iclip.domains.tasks.public import TIKTOK_MAX_VIDEO_BYTES
from tests.helpers.app import make_runtime_config
from tests.helpers.generation import MemoryObjectStore
from tests.helpers.pg import connected
from tests.helpers.runtime_backed import build_backed_app
from tests.helpers.task_deliveries import replace_video_with_link, upload_file
from tests.helpers.tasks import (
    URL,
    People,
    act,
    deliver_video,
    delivered,
    people_of,
    producing,
)

FEEDBACK = "背景换成白色，结尾加上品牌标志"
# 交付版本上的动作以调用方看到的待验收版本为条件
V1 = {"expectedVersion": 1}


def _changes(feedback: str, version: int = 1) -> dict[str, Any]:
    return {"expectedVersion": version, "feedback": feedback}


async def _post(client: httpx.AsyncClient, task_id: str, action: str, body: Any = None) -> Any:
    return await client.post(f"{URL}/{task_id}/{action}", json=body)


def _user(people: People, who: str) -> dict[str, Any]:
    ids = {"carol": people.creator_id, "peter": people.producer_id}
    return {"id": ids[who], "name": who, "avatarUrl": None, "departments": []}


async def test_a_delivery_is_one_version_with_one_video(
    people: People, bucket: MemoryObjectStore
) -> None:
    task = await producing(people.creator, people.producer)
    upload = await upload_file(people.producer, bucket, b"first-cut" * 10)
    done = await act(
        people.producer,
        task["id"],
        "deliver",
        video={"uploadId": upload["id"], "fileName": "  成片-A.MP4 ", "durationMs": 15000},
    )
    assert done["status"] == "delivered"
    [only] = done["deliveries"]
    assert {key: only[key] for key in only if key not in ("id", "deliveredAt")} == {
        "version": 1,
        "producer": _user(people, "peter"),
        "url": None,
        "video": {
            "url": upload["url"],
            "fileName": f"{done['title']}_V1.mp4",
            "sizeBytes": 90,
            "durationMs": 15000,
        },
        "outcome": None,
        "feedback": None,
        "resolvedBy": None,
        "resolvedAt": None,
    }
    detail = (await people.creator.get(f"{URL}/{task['id']}")).json()["task"]
    assert detail["deliveries"] == done["deliveries"]
    by_ids = await people.stranger.get(URL, params={"ids": [task["id"]]})
    assert by_ids.json()["items"][0]["deliveries"] == done["deliveries"]


async def test_a_version_with_only_a_link_is_shown(
    people: People, bucket: MemoryObjectStore, pg_url: str
) -> None:
    task = await delivered(people.creator, people.producer, bucket)
    link = "https://drive.example.com/a"
    await replace_video_with_link(pg_url, task["deliveries"][0]["id"], link)
    accepted = await act(people.creator, task["id"], "accept")
    assert [(item["url"], item["video"], item["outcome"]) for item in accepted["deliveries"]] == [
        (link, None, "accepted")
    ]


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({}, id="empty"),
        pytest.param({"deliveryUrl": "https://drive.example.com/a"}, id="link-only"),
    ],
)
async def test_a_delivery_without_a_video_is_rejected(people: People, body: dict[str, Any]) -> None:
    task = await producing(people.creator, people.producer)
    response = await _post(people.producer, task["id"], "deliver", body)
    assert response.status_code == 422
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
            {"video": {"uploadId": unusable, "fileName": "b.mp4"}},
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
    task = await delivered(people.creator, people.producer, bucket)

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

    second = await deliver_video(people.producer, bucket, task["id"], "v2.mov")
    assert second["status"] == "delivered"
    assert [
        (item["version"], item["video"]["fileName"], item["outcome"])
        for item in second["deliveries"]
    ] == [
        (1, f"{task['title']}_V1.mp4", "changes_requested"),
        (2, f"{task['title']}_V2.mov", None),
    ]
    assert second["deliveries"][0] == first


async def test_an_accepted_task_is_final(people: People, bucket: MemoryObjectStore) -> None:
    task = await delivered(people.creator, people.producer, bucket)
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

    video = {"uploadId": str(uuid.uuid4()), "fileName": "v2.mp4"}
    attempts = [
        await _post(people.producer, task["id"], "deliver", {"video": video}),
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
    upload = await upload_file(people.producer, bucket, b"first-cut")
    video = {"uploadId": upload["id"], "fileName": "成片-A.mp4"}
    first = await act(people.producer, task["id"], "deliver", video=video)

    reopened = await act(people.producer, task["id"], "withdraw-delivery")
    assert reopened["status"] == "producing"
    [withdrawn] = reopened["deliveries"]
    assert withdrawn["id"] == first["deliveries"][0]["id"]
    assert (withdrawn["outcome"], withdrawn["resolvedBy"]) == ("withdrawn", _user(people, "peter"))
    assert withdrawn["video"] == first["deliveries"][0]["video"]

    # 同一个上传可以再交付，记成下一版，版本号不复用
    again = await act(people.producer, task["id"], "deliver", video=video)
    assert [(item["version"], item["outcome"]) for item in again["deliveries"]] == [
        (1, "withdrawn"),
        (2, None),
    ]
    assert again["deliveries"][1]["video"]["fileName"] == f"{task['title']}_V2.mp4"


async def test_events_show_each_version_and_its_outcome_newest_first(
    people: People, bucket: MemoryObjectStore
) -> None:
    task = await delivered(people.creator, people.producer, bucket)
    await act(people.producer, task["id"], "withdraw-delivery")
    await deliver_video(people.producer, bucket, task["id"])
    await act(people.creator, task["id"], "request-changes", feedback=FEEDBACK)
    await deliver_video(people.producer, bucket, task["id"])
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


async def test_delivery_actions_apply_only_to_the_version_the_caller_saw(
    people: People, bucket: MemoryObjectStore
) -> None:
    task = await delivered(people.creator, people.producer, bucket)
    await act(people.producer, task["id"], "withdraw-delivery", expectedVersion=1)
    await deliver_video(people.producer, bucket, task["id"])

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
    await deliver_video(people.producer, bucket, task["id"])
    sent_back = await act(
        people.creator, task["id"], "request-changes", **_changes(FEEDBACK, version=3)
    )
    assert sent_back["deliveries"][-1]["outcome"] == "changes_requested"
    await deliver_video(people.producer, bucket, task["id"])
    done = await act(people.creator, task["id"], "accept", expectedVersion=4)
    assert (done["status"], done["deliveries"][-1]["outcome"]) == ("accepted", "accepted")


async def test_nothing_can_be_delivered_without_an_object_store(
    base_env: None, engine: AsyncEngine, pg_url: str
) -> None:
    unconfigured = build_backed_app(make_runtime_config(), engine=engine)
    async with people_of(unconfigured, pg_url) as people:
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
