from __future__ import annotations

from dataclasses import dataclass

from iclip_video.iclip_studio.film.film import FILM_PATH, RUN_PATH, Film
from iclip_video.iclip_studio.film.markup import Node
from iclip_video.iclip_studio.film.prompts import (
    LINE_REFERENCE,
    video_shots,
    view_cite,
    written_texts,
)
from iclip_video.iclip_studio.film.studio import CDATA_MARK, COMMENT_MARK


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
    return [*_view_problems(film), *_markup_problems(film, project_source, videos)]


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


def _at(label: str, line: int, message: str) -> str:
    return f"{label} 第 {line} 行：{message}"


__all__ = ["PlacedView", "handoff_problems", "placed_views"]
