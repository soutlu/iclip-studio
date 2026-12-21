from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import httpx
from fastapi import FastAPI
from sqlalchemy import text

from tests.helpers.app import make_client
from tests.helpers.auth import login_as_editor, register_and_login, set_roles_in_db
from tests.helpers.pg import connected
from tests.helpers.tasks import submitted

URL = "/collections"
CONVERSATIONS = "/conversations"
AUDIT = f"{CONVERSATIONS}/audit"
TASKS = "/tasks"
AGENT_ID = "storyboard"
MISSING_ID = "00000000-0000-0000-0000-000000000000"


async def login_as_root(client: httpx.AsyncClient, pg_url: str, *, username: str = "gov") -> str:
    email = f"{username}@example.com"
    user_id = await register_and_login(client, username=username, email=email)
    await set_roles_in_db(pg_url, email, ["root"])
    return user_id


async def open_collection(client: httpx.AsyncClient, name: str = "2026 春季童鞋") -> str:
    created = await client.post(URL, json={"name": name})
    assert created.status_code == 201, created.text
    return str(created.json()["collection"]["id"])


async def open_conversation(client: httpx.AsyncClient, **body: object) -> dict[str, object]:
    created = await client.post(CONVERSATIONS, json={"agentId": AGENT_ID, **body})
    assert created.status_code == 201, created.text
    return dict(created.json()["conversation"])


async def open_task(app: FastAPI, client: httpx.AsyncClient, pg_url: str) -> str:
    """另一人提交一张单、由 ``client`` 认领：只有进行中需求单的制作人能把对话挂上去。"""

    async with make_client(app) as requester:
        await login_as_editor(requester, pg_url, username=f"req{uuid.uuid4().hex[:8]}")
        task = await submitted(requester)
    claimed = await client.post(f"{TASKS}/{task['id']}/claim")
    assert claimed.status_code == 200, claimed.text
    return str(task["id"])


async def plant_job(
    pg_url: str,
    *,
    owner: str,
    conversation_id: str,
    status: str,
    prompt_id: str,
    ran: bool = True,
) -> None:
    run_id = f"{AGENT_ID}-{prompt_id}" if ran else None
    async with connected(pg_url) as conn:
        await conn.execute(
            text(
                "INSERT INTO agent_runtime.agent_jobs "
                "(prompt_id, conversation_id, agent_id, owner_user_id, user_name, content, "
                " status, run_id, created_at, finished_at) "
                "VALUES (:prompt_id, :conversation_id, :agent_id, :owner, 'logan', '[]', "
                " :status, :run_id, now(), :finished_at)"
            ),
            {
                "prompt_id": prompt_id,
                "conversation_id": conversation_id,
                "agent_id": AGENT_ID,
                "owner": owner,
                "status": status,
                "run_id": run_id,
                "finished_at": None if status == "running" else datetime.now(UTC),
            },
        )
        if run_id is not None:
            await conn.execute(
                text(
                    "UPDATE iclip.conversations SET last_run_id = :run_id, updated_at = now() "
                    "WHERE id = CAST(:id AS uuid)"
                ),
                {"run_id": run_id, "id": conversation_id},
            )


async def column_of(pg_url: str, conversation_id: str, column: str) -> str | None:
    async with connected(pg_url) as conn:
        value = (
            await conn.execute(
                text(f"SELECT {column} FROM iclip.conversations WHERE id = :id"),
                {"id": conversation_id},
            )
        ).scalar_one()
    return None if value is None else str(value)


