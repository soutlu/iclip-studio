from __future__ import annotations

import math
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Final

from iclip_video.iclip_studio.film.document import Document
from iclip_video.iclip_studio.film.film import Film
from iclip_video.iclip_studio.film.kits import (
    VIDEO_SETTING_SLOTS,
    VIDEO_SHOTS_SLOT,
)
from iclip_video.iclip_studio.film.markup import IMAGE_REFERENCE, Node
from iclip_video.shot_document import (
    StoredTimelineItem,
    StoredVideoShotPrompt,
    VideoShotDocumentRow,
)
from iclip_video.shot_rules import image_indexes_of

# 镜头正文里的台词引用 {段名}；前面带 @ 的是图片引用，不算
LINE_REFERENCE: Final = re.compile(r"(?<!@)\{([^{}]*)\}")

_SENTENCE_END: Final = "。！？.!?…」）)"
_LATIN_END: Final = ".!?)"


@dataclass(frozen=True, slots=True)
class ListedImage:
    image: str

    url: str | None


@dataclass(frozen=True, slots=True)
class PictureImage:
    image: str

    url: str | None

    number: int


class _Listed:
    __slots__ = ()
    images: tuple[ListedImage, ...]

    @property
    def missing(self) -> tuple[str, ...]:
        return tuple(item.image for item in self.images if item.url is None)

    @property
    def image_urls(self) -> tuple[str, ...]:
        urls = tuple(item.url for item in self.images if item.url is not None)
        if len(urls) != len(self.images):
            raise RuntimeError(f"参考图 {'、'.join(self.missing)} 没有图，不能发送")
        return urls


@dataclass(frozen=True, slots=True)
class PicturePrompt(_Listed):
    runs: tuple[str | PictureImage, ...]
    images: tuple[ListedImage, ...]

    @property
    def text(self) -> str:
        return "".join(run if isinstance(run, str) else f"@Image{run.number}" for run in self.runs)


@dataclass(frozen=True, slots=True)
class ShotCut:
    timestamps: tuple[float, float]
    prompt: str


@dataclass(frozen=True, slots=True)
class ShotGroup(_Listed):
    global_settings: str
    timeline: tuple[ShotCut, ...]
    images: tuple[ListedImage, ...]
    seconds: int


def slot_values(project: Document, render: Node) -> dict[str, list[Node]]:
    kit = project.template(_required(render, "template"))
    filled: dict[str, list[Node]] = {slot.name: [] for slot in kit.slots}
    for child in render.children:
        if project.is_a(child, "Set") or project.is_a(child, "Append"):
            value = project.nodes[_required(child, "text")]
            filled.setdefault(child.attrs["name"], []).append(value)
    return filled


def view_cite(reference: str) -> str:
    """选用了图片的机位图写在它那一镜正文开头的引用；``reference`` 是镜头 view 属性的写法。"""

    return f"参考@{{{reference}}}，"


def image_reference(project: Document, name: str) -> str:
    """图片节点在文字里的引用写法：照片是节点名，生成的图是「节点名.image」。"""

    output = project.declared(project.nodes[name]).output
    assert output is not None, f"{name} 是图片节点"
    return f"{name}.{output[0]}" if output[0] else name


def cited_names(text: str) -> list[str]:
    """文字里每处图片引用指向的节点名，按出现先后，重复的照列。"""

    return [found.group(1).partition(".")[0] for found in IMAGE_REFERENCE.finditer(text)]


def is_kit(project: Document, node: Node, kit: str) -> bool:
    if not project.is_a(node, "Render"):
        return False
    return project.template(_required(node, "template")).name == kit


def video_shots(project: Document, video: Node) -> Node:
    prompt = project.nodes[_required(video, "prompt")]
    return slot_values(project, prompt)[VIDEO_SHOTS_SLOT][0]


def written_texts(project: Document, node: Node) -> list[Node]:
    prompt = project.nodes[_required(node, "prompt")]
    texts: list[Node] = []
    for values in slot_values(project, prompt).values():
        for value in values:
            if project.is_a(value, "Shots"):
                texts += project.kids(value, "Shot")
            else:
                texts.append(value)
    return texts


def listed_images(film: Film, node: Node) -> tuple[ListedImage, ...]:
    """生成节点的参考图：最终提示词里引用到的图片，按第一次出现的先后，同一节点只算一张。"""

    if film.project.is_a(node, "ReferenceVideo"):
        settings, cuts = _video_parts(film, node)
        return _listed(film, [settings, *(text for _, text in cuts)])
    return _listed(film, [_picture_body(film.project, node)])


