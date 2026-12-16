from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Final

from iclip_video.iclip_studio.film.film import FILM_PATH, RUN_PATH, Film
from iclip_video.iclip_studio.film.markup import Node
from iclip_video.iclip_studio.film.prompts import (
    LINE_REFERENCE,
    video_shots,
    view_cite,
    written_texts,
)
from iclip_video.iclip_studio.film.studio import CDATA_MARK, COMMENT_MARK

_ASCII_WORD: Final = re.compile(r"[A-Za-z0-9]+(?:'[A-Za-z0-9]+)?")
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
                PlacedView(image, view, number, shot, shot.text.startswith(view_cite(view)))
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
        *_markup_problems(film, project_source, videos),
        *_speech_problems(film, videos),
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
                    f"第 {view.number} 镜开头引用了机位图 {view.image}，但它还没有选用图片；"
                    f"在 {RUN_PATH} 补上它的 use，或去掉开头的「{cite}」",
                )
            )
        elif not view.cited and chosen is not None:
            problems.append(
                _at(
                    RUN_PATH,
                    chosen.line,
                    f"机位图 {view.image} 已选用图片，但第 {view.number} 镜开头没有引用它；"
                    f"在第 {view.number} 镜开头写「{cite}」，或删掉这条 use",
                )
            )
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
    words = len(_ASCII_WORD.findall(text))
    chars = len(_CJK_CHAR.findall(text))
    return (words / _MAX_WORDS_PER_SECOND) + (chars / _MAX_CHARS_PER_SECOND)


def _speech_problems(film: Film, videos: list[Node]) -> list[str]:
    if not film.lines:
        return []
    project = film.project
    problems: list[str] = []
    group_speech: list[tuple[Node, tuple[Node, str] | None]] = []

    for video in videos:
        vid_id = video.attrs["id"]
        last_spoken: tuple[Node, str] | None = None
        for number, shot in enumerate(project.kids(video_shots(project, video), "Shot"), start=1):
            refs = LINE_REFERENCE.findall(shot.text)
            texts = [film.lines[name].text.strip() for name in refs if name in film.lines]
            non_empty = [t for t in texts if t]
            if not non_empty:
                continue
            last_spoken = (shot, non_empty[-1])
            spoken = " ".join(non_empty)
            duration = float(shot.attrs["end"]) - float(shot.attrs["start"])
            needed = _min_speech_seconds(spoken)
            if needed > duration + _SPEECH_SLACK_SECONDS:
                problems.append(
                    _at(
                        FILM_PATH,
                        shot.line,
                        f"{vid_id} 第 {number} 镜（{duration:.1f} 秒）台词按语速上限至少需 "
                        f"{needed:.1f} 秒，请拉长该镜、匀到相邻镜头或精简台词",
                    )
                )
        group_speech.append((video, last_spoken))

    for idx in range(len(group_speech) - 1):
        video, tail_item = group_speech[idx]
        _, next_item = group_speech[idx + 1]
        if tail_item is not None and next_item is not None:
            tail_shot, tail_text = tail_item
            if tail_text.rstrip().endswith(_CONTINUATION_TAIL):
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


__all__ = ["PlacedView", "handoff_problems", "placed_views"]
