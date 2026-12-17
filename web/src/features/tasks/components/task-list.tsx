import { useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { useUser } from '@/shared/auth'
import { formatLocalDate } from '@/shared/lib/date-range'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { ListEmpty, ListError, ListPending, NextPageFooter } from '@/shared/ui/list-state'
import type { TaskScope, useTaskList } from '../tasks.api'
import { TASK_COLUMN_SHOWN, TASK_COLUMNS_CLASS } from './task-columns'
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

type TaskListProps = {
  query: ReturnType<typeof useTaskList>
  scope: TaskScope
  /** 筛选或搜索后为空时给「清除筛选」；不在筛选或搜索时为 null。 */
  onClearFilters: (() => void) | null
  getScrollElement: () => HTMLElement | null
  onOpen: (taskId: string) => void
}

export function TaskList({
  query,
  scope,
  onClearFilters,
  getScrollElement,
  onOpen,
}: TaskListProps) {
  const tasks = query.data?.pages.flatMap((page) => page.items) ?? []
  const meId = useUser().data?.id
  const [today] = useState(() => formatLocalDate(new Date()))

  // 留着的上一份是空的时，新的读回来之前别把上一个范围的空状态当成这一个的
  if (query.isPending || (query.isPlaceholderData && tasks.length === 0)) {
    return <ListPending label="正在读取需求单" />
  }
  if (query.isError && !query.isFetchNextPageError) {
    return (
      <ListError
        message={errorMessageOf(query.error, LIST_ERROR)}
        onRetry={() => void query.refetch()}
      />
    )
  }
  if (tasks.length === 0) {
    return onClearFilters === null ? (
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
  }

  return (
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
        <span />
      </div>
      <ul aria-label="需求单" className="flex flex-col divide-y divide-hairline">
        {tasks.map((task) => (
          <TaskRow key={task.id} meId={meId} onOpen={onOpen} task={task} today={today} />
        ))}
      </ul>
      {query.hasNextPage ? (
        query.isFetchNextPageError && !query.isFetchingNextPage ? (
          <ListError
            message={errorMessageOf(query.error, LIST_ERROR)}
            onRetry={() => void query.fetchNextPage()}
          />
        ) : (
          <NextPageFooter getScrollElement={getScrollElement} query={query} />
        )
      ) : null}
    </>
  )
}
