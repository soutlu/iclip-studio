from __future__ import annotations

from pathlib import Path

import pytest

from iclip_video.film_view import FilmTextEdit
from iclip_video.iclip_studio.film.checks import check
from iclip_video.iclip_studio.film.film import Film
from iclip_video.iclip_studio.film.handoff import handoff_problems
from iclip_video.iclip_studio.film.migrate import (
    FilmMigrationError,
    migrate_project,
    needs_project_migration,
)
from iclip_video.iclip_studio.film.packages import GPT_IMAGE_PACKAGE, MEDIA_PACKAGE
from iclip_video.iclip_studio.film.prompts import render_picture, render_video
from iclip_video.iclip_studio.film.studio import edit_text
from tests.helpers.film import EXPECTED, FILM, FILM_NO_VIEW04, PHOTOS, RUN, RUN_NO_VIEW04

_EXAMPLE_DIR = Path(__file__).resolve().parents[1] / "helpers" / "film_example"
_V1_BOTH = (_EXAMPLE_DIR / "film-both-v1.icml").read_text(encoding="utf-8")
_V1_NO_VIEW04 = (_EXAMPLE_DIR / "film-no-view04-v1.icml").read_text(encoding="utf-8")

_PHOTO_A = PHOTOS["modelAPortraitPhoto"]
_PHOTO_B = PHOTOS["shoeSidePhoto"]


def test_v2_project_does_not_need_migration_and_returns_none() -> None:
    assert not needs_project_migration(FILM)
    assert migrate_project(FILM, RUN) is None
    assert not needs_project_migration(FILM_NO_VIEW04)
    assert migrate_project(FILM_NO_VIEW04, RUN_NO_VIEW04) is None


def test_migrating_canonical_v1_both_matches_expected_prompts_and_urls() -> None:
    assert needs_project_migration(_V1_BOTH)
    migrated = migrate_project(_V1_BOTH, RUN)
    assert migrated is not None
    assert not needs_project_migration(migrated)
    assert migrate_project(migrated, RUN) is None

    film = check(migrated, RUN)
    assert isinstance(film, Film) and not film.errors
    assert handoff_problems(film, migrated) == []

    for name, expected in EXPECTED["images"].items():
        node = film.project.nodes[name]
        pic = render_picture(film, node)
        assert pic.text == expected["prompt"], name
        assert [item.url for item in pic.images] == expected["input_str_list"], name

    for name, expected in EXPECTED["states"]["both"].items():
        node = film.project.nodes[name]
        group = render_video(film, node)
        assert group.global_settings == expected["shot"]["global_settings"], name
        assert [
            {"timestamps": list(cut.timestamps), "prompt": cut.prompt} for cut in group.timeline
        ] == expected["shot"]["timeline"], name
        assert [item.url for item in group.images] == expected["images"], name


def test_migrating_v1_no_view04_passes_checks_and_handoff() -> None:
    migrated = migrate_project(_V1_NO_VIEW04, RUN_NO_VIEW04)
    assert migrated is not None
    film = check(migrated, RUN_NO_VIEW04)
    assert isinstance(film, Film) and not film.errors
    assert handoff_problems(film, migrated) == []
    for name, expected in EXPECTED["states"]["no-view04"].items():
        node = film.project.nodes[name]
        group = render_video(film, node)
        assert group.global_settings == expected["shot"]["global_settings"], name
        assert [
            {"timestamps": list(cut.timestamps), "prompt": cut.prompt} for cut in group.timeline
        ] == expected["shot"]["timeline"], name
        assert [item.url for item in group.images] == expected["images"], name


def test_displaced_media_images_are_hoisted_so_leading_value_can_cite_them() -> None:
    v1 = f"""<?icml using="@iclip/markup@1"?>
<icml>
  <import as="text" from="@iclip/text@1"/>
  <import as="media" from="@iclip/media@1"/>
  <import as="film" from="@iclip/director@2"/>
  <import as="kit" source="@iclip/film-kits"/>
  <import as="seedance" from="@iclip/seedance@1"/>

  <text:Value id="视频拍摄与剪辑">固定机位，平视。</text:Value>
  <media:Image id="模特照片" src="{_PHOTO_A}"/>
  <text:Value id="全片人物">人物参考 @Image1。</text:Value>
  <film:Shots id="全片镜头">
    <film:Shot start="0.0" end="5.0">人物站立微笑。</film:Shot>
  </film:Shots>
  <text:Render id="全片提示词" template={{kit.multi-shot-video-v1}}>
    <text:Set name="capture" text={{视频拍摄与剪辑}}/>
    <text:Set name="person" text={{全片人物}}/>
    <text:Set name="shots" text={{全片镜头}}/>
  </text:Render>
  <seedance:ReferenceVideo id="全片" model="sd2.5" prompt={{全片提示词}} duration="5" aspect-ratio="9:16">
    <seedance:Reference image={{模特照片}}/>
  </seedance:ReferenceVideo>
</icml>
"""
    migrated = migrate_project(v1)
    assert migrated is not None
    film = check(migrated)
    assert isinstance(film, Film) and not film.errors
    children = film.project.root.children
    media_idx = next(
        i for i, n in enumerate(children) if film.project.is_a(n, "Image", MEDIA_PACKAGE)
    )
    capture_idx = next(i for i, n in enumerate(children) if n.attrs.get("id") == "视频拍摄与剪辑")
    assert media_idx < capture_idx

    edited = edit_text(
        migrated,
        None,
        film,
        [FilmTextEdit("value:视频拍摄与剪辑", text="固定机位，参考 @{模特照片}。")],
    )
    assert "@{模特照片}" in edited.source


