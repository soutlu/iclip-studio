from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass
from itertools import pairwise
from typing import Final

from iclip_video.iclip_studio.film.document import Document
from iclip_video.iclip_studio.film.film import FILM_PATH, RUN_PATH, Film
from iclip_video.iclip_studio.film.markup import Node
from iclip_video.iclip_studio.film.packages import MEDIA_PACKAGE
from iclip_video.iclip_studio.film.prompts import (
    LINE_REFERENCE,
    cited_names,
    image_reference,
    video_shots,
    view_cite,
    written_texts,
)
from iclip_video.iclip_studio.film.studio import CDATA_MARK, COMMENT_MARK, MUSIC_VALUE

_LATIN: Final = r"0-9A-Za-z\u00c0-\u024f\u1e00-\u1eff"
_LATIN_WORD: Final = re.compile(rf"[{_LATIN}]+(?:['\u2019][{_LATIN}]+)?")
_CJK_CHAR: Final = re.compile(r"[\u4e00-\u9fff]")
_MAX_WORDS_PER_SECOND: Final = 3.2
_MAX_CHARS_PER_SECOND: Final = 5.0
_SPEECH_SLACK_SECONDS: Final = 0.15
_CONTINUATION_TAIL: Final = (",", "，", "、", "；", ";", "—", "-")


@dataclass(frozen=True, slots=True)
class PlacedView:
    """视频里一个镜头的生成机位图；``cited`` 表示这一镜正文开头引用了它。"""

    image: str
    reference: str
    video: str
    number: int
    shot: Node

    cited: bool


def placed_views(film: Film) -> list[PlacedView]:
    project = film.project
    placed: list[PlacedView] = []
    for video in project.find("ReferenceVideo"):
        for number, shot in enumerate(project.kids(video_shots(project, video), "Shot"), start=1):
            view = shot.reference("view")
            if view is None:
                continue
            image = view.partition(".")[0]
            if project.declared(project.nodes[image]).generation is None:
                continue
            placed.append(
                PlacedView(
                    image,
                    view,
                    video.attrs["id"],
                    number,
                    shot,
                    shot.text.startswith(view_cite(view)),
                )
            )
    return placed


def handoff_problems(film: Film, project_source: str) -> list[str]:
    """查制作页能打开、但交给用户之前要改掉的写法；只给 check_film 用，制作页加载和生图不能跑到这里。"""

    project = film.project
    videos = project.find("ReferenceVideo")
    if not videos:
        return [_at(FILM_PATH, project.root.line, "工程里还没有视频节点，至少写一个")]
    return [
        *_view_problems(film),
        *_unused_problems(film, videos),
        *_markup_problems(film, project_source, videos),
        *_pace_problems(film, videos),
        *_split_sentence_problems(film, videos),
    ]


def _view_problems(film: Film) -> list[str]:
    uses = (
        {}
        if film.run is None
        else {
            node.attrs["output"].partition(".")[0]: node
            for node in film.run.root.children
            if node.tag == "use"
        }
    )
    problems: list[str] = []
    for view in placed_views(film):
        chosen = uses.get(view.image)
        cite = view_cite(view.reference)
        if view.cited and chosen is None:
            problems.append(
                _at(
                    FILM_PATH,
                    view.shot.line,
                    f"{view.video} 第 {view.number} 镜开头引用了机位图 {view.image}，"
                    f"但它还没有选用图片；去掉开头的「{cite}」，保留 view 属性",
                )
            )
        elif not view.cited and chosen is not None:
            problems.append(
                _at(
                    RUN_PATH,
                    chosen.line,
                    f"机位图 {view.image} 已选用图片，但 {view.video} 第 {view.number} 镜开头"
                    f"没有引用它；在该镜开头补上「{cite}」",
                )
            )
    return problems


def uncited_photos(film: Film) -> list[str]:
    """登记了却没有被文字或镜头引用的照片名；允许这样留着（用户会在制作页删掉引用），只用来提示。"""

    project = film.project
    cited = _attribute_targets(project).union(*_text_cites(project).values())
    photos = [node.attrs["id"] for node in project.find("Image", MEDIA_PACKAGE)]
    return [name for name in photos if name not in cited]


def _attribute_targets(project: Document) -> set[str]:
    return {
        reference.partition(".")[0]
        for node in project.root.walk()
        for attr in node.attrs
        if (reference := node.reference(attr)) is not None
    }


def _text_cites(project: Document) -> dict[Node, list[str]]:
    return {
        node: cited_names(node.text)
        for node in project.root.walk()
        if project.is_a(node, "Value") or project.is_a(node, "Shot")
    }