async def test_collection_crud_visibility_and_governor_scope(
    app: FastAPI, client: httpx.AsyncClient, pg_url: str
) -> None:
    # Viewer cannot open collections
    async with make_client(app) as viewer:
        await register_and_login(viewer, username="viewer", email="viewer@example.com")
        await set_roles_in_db(pg_url, "viewer@example.com", ["viewer"])
        assert (await viewer.post(URL, json={"name": "偷偷开一个"})).status_code == 403
        assert (await viewer.get(URL)).json() == {"items": []}

    owner = await login_as_editor(client, pg_url)
    cid = await open_collection(client)
    assert (await client.get(f"{URL}/{cid}")).json()["collection"]["ownerUserId"] == owner
    renamed = await client.patch(f"{URL}/{cid}", json={"name": "2026 春夏童鞋"})
    assert (renamed.status_code, renamed.json()["collection"]["name"]) == (200, "2026 春夏童鞋")
    assert (await client.get(URL, params={"scope": "all"})).status_code == 403

    async with make_client(app) as other:
        await login_as_editor(other, pg_url, username="maya")
        assert (await other.get(URL)).json()["items"] == []
        assert (await other.get(f"{URL}/{cid}")).status_code == 404
        assert (await other.patch(f"{URL}/{cid}", json={"name": "归我了"})).status_code == 404
        assert (await other.delete(f"{URL}/{cid}")).status_code == 404

    async with make_client(app) as governor:
        await login_as_root(governor, pg_url)
        listed = (await governor.get(URL, params={"scope": "all"})).json()["items"]
        assert [(item["id"], item["ownerUserId"]) for item in listed] == [(cid, owner)]
        assert (await governor.get(URL)).json()["items"] == []

    assert (await client.delete(f"{URL}/{cid}")).status_code == 204
    assert (await client.get(f"{URL}/{cid}")).status_code == 404


async def test_conversation_collection_and_task_attachment_and_cleanup(
    app: FastAPI, client: httpx.AsyncClient, pg_url: str
) -> None:
    await login_as_editor(client, pg_url)
    c1, c2 = await open_collection(client, "C1"), await open_collection(client, "C2")
    t1, t2 = await open_task(app, client, pg_url), await open_task(app, client, pg_url)

    conv = await open_conversation(client, taskId=t1, collectionId=c1)
    assert (conv["taskId"], conv["collectionId"]) == (t1, c1)

    cid = str(conv["id"])
    moved = await client.put(f"{CONVERSATIONS}/{cid}/collection", json={"collectionId": c2})
    assert moved.json()["conversation"]["collectionId"] == c2
    cleared = await client.put(f"{CONVERSATIONS}/{cid}/collection", json={"collectionId": None})
    assert cleared.json()["conversation"]["collectionId"] is None

    plain = await open_conversation(client)
    pid = str(plain["id"])
    assert (await client.put(f"{CONVERSATIONS}/{pid}/task", json={"taskId": t1})).json()[
        "conversation"
    ]["taskId"] == t1
    by_task = (await client.get(f"{CONVERSATIONS}/by-task/{t1}")).json()["items"]
    assert [item["id"] for item in by_task] == [pid, cid]

    async with make_client(app) as other:
        await login_as_editor(other, pg_url, username="maya")
        assert (await other.get(f"{CONVERSATIONS}/by-task/{t1}")).json()["items"] == []

    assert (await client.put(f"{CONVERSATIONS}/{pid}/task", json={"taskId": None})).json()[
        "conversation"
    ]["taskId"] is None
    assert (
        await client.put(f"{CONVERSATIONS}/{pid}/task", json={"taskId": MISSING_ID})
    ).status_code == 422

    # Deleting a collection or a task row only clears the column. Only drafts can be deleted
    # over HTTP and drafts never carry conversations, so the task row is removed directly.
    c3 = await open_collection(client, "C3")
    conv3 = await open_conversation(client, collectionId=c3, taskId=t2)
    conv3_id = str(conv3["id"])
    assert (await client.delete(f"{URL}/{c3}")).status_code == 204
    assert await column_of(pg_url, conv3_id, "collection_id") is None
    async with connected(pg_url) as conn:
        await conn.execute(text("DELETE FROM iclip.tasks WHERE id = CAST(:id AS uuid)"), {"id": t2})
    assert await column_of(pg_url, conv3_id, "task_id") is None
    assert await column_of(pg_url, str(conv["id"]), "task_id") == t1


