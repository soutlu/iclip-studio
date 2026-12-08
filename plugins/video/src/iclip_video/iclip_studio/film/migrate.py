from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from itertools import takewhile
from typing import Final

from iclip_video.iclip_studio.film.checks import check
from iclip_video.iclip_studio.film.film import FILM_PATH
from iclip_video.iclip_studio.film.markup import MarkupError, Node, parse
from iclip_video.iclip_studio.film.packages import (
    DIRECTOR_PACKAGE,
    GPT_IMAGE_PACKAGE,
    MEDIA_PACKAGE,
    PROJECT_MARKUP,
    PROJECT_ROOT,
    SEEDANCE_PACKAGE,
    TEXT_PACKAGE,
)
from iclip_video.iclip_studio.film.prompts import cited_names

_V1_GPT_REF: Final = "@iclip/gpt-image@1"
_V1_SEEDANCE_REF: Final = "@iclip/seedance@1"
_V1_UPGRADES: Final[dict[str, str]] = {
    _V1_GPT_REF: GPT_IMAGE_PACKAGE.ref,
    _V1_SEEDANCE_REF: SEEDANCE_PACKAGE.ref,
}
_V1_MARK: Final = re.compile(r"@image\s*(\d*)", re.IGNORECASE)


class FilmMigrationError(ValueError):
    """旧版工程文件无法无损升到当前版本时抛出。"""


@dataclass(frozen=True, slots=True)
class _Prefixes:
    text: frozenset[str]
    media: frozenset[str]
    film: frozenset[str]
    gpt: frozenset[str]
    seedance: frozenset[str]

    @property
    def generation_tags(self) -> frozenset[str]:
        return frozenset(
            [*(f"{p}:Image" for p in self.gpt), *(f"{p}:ReferenceVideo" for p in self.seedance)]
        )

    @property
    def reference_tags(self) -> frozenset[str]:
        return frozenset(f"{p}:Reference" for p in (self.gpt | self.seedance))

    @property
    def value_tags(self) -> frozenset[str]:
        return frozenset(f"{p}:Value" for p in self.text)

    @property
    def render_tags(self) -> frozenset[str]:
        return frozenset(f"{p}:Render" for p in self.text)

    @property
    def slot_tags(self) -> frozenset[str]:
        return frozenset([*(f"{p}:Set" for p in self.text), *(f"{p}:Append" for p in self.text)])

    @property
    def media_tags(self) -> frozenset[str]:
        return frozenset(f"{p}:Image" for p in self.media)

    @property
    def shots_tags(self) -> frozenset[str]:
        return frozenset(f"{p}:Shots" for p in self.film)

    @property
    def shot_tags(self) -> frozenset[str]:
        return frozenset(f"{p}:Shot" for p in self.film)


@dataclass(frozen=True, slots=True)
class _ValueRewrite:
    gen_id: str
    slot_node: Node
    new_inner: str


def needs_project_migration(project_source: str) -> bool:
    """判断工程文件是否使用旧版 @1 生图/视频包并需要迁移。"""
    if _V1_GPT_REF not in project_source and _V1_SEEDANCE_REF not in project_source:
        return False
    try:
        chosen, root = parse(project_source, using=PROJECT_MARKUP)
    except MarkupError:
        return False
    if chosen != PROJECT_MARKUP or root.tag != PROJECT_ROOT:
        return False
    return any(
        node.tag == "import" and node.attrs.get("from") in _V1_UPGRADES for node in root.children
    )


def migrate_project(project_source: str, run_source: str | None = None) -> str | None:
    """将 v1 工程文件无损转换为当前 v2 格式；已是最新版本时返回 None。

    转换覆盖四件事：升级生图/视频包版本至 @2、移除生成节点下的 Reference 子标签、
    把正文中的 @ImageK 精确改写为 @{引用}（含共用文本冲突克隆）、置顶错位的顶层照片节点
    并修正前向引用顺序。转换结果必须通过 check() 校验，否则抛出 FilmMigrationError。
    """
    if _V1_GPT_REF not in project_source and _V1_SEEDANCE_REF not in project_source:
        return None
    try:
        chosen, root = parse(project_source, using=PROJECT_MARKUP)
    except MarkupError as exc:
        raise FilmMigrationError(f"{FILM_PATH} 第 {exc.line} 行：{exc.message}") from exc
    if chosen != PROJECT_MARKUP or root.tag != PROJECT_ROOT:
        raise FilmMigrationError(f"{FILM_PATH} 第 1 行：只认 {PROJECT_MARKUP} 的 <{PROJECT_ROOT}>")

    v1_imports = [
        node
        for node in root.children
        if node.tag == "import" and node.attrs.get("from") in _V1_UPGRADES
    ]
    if not v1_imports:
        return None

    stage1 = _rewrite_references(project_source, root, v1_imports)
    stage2 = _hoist_media_images(stage1)
    final_source = _fix_forward_cites(stage2)

    checked = check(final_source, run_source)
    problems = checked if isinstance(checked, list) else checked.errors
    if problems:
        raise FilmMigrationError("；".join(problems))
    return final_source


