from __future__ import annotations

import uuid

from agent_runtime.file_store.store import VersionConflict
from iclip_video.iclip_studio.film.film import FILM_PATH, RUN_PATH

from iclip.app.conversation_film import ConversationFilmAdapter
from iclip.app.conversation_same_style import OLD_FILM_PATH
from iclip.app.film_migration import migrate_workspace_films
from iclip.common.errors import Conflict
from iclip.domains.identity.models import Principal
from iclip.platform.runtime_api.file_store.namespace import namespace_for
from iclip.platform.runtime_api.file_store.store import FileEntry
from tests.helpers.file_store import FakeFileStore, WorkspaceOver
from tests.helpers.film import FILM, GIVEN_IMAGES, RUN
from tests.helpers.media_probe import NoProbing

OWNER = uuid.UUID("77777777-7777-7777-7777-777777777777")
PRINCIPAL = Principal(
    kind="user",
    user_id=OWNER,
    permissions=frozenset({"agent:read", "agent:run"}),
    audit_label="t",
    username="t",
)

_PHOTO_URL = GIVEN_IMAGES[0]
_SHEET_URL = GIVEN_IMAGES[5]

_V1_PROJECT = f"""<?icml using="@iclip/markup@1"?>
<icml>
  <import as="text" from="@iclip/text@1"/>
  <import as="media" from="@iclip/media@1"/>
  <import as="film" from="@iclip/director@2"/>
  <import as="kit" source="@iclip/film-kits"/>
  <import as="gpt" from="@iclip/gpt-image@1"/>
  <import as="seedance" from="@iclip/seedance@1"/>

  <text:Value id="拍摄">自然光实拍。</text:Value>
  <media:Image id="产品照片" src="{_PHOTO_URL}"/>
  <text:Value id="场景取景">空景平视。</text:Value>
  <text:Render id="场景设定图提示词" template={{kit.picture-v1}}>
    <text:Set name="capture" text={{拍摄}}/>
    <text:Set name="framing" text={{场景取景}}/>
  </text:Render>
  <gpt:Image id="场景设定图" prompt={{场景设定图提示词}} aspect-ratio="9:16" resolution="2k"/>

  <text:Value id="全片产品">产品参考 @Image1。</text:Value>
  <text:Value id="全片场景">场景参考 @Image2。</text:Value>
  <film:Shots id="全片镜头">
    <film:Shot start="0.0" end="5.0">固定特写展示产品。</film:Shot>
  </film:Shots>
  <text:Render id="全片提示词" template={{kit.multi-shot-video-v1}}>
    <text:Set name="capture" text={{拍摄}}/>
    <text:Set name="product" text={{全片产品}}/>
    <text:Set name="setting" text={{全片场景}}/>
    <text:Set name="shots" text={{全片镜头}}/>
  </text:Render>
  <seedance:ReferenceVideo id="全片" model="sd2.5" prompt={{全片提示词}} duration="5" aspect-ratio="9:16">
    <seedance:Reference image={{产品照片}}/>
    <seedance:Reference image={{场景设定图.image}}/>
  </seedance:ReferenceVideo>
</icml>
"""

_V1_RUN = f"""<?icml using="@iclip/run-markup@1"?>
<icrun version="1">
  <film source="./film.icml"/>
  <import as="media" from="@iclip/media@1"/>
  <media:Image id="场景设定图-1" src="{_SHEET_URL}"/>
  <use output="场景设定图.image" image={{场景设定图-1}}/>
</icrun>
"""

_BROKEN_V1 = """<?icml using="@iclip/markup@1"?>
<icml>
  <import as="seedance" from="@iclip/seedance@1"/>
  <broken>
</icml>
"""


class ConflictOnceStore(WorkspaceOver):
    def __init__(self, failing_namespace: str) -> None:
        super().__init__(FakeFileStore())
        self._failing_namespace = failing_namespace

    async def write(
        self, namespace: str, path: str, content: str, *, expected_version: int | None = None
    ) -> FileEntry:
        if namespace == self._failing_namespace and expected_version is not None:
            raise Conflict(
                str(VersionConflict(path, expected=expected_version, actual=expected_version + 1))
            )
        return await super().write(namespace, path, content, expected_version=expected_version)