def _unused_problems(film: Film, videos: list[Node]) -> list[str]:
    project = film.project
    used = _attribute_targets(project)
    cites = _text_cites(project)
    pictures = film.image_nodes()
    filmed = {text for video in videos for text in written_texts(project, video)}
    drawn = {text for picture in pictures for text in written_texts(project, picture)}
    # 只写给生图节点的引用，要那张图自己用上了才算数；引用只能指向前面的节点，倒着走一遍就够
    used |= {
        name
        for text, names in cites.items()
        if text in filmed or text not in drawn
        for name in names
    }
    for picture in reversed(pictures):
        if picture.attrs["id"] in used:
            used |= {name for text in written_texts(project, picture) for name in cites[text]}
    problems: list[str] = []
    for name, node in project.nodes.items():
        if name in used or name == MUSIC_VALUE:
            continue
        if project.is_a(node, "Value"):
            message = f"{name} 没有被任何提示词用到；需要就填进对应的槽，不需要就删掉"
        elif project.is_a(node, "Render"):
            message = (
                f"{name} 没有被任何图片或视频用到；需要就写进对应节点的 prompt，"
                "不需要就连同只给它用的文字一起删掉"
            )
        elif node in pictures:
            reference = image_reference(project, name)
            chosen = f"、{RUN_PATH} 里对应的 use " if name in film.selected else ""
            message = (
                f"{name} 没有用进任何视频；是机位图就在对应镜头写 view={{{reference}}}，"
                f"是设定图就在用到它的文字里写 @{{{reference}}}，"
                f"不需要就连同只给它用的提示词和文字{chosen}一起删掉"
            )
        else:
            continue
        problems.append(_at(FILM_PATH, node.line, message))
    return problems


def _markup_problems(film: Film, source: str, videos: list[Node]) -> list[str]:
    project = film.project
    texts = dict.fromkeys(text for video in videos for text in written_texts(project, video))
    said = dict.fromkeys(
        name
        for text in texts
        if project.is_a(text, "Shot")
        for name in LINE_REFERENCE.findall(text.text)
    )
    problems: list[str] = []
    for text in texts:
        if text.inner is None:
            continue
        raw = source[text.inner[0] : text.inner[1]]
        if COMMENT_MARK in raw:
            problems.append(_at(FILM_PATH, text.line, f"{text.tag} 里面不能写注释，挪到标签外面"))
        if CDATA_MARK in raw:
            problems.append(
                _at(
                    FILM_PATH,
                    text.line,
                    f"{text.tag} 里面不能写 <![CDATA[…]]>，去掉外壳，把 & 写成 &amp;、< 写成 &lt;",
                )
            )
    for name in said:
        line = film.lines[name]
        if line.span is None:
            problems.append(
                _at(FILM_PATH, line.line, f"台词 {name} 里面不能写注释，挪到段与段之间")
            )
    return problems


def _min_speech_seconds(text: str) -> float:
    words = len(_LATIN_WORD.findall(text))
    chars = len(_CJK_CHAR.findall(text))
    return words / _MAX_WORDS_PER_SECOND + chars / _MAX_CHARS_PER_SECOND


def _spoken_shots(film: Film, video: Node) -> Iterator[tuple[int, Node, list[str]]]:
    project = film.project
    for number, shot in enumerate(project.kids(video_shots(project, video), "Shot"), start=1):
        lines = [film.lines[name].text for name in LINE_REFERENCE.findall(shot.text)]
        if lines:
            yield number, shot, lines


def _pace_problems(film: Film, videos: list[Node]) -> list[str]:
    problems: list[str] = []
    for video in videos:
        vid_id = video.attrs["id"]
        for number, shot, lines in _spoken_shots(film, video):
            duration = float(shot.attrs["end"]) - float(shot.attrs["start"])
            needed = _min_speech_seconds(" ".join(lines))
            if needed > duration + _SPEECH_SLACK_SECONDS:
                problems.append(
                    _at(
                        FILM_PATH,
                        shot.line,
                        f"{vid_id} 第 {number} 镜（{duration:.1f} 秒）台词按语速上限至少需 "
                        f"{needed:.1f} 秒，请拉长该镜或把部分台词匀到相邻镜头",
                    )
                )
    return problems


def _split_sentence_problems(film: Film, videos: list[Node]) -> list[str]:
    problems: list[str] = []
    groups = [(video, list(_spoken_shots(film, video))) for video in videos]
    for (video, shots), (_, following) in pairwise(groups):
        if shots and following:
            _, tail_shot, lines = shots[-1]
            if lines[-1].endswith(_CONTINUATION_TAIL):
                problems.append(
                    _at(
                        FILM_PATH,
                        tail_shot.line,
                        f"{video.attrs['id']} 末尾台词未结束就在组界断开，请按完整句子划分镜头组",
                    )
                )
    return problems


def _at(label: str, line: int, message: str) -> str:
    return f"{label} 第 {line} 行：{message}"


__all__ = ["PlacedView", "handoff_problems", "placed_views", "uncited_photos"]
