from __future__ import annotations

from dataclasses import dataclass

from iclip_video.iclip_studio.film.film import FILM_PATH, RUN_PATH, Film
from iclip_video.iclip_studio.film.markup import Node
from iclip_video.iclip_studio.film.prompts import (
    LINE_REFERENCE,
    references,
    video_shots,
    written_texts,
)
from iclip_video.iclip_studio.film.studio import CDATA_MARK, COMMENT_MARK


@dataclass(frozen=True, slots=True)
class PlacedView:
    image: str
    video: Node
    number: int

    reference: Node | None
    position: int | None


def placed_views(film: Film) -> list[PlacedView]:
    project = film.project
    placed: list[PlacedView] = []
    for video in project.find("ReferenceVideo"):
        listing = references(project, video)
        names = [(item.reference("image") or "").partition(".")[0] for item in listing]
        for number, shot in enumerate(project.kids(video_shots(project, video), "Shot"), start=1):
            view = shot.reference("view")
            if view is None:
                continue
            image = view.partition(".")[0]
            if project.declared(project.nodes[image]).generation is None:
                continue
            index = names.index(image) if image in names else None
            placed.append(
                PlacedView(
                    image,
                    video,
                    number,
                    None if index is None else listing[index],
                    None if index is None else index + 1,
                )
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
        video = view.video.attrs["id"]
        chosen = uses.get(view.image)
        if view.reference is not None and chosen is None:
            problems.append(
                _at(
                    FILM_PATH,
                    view.reference.line,
                    f"机位图 {view.image} 列进了视频 {video} 的参考图，但还没有选用图片；"
                    f"在 {RUN_PATH} 补上它的 use，或去掉这一条和第 {view.number} 镜开头的"
                    f"「参考@Image{view.position}，」并修正其它受影响的图片编号",
                )
            )
        elif view.reference is None and chosen is not None:
            problems.append(
                _at(
                    RUN_PATH,
                    chosen.line,
                    f"机位图 {view.image} 已选用图片，但没有列进视频 {video} 的参考图；"
                    f"列进去并在第 {view.number} 镜开头写「参考@ImageN，」、修正其它受影响的图片编号，"
                    "或删掉这条 use",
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