def _collect_prefixes(root: Node) -> _Prefixes:
    text: set[str] = set()
    media: set[str] = set()
    film: set[str] = set()
    gpt: set[str] = set()
    seedance: set[str] = set()
    for node in root.children:
        if node.tag != "import":
            continue
        alias = node.attrs.get("as")
        source_pkg = node.attrs.get("from")
        if not alias or not source_pkg:
            continue
        if source_pkg == TEXT_PACKAGE.ref:
            text.add(alias)
        elif source_pkg == MEDIA_PACKAGE.ref:
            media.add(alias)
        elif source_pkg == DIRECTOR_PACKAGE.ref:
            film.add(alias)
        elif source_pkg in (_V1_GPT_REF, GPT_IMAGE_PACKAGE.ref):
            gpt.add(alias)
        elif source_pkg in (_V1_SEEDANCE_REF, SEEDANCE_PACKAGE.ref):
            seedance.add(alias)
    return _Prefixes(
        text=frozenset(text),
        media=frozenset(media),
        film=frozenset(film),
        gpt=frozenset(gpt),
        seedance=frozenset(seedance),
    )


def _rewrite_references(source: str, root: Node, v1_imports: Sequence[Node]) -> str:
    prefixes = _collect_prefixes(root)
    nodes_by_id = {node.attrs["id"]: node for node in root.children if "id" in node.attrs}
    used_ids = set(nodes_by_id)
    edits: list[tuple[int, int, str]] = []

    for imp in v1_imports:
        outer = _require_span(imp.outer, imp, "import 位置信息缺失")
        old_pkg = imp.attrs["from"]
        new_pkg = _V1_UPGRADES[old_pkg]
        edits.append((outer[0], outer[1], source[outer[0] : outer[1]].replace(old_pkg, new_pkg, 1)))

    value_rewrites: dict[Node, list[_ValueRewrite]] = {}
    shot_rewrites: dict[Node, str] = {}

    for gen in root.children:
        if gen.tag not in prefixes.generation_tags:
            continue
        gen_id = gen.attrs.get("id")
        if not gen_id:
            raise FilmMigrationError(f"{FILM_PATH} 第 {gen.line} 行：生成节点缺少 id")
        refs = _extract_generation_refs(gen, prefixes)
        if not gen.self_closing:
            opening = _require_span(gen.opening, gen, "生成节点开标签缺失")
            outer = _require_span(gen.outer, gen, "生成节点外框缺失")
            self_closed = source[opening[0] : opening[1] - 1].rstrip() + "/>"
            edits.append((outer[0], outer[1], self_closed))

        prompt_id = gen.reference("prompt")
        if not prompt_id or prompt_id not in nodes_by_id:
            raise FilmMigrationError(
                f"{FILM_PATH} 第 {gen.line} 行：生成节点缺少有效的 prompt 引用"
            )
        render = nodes_by_id[prompt_id]
        if render.tag not in prefixes.render_tags:
            raise FilmMigrationError(f"{FILM_PATH} 第 {gen.line} 行：生成节点的 prompt 不是 Render")

        for slot_node in render.children:
            if slot_node.tag not in prefixes.slot_tags:
                continue
            target_id = slot_node.reference("text")
            if not target_id or target_id not in nodes_by_id:
                raise FilmMigrationError(
                    f"{FILM_PATH} 第 {slot_node.line} 行：槽位缺少有效的 text 引用"
                )
            target = nodes_by_id[target_id]
            if target.tag in prefixes.shots_tags:
                for shot in target.children:
                    if shot.tag not in prefixes.shot_tags:
                        continue
                    inner = _require_span(shot.inner, shot, "镜头标签内容缺失")
                    new_inner = _replace_image_marks(source[inner[0] : inner[1]], refs, shot)
                    prev = shot_rewrites.get(shot)
                    if prev is not None and prev != new_inner:
                        raise FilmMigrationError(
                            f"{FILM_PATH} 第 {shot.line} 行：同一镜头被多个视频以不同参考图编号引用"
                        )
                    shot_rewrites[shot] = new_inner
            elif target.tag in prefixes.value_tags:
                inner = _require_span(target.inner, target, "文本节点内容缺失")
                new_inner = _replace_image_marks(source[inner[0] : inner[1]], refs, target)
                value_rewrites.setdefault(target, []).append(
                    _ValueRewrite(gen_id, slot_node, new_inner)
                )

    for shot, new_inner in shot_rewrites.items():
        inner = _require_span(shot.inner, shot, "镜头标签内容缺失")
        if new_inner != source[inner[0] : inner[1]]:
            edits.append((inner[0], inner[1], new_inner))

    for value_node, usages in value_rewrites.items():
        inner = _require_span(value_node.inner, value_node, "文本节点内容缺失")
        outer = _require_span(value_node.outer, value_node, "文本节点外框缺失")
        orig_id = value_node.attrs["id"]
        orig_inner = source[inner[0] : inner[1]]
        grouped: dict[str, list[_ValueRewrite]] = {}
        for usage in usages:
            grouped.setdefault(usage.new_inner, []).append(usage)
        variants = list(grouped.items())
        primary_inner, _ = variants[0]
        if primary_inner != orig_inner:
            edits.append((inner[0], inner[1], primary_inner))
        if len(variants) > 1:
            indent = _indent_of(source, outer[0])
            cloned_lines: list[str] = []
            for alt_inner, alt_usages in variants[1:]:
                clone_id = _fresh_clone_id(orig_id, alt_usages[0].gen_id, used_ids)
                used_ids.add(clone_id)
                cloned_lines.append(
                    f'\n{indent}<{value_node.tag} id="{clone_id}">{alt_inner}</{value_node.tag}>'
                )
                ref_pattern = re.compile(rf"(\btext\s*=\s*\{{){re.escape(orig_id)}(\}})")
                for usage in alt_usages:
                    slot_outer = _require_span(
                        usage.slot_node.outer, usage.slot_node, "槽位标签外框缺失"
                    )
                    raw_slot = source[slot_outer[0] : slot_outer[1]]
                    replaced_slot, count = ref_pattern.subn(
                        rf"\g<1>{clone_id}\g<2>", raw_slot, count=1
                    )
                    if count != 1:
                        raise FilmMigrationError(
                            f"{FILM_PATH} 第 {usage.slot_node.line} 行：无法改写共用文本引用 {orig_id}"
                        )
                    edits.append((slot_outer[0], slot_outer[1], replaced_slot))
            edits.append((outer[1], outer[1], "".join(cloned_lines)))

    return _apply_edits(source, edits)


