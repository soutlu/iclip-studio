import { useCallback, useRef, useState } from 'react'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { TabsList, TabsRoot, TabsTrigger } from '@/shared/ui/tabs'
import { TASK_SCOPE_LABELS } from '../task-labels'
import {
  DEFAULT_TASK_LIST,
  useTaskCounts,
  useTaskList,
  type TaskCounts,
  type TaskListQuery,
  type TaskScope,
} from '../tasks.api'
import { TaskEditorDialog } from './task-editor-dialog'
import { TaskList } from './task-list'
import { TaskListToolbar } from './task-list-toolbar'
import { TaskSearchBox } from './task-search-box'

const TABS = ['all', 'mine', 'claimed', 'queue'] as const satisfies readonly TaskScope[]
const VIEWS = ['drafts', 'deliveries'] as const satisfies readonly TaskScope[]

type TasksRouteProps = {
  list: TaskListQuery
  onListChange: (next: TaskListQuery) => void
  onOpenTask: (taskId: string) => void
}

export function TasksRoute({ list, onListChange, onOpenTask }: TasksRouteProps) {
  const scrollRef = useRef<HTMLElement>(null)
  const getScrollElement = useCallback(() => scrollRef.current, [])
  const counts = useTaskCounts()
  const query = useTaskList(list)
  // 查看者只读：不建单，也没有草稿和交付物
  const canWrite = hasPermission(useUser().data, PERMISSION.tasksWrite)
  const [creating, setCreating] = useState(false)
  const inView = VIEWS.some((view) => view === list.scope)
  // 换页签或视图时筛选、搜索与排序都回到默认，上一个范围的筛选值在新范围里可能不存在
  const goTo = (scope: TaskScope) => {
    if (scrollRef.current !== null) scrollRef.current.scrollTop = 0
    onListChange({ ...DEFAULT_TASK_LIST, scope })
  }
  const filtered =
    list.q.trim() !== '' ||
    list.brandId !== null ||
    list.ctCode !== null ||
    list.requester !== null ||
    list.status !== null

  return (
    <main className="flex min-h-0 flex-1 flex-col bg-surface-container-lowest">
      <div className="mx-auto flex min-h-0 w-full max-w-(--layout-list-page-max) flex-1 flex-col px-4 pt-12 sm:px-(--layout-list-page-gutter)">
        <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 pb-4">
          <h1 className="text-headline-lg font-semibold text-on-surface">
            {inView ? TASK_SCOPE_LABELS[list.scope] : '需求单'}
          </h1>
          <div className="flex w-full items-center gap-3 sm:w-auto">
            <div className="min-w-0 flex-1 sm:w-72 sm:flex-none">
              <TaskSearchBox onSearch={(q) => onListChange({ ...list, q })} value={list.q} />
            </div>
            {canWrite ? (
              <Button
                className="shrink-0"
                leadingIcon="add"
                onClick={() => setCreating(true)}
                variant="inverted"
              >
                新建需求
              </Button>
            ) : null}
          </div>
        </header>

        {/* 宽时页签与筛选同一行、共用一条底线；窄时筛选折到页签下面，底线跟着页签 */}
        <div
          className={cn(
            'flex flex-wrap items-end justify-between gap-x-6 border-hairline',
            inView ? 'border-b' : 'sm:border-b',
          )}
        >
          {inView ? (
            <div className="flex h-10 items-center">
              <Button leadingIcon="back" onClick={() => goTo('all')} size="compact" variant="ghost">
                返回需求单
              </Button>
            </div>
          ) : (
            <TabsRoot
              className="max-sm:w-full"
              onValueChange={(value) => {
                const scope = TABS.find((tab) => tab === value)
                if (scope !== undefined) goTo(scope)
              }}
              value={list.scope}
            >
              <TabsList
                aria-label="需求单范围"
                className="h-10 gap-4 overflow-x-auto max-sm:border-b max-sm:border-hairline sm:gap-6"
              >
                {TABS.map((tab) => (
                  <TabsTrigger
                    className="shrink-0 px-0 after:inset-x-0"
                    key={tab}
                    trailing={<ScopeCount counts={counts.data} scope={tab} />}
                    value={tab}
                  >
                    {TASK_SCOPE_LABELS[tab]}
                  </TabsTrigger>
                ))}
              </TabsList>
            </TabsRoot>
          )}
          <div
            className={cn(
              'flex min-h-10 min-w-0 items-center py-1',
              inView ? 'ml-auto' : 'max-sm:w-full',
            )}
          >
            <TaskListToolbar list={list} onChange={onListChange} />
          </div>
        </div>

        <section
          aria-label={inView ? TASK_SCOPE_LABELS[list.scope] : '需求单列表'}
          className="@container min-h-0 flex-1 overflow-y-auto pt-1"
          ref={scrollRef}
        >
          <TaskList
            filtered={filtered}
            getScrollElement={getScrollElement}
            onOpen={onOpenTask}
            query={query}
            scope={list.scope}
          />
        </section>

        {canWrite ? (
          <footer className="flex items-center justify-end gap-1 border-t border-hairline py-2">
            {VIEWS.map((view) => (
              <Button
                aria-current={list.scope === view ? 'page' : undefined}
                className={cn(
                  'font-normal text-on-surface-muted',
                  list.scope === view && 'font-medium text-on-surface',
                )}
                key={view}
                onClick={() => goTo(view)}
                size="compact"
                variant="ghost"
              >
                {TASK_SCOPE_LABELS[view]}
                <ScopeCount counts={counts.data} scope={view} />
              </Button>
            ))}
          </footer>
        ) : null}
      </div>
      {canWrite ? <TaskEditorDialog onOpenChange={setCreating} open={creating} /> : null}
    </main>
  )
}

function ScopeCount({ counts, scope }: { counts: TaskCounts | undefined; scope: TaskScope }) {
  if (counts === undefined) return null
  return (
    <span className="ml-1.5 text-label text-on-surface-faint tabular-nums">{counts[scope]}</span>
  )
}