def number_images(text: str, images: Sequence[ListedImage]) -> str:
    """把文字里的图片引用换成 @ImageN，N 是这张图在 ``images`` 里的位置。"""

    numbers = {item.image: number for number, item in enumerate(images, start=1)}
    return IMAGE_REFERENCE.sub(
        lambda found: f"@Image{numbers[found.group(1).partition('.')[0]]}", text
    )


def render_picture(film: Film, image: Node) -> PicturePrompt:
    body = _picture_body(film.project, image)
    images = _listed(film, [body])
    numbers = {item.image: number for number, item in enumerate(images, start=1)}
    runs: list[str | PictureImage] = []
    for index, piece in enumerate(IMAGE_REFERENCE.split(body)):
        if index % 2:
            number = numbers[piece.partition(".")[0]]
            listed = images[number - 1]
            runs.append(PictureImage(listed.image, listed.url, number))
        elif piece:
            runs.append(piece)
    return PicturePrompt(tuple(runs), images)


def render_video(film: Film, video: Node) -> ShotGroup:
    settings, cuts = _video_parts(film, video)
    images = _listed(film, [settings, *(text for _, text in cuts)])
    return ShotGroup(
        global_settings=number_images(settings, images),
        timeline=tuple(ShotCut(times, number_images(text, images)) for times, text in cuts),
        images=images,
        seconds=math.ceil(cuts[-1][0][1]),
    )


def _listed(film: Film, texts: Iterable[str]) -> tuple[ListedImage, ...]:
    names = dict.fromkeys(name for text in texts for name in cited_names(text))
    return tuple(ListedImage(name, film.image_url(name)) for name in names)


def _picture_body(project: Document, image: Node) -> str:
    prompt = project.nodes[_required(image, "prompt")]
    kit = project.template(_required(prompt, "template"))
    filled = slot_values(project, prompt)
    sections: list[str] = []
    for slot in kit.slots:
        body = ""
        for value in filled[slot.name]:
            body = _join(body, value.text)
        if body:
            sections.append(f"{slot.label}\n{body}")
    return "\n\n".join(sections)


def _video_parts(film: Film, video: Node) -> tuple[str, list[tuple[tuple[float, float], str]]]:
    project = film.project
    prompt = project.nodes[_required(video, "prompt")]
    kit = project.template(_required(prompt, "template"))
    filled = slot_values(project, prompt)
    sections: list[str] = []
    for name in VIDEO_SETTING_SLOTS:
        slot = kit.slot(name)
        assert slot is not None, f"{name} 在读模板时已经查过"
        body = "\n".join(value.text for value in filled[name])
        if body:
            sections.append(f"{slot.label}\n{body}")
    cuts = [
        (
            (float(shot.attrs["start"]), float(shot.attrs["end"])),
            LINE_REFERENCE.sub(
                lambda found: "{" + film.lines[found.group(1)].text + "}", shot.text
            ),
        )
        for shot in project.kids(video_shots(project, video), "Shot")
    ]
    return "\n\n".join(sections), cuts


def video_row(film: Film, video: Node, index: int) -> VideoShotDocumentRow:
    group = render_video(film, video)
    return VideoShotDocumentRow(
        index=index,
        prompt=StoredVideoShotPrompt(
            global_settings=group.global_settings,
            timeline=[
                StoredTimelineItem(
                    timestamps=list(cut.timestamps),
                    prompt=cut.prompt,
                    image_indexes=image_indexes_of(cut.prompt),
                )
                for cut in group.timeline
            ],
        ),
        seconds=int(video.attrs["duration"]),
        image_urls=list(group.image_urls),
    )


def _ended(text: str) -> str:
    return text if not text or text[-1] in _SENTENCE_END else text + "。"


def _join(left: str, right: str) -> str:
    if not left or not right:
        return left or right
    left = _ended(left)
    return left + (" " if left[-1] in _LATIN_END else "") + right


def _required(node: Node, name: str) -> str:
    reference = node.reference(name)
    assert reference is not None, f"{node.tag} 的 {name} 在读文件时已经查过"
    return reference


__all__ = [
    "LINE_REFERENCE",
    "ListedImage",
    "PictureImage",
    "PicturePrompt",
    "ShotCut",
    "ShotGroup",
    "cited_names",
    "image_reference",
    "is_kit",
    "listed_images",
    "number_images",
    "render_picture",
    "render_video",
    "slot_values",
    "video_row",
    "video_shots",
    "view_cite",
    "written_texts",
]