async def test_sidebar_grouping_creation_order_privacy_and_filters(
    app: FastAPI, client: httpx.AsyncClient, pg_url: str
) -> None:
    owner = await login_as_editor(client, pg_url)
    col = await open_collection(client, "春季系列")
    empty = await open_collection(client, "还没往里放东西")
    early = await open_conversation(client, title="先建", collectionId=col)
    late = await open_conversation(client, title="后建", collectionId=col)
    loose_early = await open_conversation(client, title="没归类先建")
    loose_late = await open_conversation(client, title="没归类后建")

    # Edits preserve creation order
    assert (
        await client.patch(f"{CONVERSATIONS}/{early['id']}", json={"title": "改名"})
    ).status_code == 200
    tid = await open_task(app, client, pg_url)
    assert (
        await client.put(f"{CONVERSATIONS}/{loose_early['id']}/task", json={"taskId": tid})
    ).status_code == 200

    sidebar = (await client.get(CONVERSATIONS)).json()
    groups = {item["id"]: item for item in sidebar["collections"]}
    assert set(groups) == {col, empty}
    assert groups[col]["conversationCount"] == 2
    assert [item["id"] for item in groups[col]["page"]["items"]] == [late["id"], early["id"]]
    assert (groups[empty]["conversationCount"], groups[empty]["page"]["items"]) == (0, [])
    assert [item["id"] for item in sidebar["ungrouped"]["items"]] == [
        loose_late["id"],
        loose_early["id"],
    ]

    # Other user sees empty sidebar and empty collection pages
    async with make_client(app) as other:
        await login_as_editor(other, pg_url, username="maya")
        assert (await other.get(CONVERSATIONS)).json() == {
            "collections": [],
            "ungroupedCount": 0,
            "ungrouped": {"items": [], "nextCursor": None},
        }
        assert (
            (await other.get(f"{CONVERSATIONS}/by-collection/{col}")).json()
            == (await other.get(f"{CONVERSATIONS}/by-collection/{MISSING_ID}")).json()
            == {"items": [], "nextCursor": None}
        )

    # Run-state & completion filters
    await plant_job(
        pg_url, owner=owner, conversation_id=str(early["id"]), status="running", prompt_id="prm_r"
    )
    await plant_job(
        pg_url,
        owner=owner,
        conversation_id=str(loose_early["id"]),
        status="completed",
        prompt_id="prm_d",
    )
    await plant_job(
        pg_url,
        owner=owner,
        conversation_id=str(loose_late["id"]),
        status="failed",
        prompt_id="prm_f",
        ran=False,
    )

    everything = (await client.get(CONVERSATIONS)).json()
    running = (await client.get(CONVERSATIONS, params={"state": "running"})).json()
    running_col = next(c for c in running["collections"] if c["id"] == col)
    assert running_col["conversationCount"] == 1
    assert [i["id"] for i in running_col["page"]["items"]] == [early["id"]]
    assert (running["ungroupedCount"], running["ungrouped"]["items"]) == (0, [])
    ran = next(i for i in everything["ungrouped"]["items"] if i["id"] == loose_early["id"])
    assert ran["activity"] == {
        "busy": False,
        "pendingInteraction": "none",
        "lastTurnReason": "completed",
    }

    for conv in (early, loose_early):
        m = await client.put(f"{CONVERSATIONS}/{conv['id']}/completion", json={"completed": True})
        assert m.status_code == 200 and m.json()["conversation"]["completedAt"] is not None
    done = (await client.get(CONVERSATIONS, params={"state": "done"})).json()
    open_ = (await client.get(CONVERSATIONS, params={"state": "open"})).json()
    open_col = next(c for c in open_["collections"] if c["id"] == col)
    assert [i["id"] for i in done["ungrouped"]["items"]] == [loose_early["id"]]
    assert (open_["ungroupedCount"], open_col["conversationCount"]) == (1, 1)
    assert [
        i["id"]
        for i in (await client.get(f"{CONVERSATIONS}/ungrouped", params={"state": "done"})).json()[
            "items"
        ]
    ] == [loose_early["id"]]
    assert [
        i["id"]
        for i in (
            await client.get(f"{CONVERSATIONS}/by-collection/{col}", params={"state": "done"})
        ).json()["items"]
    ] == [early["id"]]
    assert (
        await client.put(
            f"{CONVERSATIONS}/{loose_early['id']}/completion", json={"completed": False}
        )
    ).json()["conversation"]["completedAt"] is None
    assert (await client.get(CONVERSATIONS, params={"state": "done"})).json()["ungroupedCount"] == 0


