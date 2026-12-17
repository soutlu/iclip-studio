import { useCallback, useRef, useState, type ReactNode } from 'react'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import type { IconName } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { TabsList, TabsRoot, TabsTrigger } from '@/shared/ui/tabs'
import type { TaskCreationStarter } from '../task-creation'
import { TASK_SCOPE_LABELS, type TaskDetailTab } from '../task-labels'
import {
  DEFAULT_TASK_LIST,
  taskFilterCount,
  useTaskCounts,
  useTaskList,
  type TaskCounts,
  type TaskListQuery,
  type TaskScope,
} from '../tasks.api'
import { TaskDetail } from './task-detail'
import { TaskEditorDialog } from './task-editor-dialog'
import { TaskList } from './task-list'
import { TaskListToolbar } from './task-list-toolbar'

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

/** 打开着的那张单和它的页签。 */
export type TaskDetailState = { taskId: string; tab: TaskDetailTab }

type TasksRouteProps = {
  list: TaskListQuery
  onListChange: (next: TaskListQuery) => void
  /** 从列表打开一张单。 */
  onOpenTask: (taskId: string) => void
  detail: TaskDetailState | null
  /** 详情里换单、换页签或关掉（null）。 */
  onDetailChange: (next: TaskDetailState | null) => void
  creation: TaskCreationStarter
  /** 「关联对话」页签的内容，由路由层给。 */
  relatedContent: (taskId: string) => ReactNode
}

export function TasksRoute({
  creation,
  detail,
  list,
  onDetailChange,
  onListChange,
  onOpenTask,
  relatedContent,
}: TasksRouteProps) {
  const scrollRef = useRef<HTMLElement>(null)
  const getScrollElement = useCallback(() => scrollRef.current, [])
  const counts = useTaskCounts()
  const query = useTaskList(list)
  // 上一条 / 下一条按列表已加载的顺序走；单不在已加载的列表里时两头都不能走
  const loaded = query.data?.pages.flatMap((page) => page.items) ?? []
  const at = detail === null ? -1 : loaded.findIndex((task) => task.id === detail.taskId)
  const neighbor = (offset: number) => (at < 0 ? null : (loaded[at + offset]?.id ?? null))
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
      {/* 详情盖在列表上面，列表不卸载：返回时页签、筛选与滚动位置都还在 */}
      <div
        aria-hidden={detail === null ? undefined : true}
        className={cn(
          '@container/page mx-auto flex min-h-0 w-full max-w-(--layout-list-page-max) flex-1 flex-col px-4 pt-12 sm:px-(--layout-list-page-gutter)',
          detail !== null && 'invisible',
        )}
        inert={detail !== null}
      >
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
            getScrollElement={getScrollElement}
            onClearFilters={
              filtered
                ? () => onListChange({ ...DEFAULT_TASK_LIST, scope: list.scope, sort: list.sort })
                : null
            }
            onOpen={onOpenTask}
            query={query}
            scope={list.scope}
          />
        </section>
      </div>
      {detail === null ? null : (
        <TaskDetail
          creation={creation}
          listed={at < 0 ? undefined : loaded[at]}
          nextId={neighbor(1)}
          onClose={() => onDetailChange(null)}
          onStep={(taskId) => onDetailChange({ ...detail, taskId })}
          onTabChange={(tab) => onDetailChange({ ...detail, tab })}
          previousId={neighbor(-1)}
          relatedContent={relatedContent}
          tab={detail.tab}
          taskId={detail.taskId}
        />
      )}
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