def test_shared_value_reuses_when_same_image_and_clones_on_conflict() -> None:
    same_mapping = f"""<?icml using="@iclip/markup@1"?>
<icml>
  <import as="text" from="@iclip/text@1"/>
  <import as="media" from="@iclip/media@1"/>
  <import as="film" from="@iclip/director@2"/>
  <import as="kit" source="@iclip/film-kits"/>
  <import as="gpt" from="@iclip/gpt-image@1"/>
  <import as="seedance" from="@iclip/seedance@1"/>

  <media:Image id="照片A" src="{_PHOTO_A}"/>
  <media:Image id="照片B" src="{_PHOTO_B}"/>
  <text:Value id="拍摄">实拍。</text:Value>
  <text:Value id="共用主体">主体参考 @Image1。</text:Value>
  <text:Value id="取景">中景。</text:Value>
  <text:Render id="图1提示词" template={{kit.picture-v1}}>
    <text:Set name="capture" text={{拍摄}}/>
    <text:Set name="subject" text={{共用主体}}/>
    <text:Set name="framing" text={{取景}}/>
  </text:Render>
  <gpt:Image id="图1" prompt={{图1提示词}} aspect-ratio="9:16" resolution="2k">
    <gpt:Reference image={{照片A}}/>
  </gpt:Image>
  <text:Render id="图2提示词" template={{kit.picture-v1}}>
    <text:Set name="capture" text={{拍摄}}/>
    <text:Set name="subject" text={{共用主体}}/>
    <text:Set name="framing" text={{取景}}/>
  </text:Render>
  <gpt:Image id="图2" prompt={{图2提示词}} aspect-ratio="9:16" resolution="2k">
    <gpt:Reference image={{照片A}}/>
  </gpt:Image>
  <film:Shots id="全片镜头">
    <film:Shot start="0.0" end="5.0">镜头。</film:Shot>
  </film:Shots>
  <text:Render id="全片提示词" template={{kit.multi-shot-video-v1}}>
    <text:Set name="capture" text={{拍摄}}/>
    <text:Set name="shots" text={{全片镜头}}/>
  </text:Render>
  <seedance:ReferenceVideo id="全片" model="sd2.5" prompt={{全片提示词}} duration="5" aspect-ratio="9:16"/>
</icml>
"""
    migrated_same = migrate_project(same_mapping)
    assert migrated_same is not None
    assert "共用主体_图2" not in migrated_same

    conflict_mapping = same_mapping.replace(
        '<gpt:Image id="图2" prompt={图2提示词} aspect-ratio="9:16" resolution="2k">\n    <gpt:Reference image={照片A}/>',
        '<gpt:Image id="图2" prompt={图2提示词} aspect-ratio="9:16" resolution="2k">\n    <gpt:Reference image={照片B}/>',
    )
    migrated_conflict = migrate_project(conflict_mapping)
    assert migrated_conflict is not None
    film = check(migrated_conflict)
    assert isinstance(film, Film) and not film.errors
    assert [i.url for i in render_picture(film, film.project.nodes["图1"]).images] == [_PHOTO_A]
    assert [i.url for i in render_picture(film, film.project.nodes["图2"]).images] == [_PHOTO_B]