async def test_sidebar_cursor_pagination(client: httpx.AsyncClient, pg_url: str) -> None:
    await login_as_editor(client, pg_url)
    col = await open_collection(client)
    for i in range(11):
        await open_conversation(client, title=f"合集{i}", collectionId=col)
    for i in range(21):
        await open_conversation(client, title=f"零散{i}")

    sidebar = (await client.get(CONVERSATIONS)).json()
    group = sidebar["collections"][0]
    assert (group["conversationCount"], len(group["page"]["items"])) == (11, 10)
    assert (sidebar["ungroupedCount"], len(sidebar["ungrouped"]["items"])) == (21, 20)

    more_col = (
        await client.get(
            f"{CONVERSATIONS}/by-collection/{col}", params={"cursor": group["page"]["nextCursor"]}
        )
    ).json()
    assert len(more_col["items"]) == 1 and more_col["nextCursor"] is None

    more_loose = (
        await client.get(
            f"{CONVERSATIONS}/ungrouped", params={"cursor": sidebar["ungrouped"]["nextCursor"]}
        )
    ).json()
    assert len(more_loose["items"]) == 1
    assert len({i["id"] for i in [*sidebar["ungrouped"]["items"], *more_loose["items"]]}) == 21
    assert (
        await client.get(f"{CONVERSATIONS}/ungrouped", params={"cursor": "坏的"})
    ).status_code == 422


async def test_audit_filters_time_window_and_cursor_pagination(
    app: FastAPI, client: httpx.AsyncClient, pg_url: str
) -> None:
    owner = await login_as_editor(client, pg_url)
    tid = await open_task(app, client, pg_url)
    on_task = await open_conversation(client, taskId=tid, title="挂单的")
    loose = await open_conversation(client, title="没挂单的")
    await plant_job(
        pg_url, owner=owner, conversation_id=str(on_task["id"]), status="completed", prompt_id="a1"
    )
    await plant_job(
        pg_url, owner=owner, conversation_id=str(loose["id"]), status="running", prompt_id="a2"
    )
    assert (await client.get(AUDIT)).status_code == 403

    async with make_client(app) as governor:
        gov_id = await login_as_root(governor, pg_url)
        await open_conversation(governor, title="治理者自己的")

        all_rows = (await governor.get(AUDIT)).json()
        assert (len(all_rows["items"]), all_rows["total"], all_rows["runningTotal"]) == (3, 3, 1)
        assert {i["ownerUserId"] for i in all_rows["items"]} == {owner, gov_id}

        running = (await governor.get(AUDIT, params={"state": "running"})).json()
        assert ([i["id"] for i in running["items"]], running["total"], running["runningTotal"]) == (
            [loose["id"]],
            1,
            1,
        )

        assert (
            await client.put(
                f"{CONVERSATIONS}/{on_task['id']}/completion", json={"completed": True}
            )
        ).status_code == 200
        done = (await governor.get(AUDIT, params={"state": "done"})).json()
        assert ([i["id"] for i in done["items"]], done["total"], done["runningTotal"]) == (
            [on_task["id"]],
            1,
            1,
        )
        by_owner = (await governor.get(AUDIT, params={"ownerUserId": owner})).json()
        assert (by_owner["total"], by_owner["runningTotal"]) == (2, 1)
        by_task = (await governor.get(AUDIT, params={"taskId": tid})).json()
        assert ([i["id"] for i in by_task["items"]], by_task["total"], by_task["runningTotal"]) == (
            [on_task["id"]],
            1,
            0,
        )
        assert (
            await governor.get(
                AUDIT, params={"since": (datetime.now(UTC) + timedelta(days=1)).isoformat()}
            )
        ).json()["items"] == []
        for naive in (datetime.now(UTC).date().isoformat(), "2026-01-10T00:00:00"):
            assert (await governor.get(AUDIT, params={"since": naive})).status_code == 422

        # Cursor pagination + bad cursor
        p1 = (await governor.get(AUDIT, params={"limit": 2})).json()
        p2 = (await governor.get(AUDIT, params={"limit": 2, "cursor": p1["nextCursor"]})).json()
        assert (len(p1["items"]), len(p2["items"]), p2["nextCursor"]) == (2, 1, None)
        assert len({i["id"] for i in [*p1["items"], *p2["items"]]}) == 3
        assert (await governor.get(AUDIT, params={"cursor": "坏掉的"})).status_code == 422

        # Half-open [since, until) window
        since = datetime(2026, 10, 21, tzinfo=UTC)
        until = since + timedelta(days=1)
        win_ids: list[str] = []
        for idx, at in enumerate(
            (since - timedelta(microseconds=1), since, until - timedelta(microseconds=1), until)
        ):
            cid = str((await open_conversation(client, title=f"边界{idx}"))["id"])
            win_ids.append(cid)
            async with connected(pg_url) as conn:
                await conn.execute(
                    text("UPDATE iclip.conversations SET created_at = :at WHERE id = :id"),
                    {"at": at, "id": cid},
                )
            if at in (since, until):
                await plant_job(
                    pg_url, owner=owner, conversation_id=cid, status="running", prompt_id=f"w{idx}"
                )
        params = {"since": since.isoformat(), "until": until.isoformat(), "limit": 1}
        w1 = (await governor.get(AUDIT, params=params)).json()
        w2 = (await governor.get(AUDIT, params={**params, "cursor": w1["nextCursor"]})).json()
        assert ([i["id"] for i in w1["items"]], w1["total"], w1["runningTotal"]) == (
            [win_ids[2]],
            2,
            1,
        )
        assert ([i["id"] for i in w2["items"]], w2["total"], w2["runningTotal"]) == (
            [win_ids[1]],
            2,
            1,
        )
        w_next = (
            await governor.get(
                AUDIT,
                params={
                    "since": until.isoformat(),
                    "until": (until + timedelta(days=1)).isoformat(),
                },
            )
        ).json()
        assert ([i["id"] for i in w_next["items"]], w_next["total"], w_next["runningTotal"]) == (
            [win_ids[3]],
            1,
            1,
        )