def _extract_generation_refs(gen: Node, prefixes: _Prefixes) -> list[str]:
    refs: list[str] = []
    for child in gen.children:
        if child.tag not in prefixes.reference_tags:
            raise FilmMigrationError(
                f"{FILM_PATH} 第 {child.line} 行：生成节点下出现不支持的子标签 {child.tag}"
            )
        ref = child.reference("image")
        if ref is None or set(child.attrs) != {"image"}:
            raise FilmMigrationError(
                f"{FILM_PATH} 第 {child.line} 行：参考图标签 {child.tag} 仅支持 image 属性引用"
            )
        refs.append(ref)
    return refs


def _replace_image_marks(raw_inner: str, refs: Sequence[str], node: Node) -> str:
    def replace(match: re.Match[str]) -> str:
        digits = match.group(1)
        if not digits:
            raise FilmMigrationError(
                f"{FILM_PATH} 第 {node.line} 行：图片标记 {match.group(0)} 缺少编号"
            )
        index = int(digits)
        if not 1 <= index <= len(refs):
            raise FilmMigrationError(
                f"{FILM_PATH} 第 {node.line} 行：图片编号 {match.group(0)} 超出参考图范围（共 {len(refs)} 张）"
            )
        return f"@{{{refs[index - 1]}}}"

    return _V1_MARK.sub(replace, raw_inner)


