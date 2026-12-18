import { useState, type ReactNode } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import { formatLocalDate } from '@/shared/lib/date-range'
import { cn } from '@/shared/lib/utils'
import { usePublicationsByDeliveries, type Publication } from '@/shared/publications'
import { Button } from '@/shared/ui/button'
import { ListEmpty, ListError, ListPending, NextPageFooter } from '@/shared/ui/list-state'
import { quickActionOf, type PublishContext } from '../task-actions'
import { acceptedDeliveryOf, type Task, type TaskScope, type useTaskList } from '../tasks.api'
import { TASK_COLUMN_SHOWN, TASK_COLUMNS_CLASS } from './task-columns'
import { TaskDeliverDialog } from './task-deliver-dialog'
import { TaskPublicationDialog } from './task-publication'
import { TaskRow } from './task-row'

const LIST_ERROR = '读取需求单列表失败'

const EMPTY_TEXT = {
  all: '暂无需求单',
  todo: '暂无待处理的需求单',
  mine: '暂无提交的需求单',
  claimed: '暂无认领的需求单',
  queue: '暂无待认领的需求单',
  published: '暂无已发布的需求单',
  drafts: '暂无草稿',
  deliveries: '暂无收到的交付',
} satisfies Record<TaskScope, string>

/** 展开着的那张单：`task` 读回来之前为 undefined；`pinned` 时它不在当前列表里，置顶显示。 */
export type ExpandedTask = { taskId: string; task: Task | undefined; pinned: boolean }

/** 行上快捷操作直接打开的弹窗，挂在列表这一层，各行共用。 */
type RowDialog =
  | { kind: 'deliver'; task: Task; open: boolean }
  | { kind: 'data'; task: Task; publication: Publication; open: boolean }

type TaskListProps = {
  query: ReturnType<typeof useTaskList>
  scope: TaskScope
  /** 筛选或搜索后为空时给「清除筛选」；不在筛选或搜索时为 null。 */
  onClearFilters: (() => void) | null
  getScrollElement: () => HTMLElement | null
  expanded: ExpandedTask | null
  /** 点行：展开或收起。 */
  onToggle: (taskId: string) => void
  /** 「去验收」「去发布」：展开这一行并把视线带到面板的动作行。 */
  onReveal: (taskId: string) => void
  /** 展开那一行下面的面板。 */
  renderPanel: (task: Task) => ReactNode
}

/** 验收通过、带视频的那一版：只有它可能发布过。 */
const publishableDeliveryOf = (task: Task) => {
  const delivery = acceptedDeliveryOf(task)
  return delivery?.video == null ? null : delivery
}

export function TaskList({
  expanded,
  getScrollElement,
  onClearFilters,
  onReveal,
  onToggle,
  query,
  renderPanel,
  scope,
}: TaskListProps) {
  const pages = query.data?.pages ?? []
  const tasks = pages.flatMap((page) => page.items)
  const user = useUser().data
  const meId = user?.id
  const canWrite = hasPermission(user, PERMISSION.tasksWrite)
  const canPublish = hasPermission(user, PERMISSION.publicationsPublish)
  const [today] = useState(() => formatLocalDate(new Date()))
  const [dialog, setDialog] = useState<RowDialog | null>(null)
  // 每页一次取齐行上要用的发布记录（看发布数据、判断能不能发布），翻页时只补新的一页
  const publications = usePublicationsByDeliveries(
    pages.map((page) =>
      page.items.flatMap((task) => {
        const delivery = publishableDeliveryOf(task)
        return delivery === null ? [] : [delivery.id]
      }),
    ),
  )
  const publishContext = (task: Task): PublishContext => {
    const delivery = publishableDeliveryOf(task)
    const record = delivery === null ? undefined : publications.byDelivery.get(delivery.id)
    return {
      canPublish,
      // 发布记录读回来之前不给发布，免得先闪一下「去发布」
      publications: record !== undefined ? [record] : publications.pending ? undefined : [],
    }
  }

  const pinned = expanded?.pinned === true ? expanded.task : undefined
  const rows = pinned === undefined ? tasks : [pinned, ...tasks]
  // 留着的上一份是空的时，新的读回来之前别把上一个范围的空状态当成这一个的
  const waiting = query.isPending || (query.isPlaceholderData && tasks.length === 0)
  const failed = query.isError && !query.isFetchNextPageError

  return (
    <>
      {rows.length === 0 ? null : (
        <>
          <div
            aria-hidden
            className={cn(
              'hidden px-3 pt-3 pb-1 text-label font-medium text-on-surface-faint @2xl:grid',
              TASK_COLUMNS_CLASS,
            )}
          >
            <span>需求</span>
            <span className={TASK_COLUMN_SHOWN.ct}>CT</span>
            <span className={TASK_COLUMN_SHOWN.platform}>平台 · 地区</span>
            <span className={TASK_COLUMN_SHOWN.delivery}>交付内容</span>
            <span>状态</span>
            <span className={TASK_COLUMN_SHOWN.handler}>当前处理人</span>
            <span>期望交付</span>
            <span className="text-center">操作</span>
          </div>
          <ul aria-label="需求单" className="flex flex-col divide-y divide-hairline">
            {rows.map((listed) => {
              const open = expanded?.taskId === listed.id
              // 展开着的那张用单独读回来的一份，动作之后先于列表更新
              const task = open ? (expanded.task ?? listed) : listed
              const publication = publishableDeliveryOf(task)
              return (
                <TaskRow
                  expanded={open}
                  key={task.id}
                  meId={meId}
                  onOpenData={(record) =>
                    setDialog({ kind: 'data', open: true, publication: record, task })
                  }
                  onDeliver={() => setDialog({ kind: 'deliver', open: true, task })}
                  onReveal={() => onReveal(task.id)}
                  onToggle={() => onToggle(task.id)}
                  panel={open ? renderPanel(task) : null}
                  publication={
                    publication === null ? undefined : publications.byDelivery.get(publication.id)
                  }
                  quickAction={quickActionOf(task, meId ?? null, canWrite, publishContext(task))}
                  task={task}
                  today={today}
                />
              )
            })}
          </ul>
        </>
      )}
      {waiting ? (
        <ListPending label="正在读取需求单" />
      ) : failed ? (
        <ListError
          message={errorMessageOf(query.error, LIST_ERROR)}
          onRetry={() => void query.refetch()}
        />
      ) : tasks.length === 0 ? (
        onClearFilters === null ? (
          <ListEmpty>{EMPTY_TEXT[scope]}</ListEmpty>
        ) : (
          <ListEmpty>
            <span className="flex flex-col items-center gap-3">
              <span>暂无匹配的需求单</span>
              <Button onClick={onClearFilters} size="md" variant="outlined">
                清除筛选
              </Button>
            </span>
          </ListEmpty>
        )
      ) : query.hasNextPage ? (
        query.isFetchNextPageError && !query.isFetchingNextPage ? (
          <ListError
            message={errorMessageOf(query.error, LIST_ERROR)}
            onRetry={() => void query.fetchNextPage()}
          />
        ) : (
          <NextPageFooter getScrollElement={getScrollElement} query={query} />
        )
      ) : null}

      {dialog?.kind === 'deliver' ? (
        <TaskDeliverDialog
          onOpenChange={(open) => setDialog({ ...dialog, open })}
          open={dialog.open}
          task={dialog.task}
        />
      ) : dialog?.kind === 'data' ? (
        <TaskPublicationDialog
          onOpenChange={(open) => setDialog({ ...dialog, open })}
          open={dialog.open}
          publication={dialog.publication}
          task={dialog.task}
        />
      ) : null}
    </>
  )
}