async def test_governor_reads_live_and_deleted_conversations_read_only(
    app: FastAPI, client: httpx.AsyncClient, pg_url: str
) -> None:
    owner = await login_as_editor(client, pg_url)
    alive = str((await open_conversation(client, title="还在的"))["id"])
    gone = str((await open_conversation(client, title="删掉的"))["id"])
    await plant_job(pg_url, owner=owner, conversation_id=gone, status="failed", prompt_id="gone1")
    assert (
        await client.put(f"{CONVERSATIONS}/{gone}/completion", json={"completed": True})
    ).status_code == 200
    async with connected(pg_url) as conn:
        await conn.execute(
            text(
                "INSERT INTO agent_runtime.workspace_files "
                "(namespace, path, content, version, created_at, updated_at) "
                "VALUES (:ns, '分镜.md', '稿子', 1, now(), now())"
            ),
            {"ns": f"{owner}/{gone}"},
        )
    assert (await client.delete(f"{CONVERSATIONS}/{gone}")).status_code == 204
    assert (await client.get(f"{CONVERSATIONS}/{gone}/transcript")).status_code == 404

    async with make_client(app) as governor:
        await login_as_root(governor, pg_url)

        live_audit = (await governor.get(AUDIT)).json()
        assert [i["id"] for i in live_audit["items"]] == [alive] and live_audit["items"][0][
            "deletedAt"
        ] is None
        del_audit = (await governor.get(AUDIT, params={"deleted": "deleted"})).json()
        assert [i["id"] for i in del_audit["items"]] == [gone] and del_audit["items"][0][
            "deletedAt"
        ] is not None
        assert [
            i["id"]
            for i in (
                await governor.get(AUDIT, params={"deleted": "deleted", "state": "done"})
            ).json()["items"]
        ] == [gone]
        assert {
            i["id"] for i in (await governor.get(AUDIT, params={"deleted": "all"})).json()["items"]
        } == {alive, gone}
        assert (await governor.get(AUDIT, params={"deleted": "trashed"})).status_code == 422

        for cid, is_deleted in ((alive, False), (gone, True)):
            page = (await governor.get(f"{CONVERSATIONS}/{cid}/transcript")).json()
            assert page["owner_user_id"] == owner
            assert (page["deleted_at"] is not None) is is_deleted
            files = (await governor.get(f"{CONVERSATIONS}/{cid}/workspace/files")).json()["files"]
            if is_deleted:
                assert [f["path"] for f in files] == ["分镜.md"]
            assert (
                await governor.patch(f"{CONVERSATIONS}/{cid}", json={"title": "改"})
            ).status_code == 404
            assert (
                await governor.post(
                    f"{CONVERSATIONS}/{cid}/prompts",
                    json={
                        "prompt_id": f"prm_{cid[:6]}",
                        "content": [{"type": "text", "text": "发"}],
                    },
                )
            ).status_code == 404

        own = str((await open_conversation(governor, title="自己删的"))["id"])
        assert (await governor.delete(f"{CONVERSATIONS}/{own}")).status_code == 204
        assert (await governor.get(f"{CONVERSATIONS}/{own}/transcript")).status_code == 200
        assert (
            await governor.put(
                f"{CONVERSATIONS}/{own}/workspace/file",
                json={"path": "提纲.md", "content": "补一笔", "expectedVersion": 0},
            )
        ).status_code == 403
