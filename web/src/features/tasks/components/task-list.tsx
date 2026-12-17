import { useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { formatLocalDate } from '@/shared/lib/date-range'
import { cn } from '@/shared/lib/utils'
import { ListEmpty, ListError, ListPending, NextPageFooter } from '@/shared/ui/list-state'
import type { TaskScope, useTaskList } from '../tasks.api'
import { TASK_COLUMNS_CLASS, TaskRow } from './task-row'

const LIST_ERROR = '读取需求单列表失败'

const EMPTY_TEXT = {
  all: '暂无需求单',
  mine: '暂无提交的需求单',
  claimed: '暂无认领的需求单',
  queue: '暂无待认领的需求单',
  drafts: '暂无草稿',
  deliveries: '暂无交付物',
  todo: '暂无待处理的需求单',
  published: '暂无已发布的需求单',
} satisfies Record<TaskScope, string>

// 别人提的单看下单人；自己提的单（我提交的、草稿、交付物）看制作人；混着两种的范围看下单人
const PERSON_OF_SCOPE = {
  all: 'creator',
  mine: 'producer',
  claimed: 'creator',
  queue: 'creator',
  drafts: 'producer',
  deliveries: 'producer',
  todo: 'creator',
  published: 'creator',
} as const satisfies Record<TaskScope, 'creator' | 'producer'>

type TaskListProps = {
  query: ReturnType<typeof useTaskList>
  scope: TaskScope
  filtered: boolean
  getScrollElement: () => HTMLElement | null
  onOpen: (taskId: string) => void
}

export function TaskList({ query, scope, filtered, getScrollElement, onOpen }: TaskListProps) {
  const tasks = query.data?.pages.flatMap((page) => page.items) ?? []
  const person = PERSON_OF_SCOPE[scope]
  const [today] = useState(() => formatLocalDate(new Date()))

  if (query.isPending) return <ListPending label="正在读取需求单" />
  if (query.isError && !query.isFetchNextPageError) {
    return (
      <ListError
        message={errorMessageOf(query.error, LIST_ERROR)}
        onRetry={() => void query.refetch()}
      />
    )
  }
  if (tasks.length === 0) {
    return (
      <ListEmpty>
        {filtered ? '暂无匹配的需求单，请更换关键词或清除筛选' : EMPTY_TEXT[scope]}
      </ListEmpty>
    )
  }

  return (
    <>
      <div
        aria-hidden
        className={cn(
          'hidden px-3 pt-3 pb-1 text-label font-medium text-on-surface-faint @3xl:grid',
          TASK_COLUMNS_CLASS,
        )}
      >
        <span className="pl-20">商品款号</span>
        <span>投放平台</span>
        <span>交付内容</span>
        <span>状态</span>
        <span>{person === 'creator' ? '下单人' : '制作人'}</span>
        <span className="text-right">期望交付</span>
      </div>
      <ul aria-label="需求单" className="flex flex-col divide-y divide-hairline">
        {tasks.map((task) => (
          <TaskRow key={task.id} onOpen={onOpen} person={person} task={task} today={today} />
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
