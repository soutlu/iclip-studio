from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest

from iclip.domains.tasks.models import (
    DeliveryVideo,
    Task,
    TaskDelivery,
    TaskReference,
    arrange_references,
    delivery_file_name,
    task_events,
)
from iclip.domains.tasks.service import can_resolve

TITLE = "20261216_DREAM PAIRS_SDFA24014W-2_TikTok_10087_US"


@pytest.mark.parametrize(
    ("version", "original", "expected"),
    [
        pytest.param(1, "成片-A.mp4", f"{TITLE}_V1.mp4", id="plain"),
        pytest.param(2, "CUT.MOV", f"{TITLE}_V2.mov", id="upper-case-extension"),
        pytest.param(3, "a.final.Mp4", f"{TITLE}_V3.mp4", id="last-dot-wins"),
        pytest.param(12, "no-extension", f"{TITLE}_V12", id="no-dot"),
        pytest.param(1, ".mp4", f"{TITLE}_V1", id="leading-dot-only"),
        pytest.param(1, "trailing.", f"{TITLE}_V1", id="trailing-dot"),
    ],
)
def test_delivery_file_name_carries_the_version(version: int, original: str, expected: str) -> None:
    assert delivery_file_name(TITLE, version, original) == expected


T0 = datetime(2026, 12, 16, 1, 0, tzinfo=UTC)
CREATOR, PETER, SAM = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()


def _at(minutes: int) -> datetime:
    return T0 + timedelta(minutes=minutes)


def _delivery(version: int, producer: uuid.UUID, delivered: int, **resolved: Any) -> TaskDelivery:
    return TaskDelivery(
        id=uuid.uuid4(),
        version=version,
        producer_user_id=producer,
        delivered_at=_at(delivered),
        url=None,
        video=DeliveryVideo(
            upload_id=uuid.uuid4(),
            url="https://oss.example.test/v.mp4",
            file_name=f"{TITLE}_V{version}.mp4",
            size_bytes=1024,
            duration_ms=None,
        ),
        outcome=resolved.get("outcome"),
        feedback=resolved.get("feedback"),
        resolved_by=resolved.get("by"),
        resolved_at=None if "at" not in resolved else _at(resolved["at"]),
    )


def _task(status: str, deliveries: tuple[TaskDelivery, ...], **times: Any) -> Task:
    return Task(
        id=uuid.uuid4(),
        number=10087,
        status=status,  # type: ignore[arg-type]
        title=TITLE,
        creator_user_id=CREATOR,
        producer_user_id=times.get("producer"),
        products=(),
        delivery_type="finished_video",
        production_method="ai",
        business_line="mkt",
        deadline=date(2026, 12, 30),
        description="",
        country="US",
        platform="TikTok",
        duration_seconds=None,
        references=(),
        deliveries=deliveries,
        created_at=_at(0),
        updated_at=_at(times.get("updated", 0)),
        submitted_at=_at(1),
        claimed_at=None if "claimed" not in times else _at(times["claimed"]),
        withdrawn_at=None,
        published=False,
    )


def test_events_interleave_versions_and_their_outcomes_newest_first() -> None:
    # peter 交 V1 被提意见、交 V2 后自己撤回，放弃认领后 sam 认领并交 V3，下单人验收通过
    deliveries = (
        _delivery(1, PETER, 10, outcome="changes_requested", feedback="换背景", by=CREATOR, at=20),
        _delivery(2, PETER, 30, outcome="withdrawn", by=PETER, at=35),
        _delivery(3, SAM, 50, outcome="accepted", by=CREATOR, at=60),
    )
    task = _task("accepted", deliveries, producer=SAM, claimed=40)

    assert [
        (event.kind, event.at, event.user_id, event.version) for event in task_events(task)
    ] == [
        ("accepted", _at(60), CREATOR, 3),
        ("delivered", _at(50), SAM, 3),
        ("claimed", _at(40), SAM, None),
        ("delivery_withdrawn", _at(35), PETER, 2),
        ("delivered", _at(30), PETER, 2),
        ("changes_requested", _at(20), CREATOR, 1),
        ("delivered", _at(10), PETER, 1),
        ("submitted", _at(1), CREATOR, None),
    ]
    assert task.pending_delivery is None


def test_the_pending_delivery_is_the_newest_version_of_a_delivered_task() -> None:
    first = _delivery(1, PETER, 10, outcome="changes_requested", by=CREATOR, at=20)
    second = _delivery(2, PETER, 30)
    delivered = _task("delivered", (first, second), producer=PETER, claimed=5)
    assert delivered.pending_delivery == second
    assert [(event.kind, event.version) for event in task_events(delivered)][:2] == [
        ("delivered", 2),
        ("changes_requested", 1),
    ]

    reopened = _task("producing", (first,), producer=PETER, claimed=5)
    assert reopened.pending_delivery is None


@pytest.mark.parametrize("status", ["delivered", "producing"])
def test_only_the_creator_may_resolve_deliveries_whatever_the_status(status: str) -> None:
    task = _task(status, (), producer=PETER, claimed=5)
    assert [can_resolve(task, user) for user in (CREATOR, PETER, SAM)] == [True, False, False]


def _reference(source: str | None, status: str, url: str | None = None) -> TaskReference:
    return TaskReference(
        id=uuid.uuid4(),
        source_url=source,
        status=status,  # type: ignore[arg-type]
        url=url,
        size_bytes=None,
        duration_ms=None,
        error=None,
        requested_at=None,
    )


def test_references_match_by_original_or_stored_address_and_only_new_ones_are_made() -> None:
    tiktok = "https://vm.tiktok.com/ZMfake01/"
    stored = "https://cdn.example.test/iclip/agent/task-references/a.mp4"
    ready = _reference(tiktok, "ready", stored)
    pending = _reference("https://www.instagram.com/reel/Cfake001/", "pending")
    dropped = _reference("https://example.com/old", "link")
    made: list[str] = []

    def fresh(url: str) -> TaskReference:
        made.append(url)
        return _reference(url, "link")

    arranged = arrange_references(
        (ready, pending, dropped),
        [
            "https://example.com/new",
            pending.source_url or "",
            stored,
            # 同一行的原链接与存储地址都传了：只排在第一次出现的位置
            tiktok,
        ],
        fresh=fresh,
    )

    assert made == ["https://example.com/new"]
    assert [reference.source_url for reference in arranged.order] == [
        "https://example.com/new",
        pending.source_url,
        tiktok,
    ]
    assert arranged.order[1:] == (pending, ready)
    assert arranged.added == {arranged.order[0].id}
    assert arranged.dropped == (dropped.id,)
    assert [reference.shown_url for reference in arranged.order] == [
        "https://example.com/new",
        pending.source_url,
        stored,
    ]


def test_a_draft_only_shows_its_last_save() -> None:
    draft = _task("draft", (), updated=9)
    assert [(event.kind, event.at) for event in task_events(draft)] == [("saved", _at(9))]
