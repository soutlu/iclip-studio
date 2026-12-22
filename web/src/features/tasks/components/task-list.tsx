import { useState, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import { Icon } from '@/shared/icons'
import { useBusinessToday } from '@/shared/lib/date-time'
import { usePublicationsByDeliveries, type Publication } from '@/shared/publications'
import { Button } from '@/shared/ui/button'
import { useWindowFileDrag } from '@/shared/ui/file-drop'
import { ListEmpty, ListError, ListPending, NextPageFooter } from '@/shared/ui/list-state'
import { quickActionOf, type PublishContext } from '../task-actions'
import { acceptedDeliveryOf, type Task, type TaskScope, type useTaskList } from '../tasks.api'
import { TaskDeliverDialog } from './task-deliver-dialog'
import { TaskPublicationDialog } from './task-publication'
import { TaskRow } from './task-row'
import { useExpandMotion } from './use-expand-motion'
import type { TaskSelection } from './use-task-selection'
import './task-list.css'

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

const isVideo = (type: string) => type.startsWith('video/')

/** 行上快捷操作直接打开的弹窗，挂在列表这一层，各行共用。 */
type RowDialog =
  | { kind: 'deliver'; task: Task; files: readonly File[]; open: boolean }
  | { kind: 'data'; task: Task; publication: Publication; open: boolean }

type TaskListProps = {
  query: ReturnType<typeof useTaskList>
  scope: TaskScope
  /** 筛选或搜索后为空时给「清除筛选」；不在筛选或搜索时为 null。 */
  onClearFilters: (() => void) | null
  getScrollElement: () => HTMLElement | null
  listRef: RefObject<HTMLUListElement | null>
  selection: TaskSelection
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
  listRef,
  onClearFilters,
  onReveal,
  onToggle,
  query,
  renderPanel,
  scope,
  selection,
}: TaskListProps) {
  const pages = query.data?.pages ?? []
  const tasks = selection.rows
  const user = useUser().data
  const meId = user?.id
  const canWrite = hasPermission(user, PERMISSION.tasksWrite)
  const canPublish = hasPermission(user, PERMISSION.publicationsPublish)
  const today = useBusinessToday()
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
  const { capture, headRef, onClickCapture, tableRef } = useExpandMotion({
    expandedId: expanded?.taskId ?? null,
    getScrollElement,
    listRef,
    mounted: rows.some((task) => task.id === expanded?.taskId),
    onToggle,
  })
  const toggle = (taskId: string, event?: MouseEvent) => {
    // 键盘触发的点击 detail 为 0，没有鼠标位置
    const pointer = event === undefined || event.detail === 0 ? null : event
    capture(taskId, pointer === null ? null : { x: pointer.clientX, y: pointer.clientY })
    onToggle(taskId)
  }
  const dragging = useWindowFileDrag(isVideo)
  // 留着的上一份是空的时，新的读回来之前别把上一个范围的空状态当成这一个的
  const waiting = query.isPending || (query.isPlaceholderData && tasks.length === 0)
  const failed = query.isError && !query.isFetchNextPageError

  return (
    <>
      {rows.length === 0 ? null : (
        <div
          className="task-table"
          data-dragging={dragging ? '' : undefined}
          data-selecting={selection.selecting ? '' : undefined}
          ref={tableRef}
        >
          <div className="task-head text-label text-on-surface-muted" ref={headRef}>
            <PickAll selection={selection} />
            <span aria-hidden>需求</span>
            <span aria-hidden className="task-cell-business">
              业务线
            </span>
            <span aria-hidden className="task-cell-requester">
              提交人
            </span>
            <span aria-hidden className="task-cell-ct">
              CT
            </span>
            <span aria-hidden className="task-cell-platform">
              平台 · 地区
            </span>
            <span aria-hidden className="task-cell-delivery">
              交付内容
            </span>
            <span aria-hidden>状态</span>
            <span aria-hidden className="task-cell-handler">
              当前处理人
            </span>
            <span aria-hidden>期望交付</span>
            <span aria-hidden className="text-right">
              操作
            </span>
          </div>
          <ul aria-label="需求单" onClickCapture={onClickCapture} ref={listRef}>
            {rows.map((listed) => {
              const open = expanded?.taskId === listed.id
              // 展开着的那张用单独读回来的一份，动作之后先于列表更新
              const task = open ? (expanded.task ?? listed) : listed
              const publication = publishableDeliveryOf(task)
              return (
                <TaskRow
                  expanded={open}
                  key={task.id}
                  onDeliver={(files) => setDialog({ files, kind: 'deliver', open: true, task })}
                  onOpenData={(record) =>
                    setDialog({ kind: 'data', open: true, publication: record, task })
                  }
                  onPick={(range) => selection.pick(task.id, range)}
                  onReveal={() => {
                    capture(task.id)
                    onReveal(task.id)
                  }}
                  onToggle={(event) => toggle(task.id, event)}
                  panel={open ? renderPanel(task) : null}
                  pick={selection.pickOf(task.id)}
                  picked={selection.picked.includes(task.id)}
                  publication={
                    publication === null ? undefined : publications.byDelivery.get(publication.id)
                  }
                  quickAction={quickActionOf(task, meId ?? null, canWrite, publishContext(task))}
                  selecting={selection.selecting}
                  task={task}
                  today={today}
                />
              )
            })}
          </ul>
        </div>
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
          files={dialog.files}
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

/** 表头左侧空档里的全选圆点：一条没选是空心，选了一部分是横线，全选是勾。 */
function PickAll({ selection }: { selection: TaskSelection }) {
  const { available, picked } = selection
  if (available === 0) return null
  const all = picked.length >= available
  return (
    <div className="task-lead">
      <button
        aria-checked={picked.length === 0 ? false : all ? true : 'mixed'}
        aria-label="全选"
        className="task-check ui-focus"
        onClick={all ? selection.clearPicked : selection.pickAll}
        role="checkbox"
        type="button"
      >
        <Icon decorative name={picked.length > 0 && !all ? 'mixed' : 'check'} size="xs" />
      </button>
    </div>
  )
}
