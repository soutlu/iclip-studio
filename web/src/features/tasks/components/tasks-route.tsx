import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import type { IconName } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { TabsList, TabsRoot, TabsTrigger } from '@/shared/ui/tabs'
import { toast } from '@/shared/ui/toast'
import type { TaskCreationStarter } from '../task-creation'
import { TASK_SCOPE_LABELS } from '../task-labels'
import {
  DEFAULT_TASK_LIST,
  isTaskMissing,
  taskFilterCount,
  useTask,
  useTaskCounts,
  useTaskList,
  type TaskCounts,
  type TaskListQuery,
  type TaskScope,
} from '../tasks.api'
import { TaskEditorDialog } from './task-editor-dialog'
import { TaskList } from './task-list'
import { TaskListToolbar } from './task-list-toolbar'
import { TaskPanel } from './task-panel'

const TABS = [
  'all',
  'todo',
  'mine',
  'claimed',
  'queue',
  'published',
] as const satisfies readonly TaskScope[]

/** 页头右侧的两个独立视图；再点一次当前所在的视图回到全部。 */
const VIEWS = [
  { scope: 'drafts', icon: 'edit' },
  { scope: 'deliveries', icon: 'download' },
] as const satisfies readonly { scope: TaskScope; icon: IconName }[]

type TasksRouteProps = {
  list: TaskListQuery
  onListChange: (next: TaskListQuery) => void
  /** 展开着的那张单，没有为 null。 */
  expanded: string | null
  /** 展开另一张或收起（null）；`replace` 时不另记一条历史。 */
  onExpandedChange: (taskId: string | null, options?: { replace?: boolean }) => void
  creation: TaskCreationStarter
  /** 「关联对话」弹窗的内容，由路由层给。 */
  relatedContent: (taskId: string) => ReactNode
}

