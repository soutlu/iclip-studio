from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from types import MappingProxyType
from typing import Any, Final

from iclip.common.errors import ValidationFailed
from iclip.domains.generation.schemas import (
    MAX_PROMPT_CHARS,
    MAX_REFERENCE_URLS,
    ClipEditDurationOut,
    ClipImageDurationOut,
    VideoClipModelOut,
)


@dataclass(frozen=True, slots=True)
class UpstreamMode:
    prompt_prefix: str = ""
    provider_options: Mapping[str, str] = field(default_factory=lambda: MappingProxyType({}))

    def prompt(self, prompt: str) -> str:
        if not self.prompt_prefix:
            return prompt
        prefixed = prompt if prompt.startswith(self.prompt_prefix) else self.prompt_prefix + prompt
        if len(prefixed) > MAX_PROMPT_CHARS:
            raise ValidationFailed(
                f"编辑修改要求最多 {MAX_PROMPT_CHARS - len(self.prompt_prefix)} 字，请缩短后重试"
            )
        return prefixed

    def options(self, given: dict[str, Any] | None) -> dict[str, Any] | None:
        if not self.provider_options:
            return given
        for key, expected in self.provider_options.items():
            if given is not None and key in given and given[key] != expected:
                raise ValidationFailed(f"当前模式的 {key} 必须为 {expected}")
        return {**(given or {}), **self.provider_options}


@dataclass(frozen=True, slots=True)
class ClipModel:
    spec: VideoClipModelOut
    edit_mode: UpstreamMode = UpstreamMode()
    draft: bool = False
    # 为 True 时视频编辑模式的画幅只能跟随参考片段：aspect_ratio 须省略或为 adaptive。
    edit_aspect_follows_reference: bool = False


# 仅在显式指定原生子任务 omni_reference_task_type=edit 时按视频编辑执行的模型共用此模式。
_EDIT_SUBTASK: Final = UpstreamMode(provider_options={"omni_reference_task_type": "edit"})

# 按子串优先匹配：flash 模型名同样包含同代标准版的 id，须排在标准版之前。
_MODELS = (
    ClipModel(
        VideoClipModelOut(
            id="seedance-2-5-flash",
            max_reference_images=10,
            image=ClipImageDurationOut(min_seconds=4, max_seconds=30, default_seconds=5),
            edit=ClipEditDurationOut(min_seconds=4, max_seconds=30),
        ),
        edit_mode=_EDIT_SUBTASK,
    ),
    ClipModel(
        VideoClipModelOut(
            id="seedance-2-5",
            max_reference_images=30,
            image=ClipImageDurationOut(min_seconds=4, max_seconds=30, default_seconds=5),
            edit=ClipEditDurationOut(min_seconds=4, max_seconds=30),
        ),
        edit_mode=_EDIT_SUBTASK,
        draft=True,
    ),
    ClipModel(
        VideoClipModelOut(
            id="seedance-2-6-flash",
            max_reference_images=10,
            image=ClipImageDurationOut(min_seconds=4, max_seconds=30, default_seconds=5),
            edit=ClipEditDurationOut(min_seconds=4, max_seconds=30),
        ),
        edit_mode=_EDIT_SUBTASK,
    ),
    ClipModel(
        VideoClipModelOut(
            id="seedance-2-6",
            max_reference_images=30,
            image=ClipImageDurationOut(min_seconds=4, max_seconds=30, default_seconds=5),
            edit=ClipEditDurationOut(min_seconds=4, max_seconds=30),
        ),
        edit_mode=_EDIT_SUBTASK,
    ),
    ClipModel(
        VideoClipModelOut(
            id="happywan",
            # 上游最多收 50 张，但不能超过本服务请求对参考图数量的上限。
            max_reference_images=min(50, MAX_REFERENCE_URLS),
            image=ClipImageDurationOut(min_seconds=2, max_seconds=45, default_seconds=5),
            edit=ClipEditDurationOut(min_seconds=2, max_seconds=45),
        ),
        edit_mode=_EDIT_SUBTASK,
        edit_aspect_follows_reference=True,
    ),
    ClipModel(
        VideoClipModelOut(
            id="wan3",
            max_reference_images=10,
            image=ClipImageDurationOut(min_seconds=2, max_seconds=30, default_seconds=5),
            edit=ClipEditDurationOut(min_seconds=1, max_seconds=15),
        ),
        # Wan3 只通过提示词开头的「编辑视频，」前缀识别视频编辑任务，网关不接受它带 provider_options。
        edit_mode=UpstreamMode(prompt_prefix="编辑视频，"),
    ),
)


def clip_model(model: str) -> ClipModel | None:
    for clip in _MODELS:
        if clip.spec.id in model.lower():
            return replace(clip, spec=clip.spec.model_copy(update={"id": model}))
    return None


__all__ = ["ClipModel", "UpstreamMode", "clip_model"]
