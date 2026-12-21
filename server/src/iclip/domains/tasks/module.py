from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol

import procrastinate

from iclip.domains.identity.public import ActAs
from iclip.domains.tasks.api import create_tasks_router
from iclip.domains.tasks.queue import TaskReferenceQueue
from iclip.domains.tasks.reference_videos import ReferenceVideoSource, ReferenceVideoStore
from iclip.domains.tasks.repository import TaskReferenceRepository, TaskRepository
from iclip.domains.tasks.service import (
    DeliveryUploads,
    Profiles,
    PublishedDeliveries,
    ReferenceTransfers,
    StyleColors,
    StyleFacts,
    TaskService,
)


@dataclass(frozen=True, slots=True)
class ReferenceTransferSetup:
    """参考视频转存：``source`` 从短视频平台取视频，``connector`` 是转存队列的连接器。"""

    source: ReferenceVideoSource
    connector: procrastinate.BaseConnector


@dataclass(frozen=True)
class TasksModule:
    routers: tuple[Any, ...]

    service: TaskService
    reference_queue: TaskReferenceQueue | None


class TaskRepositories(TaskRepository, TaskReferenceRepository, Protocol):
    """需求单与参考项转存都读写同一个仓储。"""


def build_tasks_module(
    repo: TaskRepositories,
    *,
    act_as: ActAs,
    styles: StyleFacts,
    colors: StyleColors | None,
    profiles: Profiles,
    uploads: DeliveryUploads | None,
    published: PublishedDeliveries,
    reference_store: ReferenceVideoStore | None,
    reference_transfer: ReferenceTransferSetup | None,
) -> TasksModule:
    """``styles`` 在提交时按款号带出品牌、CT 与封面，有一款读不到时提交被拒；``colors`` 在提交时
    按款号取商品库的颜色来校验各款颜色，未配置商品图查询时为 None，不校验；``profiles`` 按 id 批量
    取用户简介；``uploads`` 交付时按上传 id 取本人的视频，没有对象存储时为 None，交付只收链接；
    ``published`` 判定交付版本有没有正在发布、已排期或已发布的，有就不能撤回交付。

    ``reference_store`` 是我们的对象存储，没有时为 None，参考地址一律按普通链接；``reference_transfer`` 给了
    （且有对象存储）才转存短视频平台的参考视频，否则这些链接也按普通链接，重试答 409。
    """

    queue: TaskReferenceQueue | None = None
    transfers: ReferenceTransfers | None = None
    if reference_transfer is not None and reference_store is not None:
        queue = TaskReferenceQueue(
            repo,
            source=reference_transfer.source,
            store=reference_store,
            connector=reference_transfer.connector,
        )
        transfers = ReferenceTransfers(source=reference_transfer.source, enqueue=queue.enqueue)
    service = TaskService(
        repo,
        styles=styles,
        colors=colors,
        profiles=profiles,
        uploads=uploads,
        published=published,
        reference_store=reference_store,
        reference_transfers=transfers,
    )
    return TasksModule(
        routers=(create_tasks_router(service, act_as=act_as),),
        service=service,
        reference_queue=queue,
    )


__all__ = ["ReferenceTransferSetup", "TaskRepositories", "TasksModule", "build_tasks_module"]
