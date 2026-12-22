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
  isTaskListFiltered,
  isTaskMissing,
  mayHoldAccepted,
  useTask,
  useTaskCounts,
  useTaskList,
  type Task,
  type TaskCounts,
  type TaskListQuery,
  type TaskScope,
  type TaskSort,
} from '../tasks.api'
import { createDeliveryUploads } from './delivery-uploads'
import { TaskEditorDialog } from './task-editor-dialog'
import { TaskFilters } from './task-filters'
import { TaskList } from './task-list'
import { TaskPanel } from './task-panel'
import { collapseRows, flyToDrafts, rowElementOf } from './task-row-motion'
import { TaskSearchBox } from './task-search-box'
import { TaskSelectionBar } from './task-selection-bar'
import { NarrowNumberSort } from './task-sort'
import { useTaskSelection } from './use-task-selection'

const TABS = [
  'all',
  'todo',
  'mine',
  'claimed',
  'queue',
  'accepted',
  'published',
] as const satisfies readonly TaskScope[]

/** 页头右侧的两个独立视图；再点一次当前所在的视图回到全部。 */
const VIEWS = [
  { scope: 'drafts', icon: 'edit' },
  { scope: 'deliveries', icon: 'download' },
] as const satisfies readonly { scope: TaskScope; icon: IconName }[]

const rowsOf = (data: ReturnType<typeof useTaskList>['data']): Task[] =>
  data?.pages.flatMap((page) => page.items) ?? []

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
  const loaded = rowsOf(query.data)
  const listed = expanded === null ? undefined : loaded.find((task) => task.id === expanded)
  // 删掉的单不再读：收起前的重渲染会把已移除的缓存重新读一遍，拿到 404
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
  const [uploads] = useState(createDeliveryUploads)
  // 查看者只读：不建单，也没有草稿和收到的交付
  const user = useUser().data
  const canWrite = hasPermission(user, PERMISSION.tasksWrite)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<{ draft: Task; open: boolean } | null>(null)
  const inView = VIEWS.some((view) => view.scope === list.scope)
  const listRef = useRef<HTMLUListElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const draftsRef = useRef<HTMLButtonElement>(null)
  const selection = useTaskSelection({
    canWrite,
    hasMore: query.hasNextPage,
    loadMore: async () => {
      const next = await query.fetchNextPage()
      return { hasMore: next.hasNextPage && !next.isFetchNextPageError, rows: rowsOf(next.data) }
    },
    // 要离开列表的行先收起，免得它换到最上面单独显示
    onConfirm: (tasks) => {
      if (tasks.some((task) => task.id === expanded)) onExpandedChange(null, { replace: true })
    },
    onLeave: async (action, tasks) => {
      const taskIds = tasks.map((task) => task.id)
      if (action === 'withdraw') void flyToDrafts(barRef.current, draftsRef.current, taskIds)
      await collapseRows(listRef.current, taskIds)
    },
    rows: loaded,
    userId: user?.id ?? null,
  })
  const changeList = (next: TaskListQuery) => {
    selection.clearPicked()
    onListChange(next)
  }
  const changeSort = (sort: TaskSort) => {
    if (scrollRef.current !== null) scrollRef.current.scrollTop = 0
    changeList({ ...list, sort })
  }
  // 换页签或视图时筛选、搜索与排序都回到默认，上一个范围的筛选值在新范围里可能不存在
  const goTo = (scope: TaskScope) => {
    if (scrollRef.current !== null) scrollRef.current.scrollTop = 0
    selection.dismissDone()
    selection.reset()
    changeList({ ...DEFAULT_TASK_LIST, scope })
  }

  return (
    <main className="@container/tasks relative flex min-h-0 flex-1 flex-col bg-surface-container-lowest">
      <div className="task-page @container/page mx-auto flex min-h-0 w-full max-w-(--layout-list-page-max) flex-1 flex-col px-(--task-gutter) pt-12">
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
                    ref={scope === 'drafts' ? draftsRef : undefined}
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
          <div className="min-w-0 @max-4xl/page:order-first @4xl/page:w-60 @4xl/page:pb-1.5 @5xl/page:w-70 @6xl/page:w-80">
            <TaskSearchBox list={list} onChange={changeList} />
          </div>
        </div>

        <TaskFilters list={list} onChange={changeList}>
          <NarrowNumberSort onChange={changeSort} sort={list.sort} />
          <Button
            aria-pressed={selection.videoOnly}
            className={cn(
              '-mr-2.5 h-(--control-height-sm) px-2.5 text-ui',
              selection.videoOnly && 'bg-state-active',
            )}
            disabled={
              !selection.videoOnly &&
              !(mayHoldAccepted(list.scope) && (query.hasNextPage || selection.hasVideos))
            }
            onClick={selection.toggleVideoOnly}
            size="md"
            variant="ghost"
          >
            批量下载
          </Button>
        </TaskFilters>

        <section
          aria-label={inView ? TASK_SCOPE_LABELS[list.scope] : '需求单列表'}
          className="task-scroll min-h-0 flex-1"
          ref={scrollRef}
        >
          <TaskList
            expanded={
              active === null
                ? null
                : { pinned: listed === undefined, task: detail.data ?? listed, taskId: active }
            }
            getScrollElement={getScrollElement}
            listRef={listRef}
            onClearFilters={
              isTaskListFiltered(list)
                ? () => changeList({ ...DEFAULT_TASK_LIST, scope: list.scope, sort: list.sort })
                : null
            }
            onSortChange={changeSort}
            onToggle={(taskId) => onExpandedChange(taskId === expanded ? null : taskId)}
            query={query}
            renderPanel={(task) => (
              <TaskPanel
                creation={creation}
                onDeleted={() => {
                  setDeleted((prev) => new Set(prev).add(task.id))
                  onExpandedChange(null, { replace: true })
                }}
                relatedContent={relatedContent}
                task={task}
                uploads={uploads}
              />
            )}
            scope={list.scope}
            selection={selection}
            sort={list.sort}
            uploads={uploads}
          />
        </section>
      </div>
      <TaskSelectionBar
        barRef={barRef}
        coverOf={(taskId) =>
          rowElementOf(listRef.current, taskId)?.querySelector<HTMLElement>(
            '[data-part="cover"]',
          ) ?? null
        }
        drafts={list.scope === 'drafts'}
        onEdit={(draft) => setEditing({ draft, open: true })}
        onOpenDrafts={() => goTo('drafts')}
        selection={selection}
      />
      {canWrite ? <TaskEditorDialog onOpenChange={setCreating} open={creating} /> : null}
      {editing === null ? null : (
        <TaskEditorDialog
          draft={editing.draft}
          onOpenChange={(open) => setEditing({ ...editing, open })}
          open={editing.open}
        />
      )}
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