def _hoist_media_images(source: str) -> str:
    _, root = parse(source, using=PROJECT_MARKUP)
    prefixes = _collect_prefixes(root)
    if not prefixes.media_tags:
        return source
    leading = list(
        takewhile(
            lambda node: node.tag == "import" or node.tag in prefixes.media_tags,
            root.children,
        )
    )
    displaced = [node for node in root.children[len(leading) :] if node.tag in prefixes.media_tags]
    if not displaced or not leading:
        return source
    anchor_span = _line_span(source, leading[-1])
    indent = _indent_of(source, _require_span(leading[-1].outer, leading[-1], "节点外框缺失")[0])
    moved_chunks: list[str] = []
    edits: list[tuple[int, int, str]] = []
    for node in displaced:
        outer = _require_span(node.outer, node, "照片节点外框缺失")
        span = _line_span(source, node)
        moved_chunks.append(f"{indent}{source[outer[0] : outer[1]]}\n")
        edits.append((span[0], span[1], ""))
    insert_at = anchor_span[1]
    prefix_newline = "" if insert_at == 0 or source[insert_at - 1] == "\n" else "\n"
    edits.append((insert_at, insert_at, prefix_newline + "".join(moved_chunks)))
    return _apply_edits(source, edits)


def _fix_forward_cites(source: str) -> str:
    for _ in range(64):
        _, root = parse(source, using=PROJECT_MARKUP)
        prefixes = _collect_prefixes(root)
        children = root.children
        id_to_index = {
            node.attrs["id"]: idx for idx, node in enumerate(children) if "id" in node.attrs
        }
        moved = False
        for idx, node in enumerate(children):
            deps = _node_cited_names(node, prefixes)
            if not deps:
                continue
            max_dep = max(
                (
                    id_to_index[name]
                    for name in deps
                    if name in id_to_index and id_to_index[name] > idx
                ),
                default=-1,
            )
            if max_dep <= idx:
                continue
            node_id = node.attrs.get("id")
            to_move: list[Node] = [node]
            if node_id:
                for between in children[idx + 1 : max_dep]:
                    if between.tag in prefixes.render_tags and any(
                        sc.reference("text") == node_id
                        for sc in between.children
                        if sc.tag in prefixes.slot_tags
                    ):
                        to_move.append(between)
            source = _move_nodes_after(source, to_move, children[max_dep])
            moved = True
            break
        if not moved:
            break
    return source


def _node_cited_names(node: Node, prefixes: _Prefixes) -> list[str]:
    if node.tag in prefixes.value_tags:
        return cited_names(node.text)
    if node.tag in prefixes.shots_tags:
        return [
            name
            for shot in node.children
            if shot.tag in prefixes.shot_tags
            for name in cited_names(shot.text)
        ]
    return []


def _move_nodes_after(source: str, nodes: Sequence[Node], anchor: Node) -> str:
    anchor_span = _line_span(source, anchor)
    insert_at = anchor_span[1]
    chunks: list[str] = []
    edits: list[tuple[int, int, str]] = []
    for node in nodes:
        span = _line_span(source, node)
        chunk = source[span[0] : span[1]]
        if not chunk.endswith("\n"):
            chunk += "\n"
        chunks.append(chunk)
        edits.append((span[0], span[1], ""))
    prefix_newline = "" if insert_at == 0 or source[insert_at - 1] == "\n" else "\n"
    edits.append((insert_at, insert_at, prefix_newline + "".join(chunks)))
    return _apply_edits(source, edits)


def _fresh_clone_id(orig_id: str, gen_id: str, used_ids: set[str]) -> str:
    base = f"{orig_id}_{gen_id}"
    candidate = base
    suffix = 2
    while candidate in used_ids:
        candidate = f"{base}_{suffix}"
        suffix += 1
    return candidate


def _require_span(span: tuple[int, int] | None, node: Node, reason: str) -> tuple[int, int]:
    if span is None:
        raise FilmMigrationError(f"{FILM_PATH} 第 {node.line} 行：{reason}")
    return span


def _indent_of(source: str, offset: int) -> str:
    line_start = source.rfind("\n", 0, offset) + 1
    head = source[line_start:offset]
    return head if not head.strip() else ""


def _line_span(source: str, node: Node) -> tuple[int, int]:
    start, stop = _require_span(node.outer, node, "节点外框缺失")
    line_start = source.rfind("\n", 0, start) + 1
    line_end = source.find("\n", stop)
    end = len(source) if line_end < 0 else line_end
    if not source[line_start:start].strip() and not source[stop:end].strip():
        return (line_start, min(end + 1, len(source)))
    return (start, stop)


def _apply_edits(source: str, edits: Sequence[tuple[int, int, str]]) -> str:
    ordered = sorted(
        enumerate(edits),
        key=lambda item: (item[1][0], item[1][1], item[0]),
        reverse=True,
    )
    for _, (start, stop, replacement) in ordered:
        source = source[:start] + replacement + source[stop:]
    return source


__all__ = ["FilmMigrationError", "migrate_project", "needs_project_migration"]
