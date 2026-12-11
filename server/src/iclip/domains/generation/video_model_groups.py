from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Final, Protocol

from iclip.common.errors import NotFound, ValidationFailed

DEFAULT_GROUP: Final = "default"
"""未分组用户所在的组；生成记录里以 ``None`` 表示。"""


@dataclass(frozen=True, slots=True)
class VideoModelChoice:
    """管理员为一个组保存的视频模型分配，原样存库，不随配置变化改写。"""

    group: str
    models: tuple[str, ...]
    default: str | None
    enhance: str | None


@dataclass(frozen=True, slots=True)
class GroupVideoModels:
    """一个组生效的视频模型分配：库里存的与当前配置取交集后的结果。

    ``models`` 按配置顺序排列；``default`` 不在 ``models`` 中时为 ``None``；``enhance`` 不在接入的
    视频超分模型中（或视频超分没开通）时为 ``None``。
    """

    group: str
    models: tuple[str, ...]
    default: str | None
    enhance: str | None

    @property
    def ready(self) -> bool:
        """有生效的默认模型才能出片；否则视作这个组还没有分配视频模型。"""
        return self.default is not None


class VideoModelChoiceStore(Protocol):
    async def all(self) -> Mapping[str, VideoModelChoice]: ...

    async def get(self, group: str) -> VideoModelChoice | None: ...

    async def save(self, choice: VideoModelChoice) -> None: ...


class VideoModelGroups:
    """各组能用的视频模型：存库、即时生效，每次读取都与当前配置取交集。

    ``models`` 为配置接入的全部出片模型，``enhance_models`` 为接入的全部视频超分模型（没开通为空），
    ``named_groups`` 为配置里的可分配组名（不含 ``default``），均按配置顺序排列。配置里已经没有的组，
    库里的分配被忽略。
    """

    def __init__(
        self,
        store: VideoModelChoiceStore,
        *,
        models: Sequence[str],
        enhance_models: Sequence[str],
        named_groups: Sequence[str],
    ) -> None:
        self._store = store
        self.models = tuple(models)
        self.enhance_models = tuple(enhance_models)
        self.groups = (DEFAULT_GROUP, *named_groups)

    async def all(self) -> tuple[GroupVideoModels, ...]:
        """全部组的生效分配，``default`` 在前，其后按配置顺序。"""
        saved = await self._store.all()
        return tuple(self._effective(group, saved.get(group)) for group in self.groups)

    async def of(self, group: str | None) -> GroupVideoModels:
        """``group`` 为 ``None`` 时取 ``default`` 组；组名须在配置里（由组查询端口保证）。"""
        name = DEFAULT_GROUP if group is None else group
        if name not in self.groups:
            raise RuntimeError(f"配置组 {name} 不在当前部署配置中，组查询端口应当已拒绝")
        return self._effective(name, await self._store.get(name))

    async def assign(
        self, group: str, *, models: Sequence[str], default: str | None, enhance: str | None
    ) -> GroupVideoModels:
        """保存一个组的分配并返回生效结果。

        Raises:
            NotFound: 组不在当前部署配置中。
            ValidationFailed: 模型不在接入范围、重复，或默认模型、视频超分模型不合规。
        """
        if group not in self.groups:
            raise NotFound(f"配置组不存在：{group}")
        unknown = [model for model in models if model not in self.models]
        if unknown:
            raise ValidationFailed(
                f"视频模型 {'、'.join(unknown)} 未接入，可选模型：{'、'.join(self.models)}"
            )
        if len(set(models)) != len(models):
            raise ValidationFailed("视频模型不能重复")
        if models and default is None:
            raise ValidationFailed("选了视频模型时须指定默认模型")
        if default is not None and default not in models:
            raise ValidationFailed("默认模型须是所选视频模型之一")
        if enhance is not None:
            if not self.enhance_models:
                raise ValidationFailed("视频超分尚未开通，视频超分模型须为空")
            if enhance not in self.enhance_models:
                raise ValidationFailed(
                    f"视频超分模型 {enhance} 未接入，可选模型：{'、'.join(self.enhance_models)}"
                )
        choice = VideoModelChoice(
            group=group, models=tuple(models), default=default, enhance=enhance
        )
        await self._store.save(choice)
        return self._effective(group, choice)

    def _effective(self, group: str, saved: VideoModelChoice | None) -> GroupVideoModels:
        if saved is None:
            return GroupVideoModels(group=group, models=(), default=None, enhance=None)
        models = tuple(model for model in self.models if model in saved.models)
        return GroupVideoModels(
            group=group,
            models=models,
            default=saved.default if saved.default in models else None,
            enhance=saved.enhance if saved.enhance in self.enhance_models else None,
        )


__all__ = [
    "DEFAULT_GROUP",
    "GroupVideoModels",
    "VideoModelChoice",
    "VideoModelChoiceStore",
    "VideoModelGroups",
]