export function TasksRoute({
  creation,
  expanded,
  list,
  onExpandedChange,
  onListChange,
  relatedContent,
}: TasksRouteProps) {
  const scrollRef = useRef<HTMLElement>(null)
  const getScrollElement = useCallback(() => scrollRef.current, [])
  const counts = useTaskCounts()
  const query = useTaskList(list)
  const loaded = query.data?.pages.flatMap((page) => page.items) ?? []
  const listed = expanded === null ? undefined : loaded.find((task) => task.id === expanded)
  // 删掉的草稿不再读：收起前的重渲染会把已移除的缓存重新读一遍，拿到 404
  const [deleted, setDeleted] = useState<ReadonlySet<string>>(() => new Set())
  const active = expanded !== null && !deleted.has(expanded) ? expanded : null
  // 展开的单单独读一份；不在当前列表里（别的范围、被筛掉、还没翻到）的就靠它置顶显示
  const detail = useTask(active, listed)
  const missing = active !== null && detail.isError && isTaskMissing(detail.error)
  const collapse = useEffectEvent(() => onExpandedChange(null, { replace: true }))
  useEffect(() => {
    if (!missing) return
    toast.error('需求单不存在或无权查看')
    collapse()
  }, [missing])
  const [reveal, setReveal] = useState<string | null>(null)
  // 查看者只读：不建单，也没有草稿和收到的交付
  const canWrite = hasPermission(useUser().data, PERMISSION.tasksWrite)
  const [creating, setCreating] = useState(false)
  const inView = VIEWS.some((view) => view.scope === list.scope)
  // 换页签或视图时筛选、搜索与排序都回到默认，上一个范围的筛选值在新范围里可能不存在
  const goTo = (scope: TaskScope) => {
    if (scrollRef.current !== null) scrollRef.current.scrollTop = 0
    onListChange({ ...DEFAULT_TASK_LIST, scope })
  }
  const filtered = list.q.trim() !== '' || taskFilterCount(list) > 0

  return (
    <main className="relative flex min-h-0 flex-1 flex-col bg-surface-container-lowest">
      <div className="@container/page mx-auto flex min-h-0 w-full max-w-(--layout-list-page-max) flex-1 flex-col px-4 pt-12 sm:px-(--layout-list-page-gutter)">
        <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 pb-4">
          <h1 className="text-headline-lg font-semibold text-on-surface">
            {inView ? TASK_SCOPE_LABELS[list.scope] : '需求单'}
          </h1>
          {canWrite ? (
            <div className="flex items-center gap-1">
              {VIEWS.map(({ scope, icon }) => {
                const current = list.scope === scope
                return (
                  <Button
                    aria-current={current ? 'page' : undefined}
                    className={cn('gap-1.5 px-3', current && 'bg-state-active')}
                    key={scope}
                    leadingIcon={icon}
                    onClick={() => goTo(current ? 'all' : scope)}
                    size="md"
                    variant="ghost"
                  >
                    {/* 窄时只留图标和条数，名字仍读给读屏 */}
                    <span className="@max-xl/page:sr-only">{TASK_SCOPE_LABELS[scope]}</span>
                    <ScopeCount counts={counts.data} scope={scope} />
                  </Button>
                )
              })}
              <Button
                className="ml-2 shrink-0"
                leadingIcon="add"
                onClick={() => setCreating(true)}
                size="md"
                variant="inverted"
              >
                新建需求
              </Button>
            </div>
          ) : null}
        </header>

        {/* 宽时页签与工具栏同一行、共用一条底线；窄时工具栏挪到页签上面，底线跟着页签 */}
        <div className="flex flex-col gap-3 border-hairline @4xl/page:flex-row @4xl/page:items-end @4xl/page:justify-between @4xl/page:gap-6 @4xl/page:border-b">
          <TabsRoot
            className="min-w-0"
            onValueChange={(value) => {
              const scope = TABS.find((tab) => tab === value)
              if (scope !== undefined) goTo(scope)
            }}
            // 在草稿箱或收到的交付里时没有选中的页签
            value={inView ? '' : list.scope}
          >
            <TabsList
              aria-label="需求单范围"
              className="h-10 gap-5 overflow-x-auto border-b border-hairline @4xl/page:border-b-0"
            >
              {TABS.map((tab) => (
                <TabsTrigger
                  className="shrink-0 px-0 after:inset-x-0"
                  key={tab}
                  trailing={<ScopeCount className="ml-1.5" counts={counts.data} scope={tab} />}
                  value={tab}
                >
                  {TASK_SCOPE_LABELS[tab]}
                </TabsTrigger>
              ))}
            </TabsList>
          </TabsRoot>
          <div className="flex min-w-0 items-center py-1 @max-4xl/page:order-first">
            <TaskListToolbar list={list} onChange={onListChange} />
          </div>
        </div>

        <section
          aria-label={inView ? TASK_SCOPE_LABELS[list.scope] : '需求单列表'}
          className="@container min-h-0 flex-1 overflow-y-auto pt-1"
          ref={scrollRef}
        >
          <TaskList
            expanded={
              active === null
                ? null
                : { pinned: listed === undefined, task: detail.data ?? listed, taskId: active }
            }
            getScrollElement={getScrollElement}
            onClearFilters={
              filtered
                ? () => onListChange({ ...DEFAULT_TASK_LIST, scope: list.scope, sort: list.sort })
                : null
            }
            onReveal={(taskId) => {
              setReveal(taskId)
              if (taskId !== expanded) onExpandedChange(taskId)
            }}
            onToggle={(taskId) => onExpandedChange(taskId === expanded ? null : taskId)}
            query={query}
            renderPanel={(task) => (
              <TaskPanel
                creation={creation}
                onDeleted={() => {
                  setDeleted((prev) => new Set(prev).add(task.id))
                  onExpandedChange(null, { replace: true })
                }}
                onRevealed={() => setReveal(null)}
                relatedContent={relatedContent}
                revealActions={reveal === task.id}
                task={task}
              />
            )}
            scope={list.scope}
          />
        </section>
      </div>
      {canWrite ? <TaskEditorDialog onOpenChange={setCreating} open={creating} /> : null}
    </main>
  )
}

function ScopeCount({
  counts,
  scope,
  className,
}: {
  counts: TaskCounts | undefined
  scope: TaskScope
  className?: string
}) {
  if (counts === undefined) return null
  return (
    <span className={cn('text-label font-normal text-on-surface-faint tabular-nums', className)}>
      {counts[scope]}
    </span>
  )
}