async def test_dry_run_counts_without_mutating_files() -> None:
    store = WorkspaceOver(FakeFileStore())
    cid_v1, cid_v2, cid_bad, cid_empty = uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    ns_v1 = namespace_for(OWNER, str(cid_v1))
    ns_v2 = namespace_for(OWNER, str(cid_v2))
    ns_bad = namespace_for(OWNER, str(cid_bad))
    ns_empty = namespace_for(OWNER, str(cid_empty))

    await store.write(ns_v1, FILM_PATH, _V1_PROJECT)
    await store.write(ns_v1, RUN_PATH, _V1_RUN)
    await store.write(ns_v1, OLD_FILM_PATH, _V1_PROJECT)
    await store.write(ns_v2, FILM_PATH, FILM)
    await store.write(ns_v2, RUN_PATH, RUN)
    await store.write(ns_bad, FILM_PATH, _BROKEN_V1)

    report = await migrate_workspace_films([ns_v1, ns_v2, ns_bad, ns_empty], store, dry_run=True)
    assert report.scanned_conversations == 4
    assert report.migrated == 2
    assert report.current == 1
    assert len(report.skipped) == 1
    assert report.skipped[0].namespace == ns_bad and report.skipped[0].path == FILM_PATH
    assert report.conflicts == ()

    stored_v1 = await store.read(ns_v1, FILM_PATH)
    assert (
        stored_v1 is not None
        and stored_v1.version == 1
        and "@iclip/seedance@1" in stored_v1.content
    )


async def test_migration_updates_v1_files_enables_studio_view_and_is_idempotent() -> None:
    store = WorkspaceOver(FakeFileStore())
    cid_v1, cid_v2, cid_bad = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    ns_v1 = namespace_for(OWNER, str(cid_v1))
    ns_v2 = namespace_for(OWNER, str(cid_v2))
    ns_bad = namespace_for(OWNER, str(cid_bad))

    await store.write(ns_v1, FILM_PATH, _V1_PROJECT)
    await store.write(ns_v1, RUN_PATH, _V1_RUN)
    await store.write(ns_v1, OLD_FILM_PATH, _V1_PROJECT)
    await store.write(ns_v2, FILM_PATH, FILM)
    await store.write(ns_v2, RUN_PATH, RUN)
    await store.write(ns_bad, FILM_PATH, _BROKEN_V1)

    first = await migrate_workspace_films([ns_v1, ns_v2, ns_bad], store, dry_run=False)
    assert first.migrated == 2
    assert first.current == 1
    assert len(first.skipped) == 1
    assert first.conflicts == ()

    v1_after = await store.read(ns_v1, FILM_PATH)
    old_after = await store.read(ns_v1, OLD_FILM_PATH)
    v2_after = await store.read(ns_v2, FILM_PATH)
    bad_after = await store.read(ns_bad, FILM_PATH)
    assert (
        v1_after is not None and v1_after.version == 2 and "@iclip/seedance@2" in v1_after.content
    )
    assert (
        old_after is not None
        and old_after.version == 2
        and "@iclip/seedance@2" in old_after.content
    )
    assert v2_after is not None and v2_after.version == 1
    assert bad_after is not None and bad_after.version == 1 and bad_after.content == _BROKEN_V1

    adapter = ConversationFilmAdapter(store=store, probe=NoProbing(), generation=None)
    view = await adapter.view(PRINCIPAL, OWNER, cid_v1)
    assert view is not None and view.problems == 0 and len(view.groups) == 1

    second = await migrate_workspace_films([ns_v1, ns_v2, ns_bad], store, dry_run=False)
    assert second.migrated == 0
    assert second.current == 3
    assert len(second.skipped) == 1


async def test_version_conflict_is_recorded_without_stopping_other_conversations() -> None:
    cid_conflict, cid_ok = uuid.uuid4(), uuid.uuid4()
    ns_conflict = namespace_for(OWNER, str(cid_conflict))
    ns_ok = namespace_for(OWNER, str(cid_ok))
    store = ConflictOnceStore(failing_namespace=ns_conflict)

    await store.write(ns_conflict, FILM_PATH, _V1_PROJECT)
    await store.write(ns_ok, FILM_PATH, _V1_PROJECT)

    report = await migrate_workspace_films([ns_conflict, ns_ok], store, dry_run=False)
    assert report.conflicts == (f"{ns_conflict}/{FILM_PATH}",)
    assert report.migrated == 1
    ok_after = await store.read(ns_ok, FILM_PATH)
    assert ok_after is not None and ok_after.version == 2