def test_forward_cited_generated_image_is_reordered_before_citing_value() -> None:
    v1 = """<?icml using="@iclip/markup@1"?>
<icml>
  <import as="text" from="@iclip/text@1"/>
  <import as="media" from="@iclip/media@1"/>
  <import as="film" from="@iclip/director@2"/>
  <import as="kit" source="@iclip/film-kits"/>
  <import as="gpt" from="@iclip/gpt-image@1"/>
  <import as="seedance" from="@iclip/seedance@1"/>

  <text:Value id="拍摄">实拍。</text:Value>
  <text:Value id="场景文字">棚拍场景参考 @Image1。</text:Value>
  <text:Value id="棚拍取景">空景平视。</text:Value>
  <text:Render id="棚拍设定图提示词" template={kit.picture-v1}>
    <text:Set name="capture" text={拍摄}/>
    <text:Set name="framing" text={棚拍取景}/>
  </text:Render>
  <gpt:Image id="棚拍设定图" prompt={棚拍设定图提示词} aspect-ratio="9:16" resolution="2k"/>
  <film:Shots id="全片镜头">
    <film:Shot start="0.0" end="5.0">空景推进。</film:Shot>
  </film:Shots>
  <text:Render id="全片提示词" template={kit.multi-shot-video-v1}>
    <text:Set name="capture" text={拍摄}/>
    <text:Set name="setting" text={场景文字}/>
    <text:Set name="shots" text={全片镜头}/>
  </text:Render>
  <seedance:ReferenceVideo id="全片" model="sd2.5" prompt={全片提示词} duration="5" aspect-ratio="9:16">
    <seedance:Reference image={棚拍设定图.image}/>
  </seedance:ReferenceVideo>
</icml>
"""
    migrated = migrate_project(v1)
    assert migrated is not None
    film = check(migrated)
    assert isinstance(film, Film) and not film.errors
    children = film.project.root.children
    img_idx = next(
        i for i, n in enumerate(children) if film.project.is_a(n, "Image", GPT_IMAGE_PACKAGE)
    )
    val_idx = next(i for i, n in enumerate(children) if n.attrs.get("id") == "场景文字")
    assert img_idx < val_idx


@pytest.mark.parametrize(
    "bad_v1",
    [
        pytest.param(
            '<?icml using="@iclip/markup@1"?>\n<icml>\n  <import as="gpt" from="@iclip/gpt-image@1"/>\n  <unclosed>\n</icml>',
            id="broken-xml",
        ),
        pytest.param(
            f'<?icml using="@iclip/markup@1"?>\n<icml>\n'
            f'  <import as="text" from="@iclip/text@1"/>\n'
            f'  <import as="media" from="@iclip/media@1"/>\n'
            f'  <import as="kit" source="@iclip/film-kits"/>\n'
            f'  <import as="gpt" from="@iclip/gpt-image@1"/>\n'
            f'  <media:Image id="照片A" src="{_PHOTO_A}"/>\n'
            f'  <text:Value id="拍摄">实拍</text:Value>\n'
            f'  <text:Value id="取景">参考 @Image9</text:Value>\n'
            f'  <text:Render id="提示词" template={{kit.picture-v1}}>\n'
            f'    <text:Set name="capture" text={{拍摄}}/>\n'
            f'    <text:Set name="framing" text={{取景}}/>\n'
            f"  </text:Render>\n"
            f'  <gpt:Image id="图1" prompt={{提示词}} aspect-ratio="9:16" resolution="2k">\n'
            f"    <gpt:Reference image={{照片A}}/>\n"
            f"  </gpt:Image>\n"
            f"</icml>",
            id="out-of-range-image-index",
        ),
        pytest.param(
            f'<?icml using="@iclip/markup@1"?>\n<icml>\n'
            f'  <import as="text" from="@iclip/text@1"/>\n'
            f'  <import as="media" from="@iclip/media@1"/>\n'
            f'  <import as="kit" source="@iclip/film-kits"/>\n'
            f'  <import as="gpt" from="@iclip/gpt-image@1"/>\n'
            f'  <media:Image id="照片A" src="{_PHOTO_A}"/>\n'
            f'  <text:Value id="拍摄">实拍</text:Value>\n'
            f'  <text:Value id="取景">中景</text:Value>\n'
            f'  <text:Render id="提示词" template={{kit.picture-v1}}>\n'
            f'    <text:Set name="capture" text={{拍摄}}/>\n'
            f'    <text:Set name="framing" text={{取景}}/>\n'
            f"  </text:Render>\n"
            f'  <gpt:Image id="图1" prompt={{提示词}} aspect-ratio="9:16" resolution="2k">\n'
            f"    <gpt:Reference image={{照片A}} for={{拍摄}}/>\n"
            f"  </gpt:Image>\n"
            f"</icml>",
            id="obsolete-for-attribute",
        ),
    ],
)
def test_invalid_or_obsolete_v1_raises_migration_error(bad_v1: str) -> None:
    with pytest.raises(FilmMigrationError):
        migrate_project(bad_v1)
