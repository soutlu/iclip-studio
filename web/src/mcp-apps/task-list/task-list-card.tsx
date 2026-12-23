import { useRef, useState } from 'react'
import { z } from 'zod'
import { collapseRows } from '@/features/tasks/components/task-row-motion'
import { TASK_STAGE_LABELS } from '@/features/tasks/task-labels'
import { claimedNoteOf } from '@/features/tasks/task-selection-text'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { Button, IconButton } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { ActionBar, AskBar, BarRule, DoneBar } from '../shared/action-bar'
import { useCardRuntime } from '../shared/card-runtime-context'
import { CardHeader, CardNotice, CardShell, CardSurface } from '../shared/card-frame'
import { CardTable } from '../shared/card-row'
import { Pager } from '../shared/pager'
import { resolvedTextOf } from '../shared/resolution'
import { callCardTool } from '../shared/tool-calls'
import { type CardSource, type ToolArgs, useCard } from '../shared/use-card'
import { useDoneNote } from '../shared/use-done-note'
import { type ShownPage, usePagedView } from '../shared/use-paged-view'
import { useRowMotion } from '../shared/use-row-motion'
import { type TakeBackAction, useBatchTakeBack } from '../shared/use-take-back'
import {
  type TaskListView,
  type TaskRow,
  taskDetailViewSchema,
  taskListViewSchema,
} from '../shared/views'
import { pickedOf } from './row-picked'
import { type RowDetail, TaskListRow } from './task-list-row'

const STATUS_FILTERS = ['all', 'submitted', 'producing', 'delivered', 'accepted'] as const
type StatusFilter = (typeof STATUS_FILTERS)[number]

// 「进行中」包含已认领、制作中、待修改、待重交
const FILTER_LABELS = {
  all: '全部',
  submitted: TASK_STAGE_LABELS.submitted,
  producing: '进行中',
  delivered: TASK_STAGE_LABELS.delivered,
  accepted: TASK_STAGE_LABELS.accepted,
} satisfies Record<StatusFilter, string>

const listInput = z.object({
  role: z.enum(['creator', 'producer']).optional(),
  status: z.enum(STATUS_FILTERS).optional(),
  query: z.string().nullable().optional(),
  cursor: z.string().nullable().optional(),
  limit: z.int().optional(),
})

/** 查询条件：筛选与搜索词；搜索词去掉首尾空白，为 null 不搜索。 */
type Conditions = { status: StatusFilter; query: string | null }

/** 出卡那次调用定下、卡片上不能改的两项：当前账号的身份与每页条数；没给就用视图工具的默认值。 */
type Fixed = Pick<z.infer<typeof listInput>, 'limit' | 'role'>

/** 出卡调用的查询条件、游标与固定的两项；没有或对不上时按全部、不搜索、第一页。 */
const inputOf = (input: ToolArgs | undefined) => {
  const parsed = listInput.safeParse(input ?? {})
  const { cursor = null, limit, query, role, status = 'all' } = parsed.success ? parsed.data : {}
  // 同后端：全是空白等于不搜索
  const term = query?.trim() ?? ''
  const conditions: Conditions = { query: term === '' ? null : term, status }
  const fixed: Fixed = { limit, role }
  return { conditions, cursor, fixed }
}

const listArgs = (
  { query, status }: Conditions,
  cursor: string | null,
  { limit, role }: Fixed,
) => ({
  status,
  ...(role === undefined ? {} : { role }),
  ...(query === null ? {} : { query }),
  ...(cursor === null ? {} : { cursor }),
  ...(limit === undefined ? {} : { limit }),
})

const SOURCE: CardSource<TaskListView> = {
  name: 'video-tasks-task-list',
  schema: taskListViewSchema,
  viewArgs: (_structured, input) => {
    const { conditions, cursor, fixed } = inputOf(input)
    return listArgs(conditions, cursor, fixed)
  },
  viewTool: 'app_list_video_tasks_view',
}

/** 卡片上正在看的一页：查询条件是筛选与搜索词。 */
type Page = ShownPage<Conditions, TaskListView>

/**
 * 需求查询卡：按状态筛选已提交的需求单，标题旁翻页，行内展开详情与验收，勾选后批量撤回、删除。
 * 出卡调用带了游标时，照视图给的位置显示范围，也能往前翻；带了搜索词时写在标题里，可以清空。
 */
export function TaskListCard() {
  const card = useCard(SOURCE)
  const { conditions, cursor, fixed } = inputOf(card.input)
  const title = fixed.role === 'producer' ? '我认领的需求' : '我的需求'
  return (
    <CardShell card={card} title={title}>
      {(view) => (
        <TaskListBoard fixed={fixed} initial={{ cursor, query: conditions, view }} title={title} />
      )}
    </CardShell>
  )
}

type Expanded = { number: number; detail: RowDetail }

function TaskListBoard({ fixed, initial, title }: { fixed: Fixed; initial: Page; title: string }) {
  const { app } = useCardRuntime()
  const { load, loading, page, reload } = usePagedView({
    fetchPage: (conditions: Conditions, cursor: string | null) =>
      callCardTool(
        app,
        'app_list_video_tasks_view',
        listArgs(conditions, cursor, fixed),
        taskListViewSchema,
      ),
    initial,
    sizeOf: (view) => view.tasks.length,
  })
  const { query, status } = page.query
  const { next_cursor: next, offset, previous_cursor: previous, tasks } = page.view
  const [failure, setFailure] = useState<string | null>(null)
  // 处理成功、但重新读取列表失败时留着的结果，读到之后去掉
  const [stale, setStale] = useState<string | null>(null)
  const done = useDoneNote()
  const [checked, setChecked] = useState<readonly number[]>([])
  const [expanded, setExpanded] = useState<Expanded | null>(null)
  const [opening, setOpening] = useState<number | null>(null)
  const openingRef = useRef<number | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const captureRows = useRowMotion(listRef, String(expanded?.number ?? ''))

  const free = tasks.filter((task) => task.take_back === 'free')
  const picked = free.filter((task) => checked.includes(task.number)).map(pickedOf)

  const show = (row: Expanded | null) => {
    captureRows()
    setExpanded(row)
  }

  /** 详情读到之后才展开，展开的就是完整的内容；读取中又点了别的行时只认最后一次。 */
  const toggle = async (number: number) => {
    const closing = expanded?.number === number || opening === number
    openingRef.current = closing ? null : number
    setOpening(openingRef.current)
    if (closing) {
      if (expanded?.number === number) show(null)
      return
    }
    const loaded = await callCardTool(
      app,
      'app_get_video_task_view',
      { number },
      taskDetailViewSchema,
    )
    if (openingRef.current !== number) return
    openingRef.current = null
    setOpening(null)
    show({ detail: loaded.ok ? { view: loaded.data } : { failure: loaded.message }, number })
  }

  const collapse = () => {
    openingRef.current = null
    setOpening(null)
    setExpanded(null)
  }

  /** 切换筛选、翻页或清空搜索：成功后收起展开的行、清空勾选，失败时显示那句话、查询条件不变。 */
  const go = async (conditions: Conditions, cursor: string | null) => {
    setFailure(null)
    setStale(null)
    const loaded = await load(conditions, cursor)
    if (loaded.kind === 'done') {
      collapse()
      setChecked([])
    }
    if (loaded.kind === 'failed') setFailure(loaded.message)
  }

  /** 按当前筛选与当前页重新读取，已不在本页的展开行收起。 */
  const reread = async () => {
    setFailure(null)
    const loaded = await reload()
    if (loaded.kind === 'done') {
      const shown = loaded.page.view.tasks
      setExpanded((open) =>
        open !== null && shown.some((task) => task.number === open.number) ? open : null,
      )
    }
    return loaded
  }

  /** 处理成功之后重新读取：`worthNoting` 按新的一页定底部要不要写一句结果，没读到时结果留在上面。 */
  const settle = async (text: string, worthNoting: (shown: readonly TaskRow[]) => boolean) => {
    const loaded = await reread()
    setStale(loaded.kind === 'failed' ? text : null)
    if (loaded.kind === 'done' && worthNoting(loaded.page.view.tasks)) done.show(text)
  }

  const takenBack = async (action: TakeBackAction, numbers: readonly number[]) => {
    await collapseRows(listRef.current, numbers.map(String))
    setChecked((current) => current.filter((number) => !numbers.includes(number)))
    await settle(
      action === 'withdraw' ? `已撤回 ${numbers.length} 条到草稿箱` : `已删除 ${numbers.length} 条`,
      () => true,
    )
  }

  const takeBack = useBatchTakeBack({
    onDone: (action, batch) =>
      takenBack(
        action,
        batch.map(({ number }) => number),
      ),
    onRefused: async () => {
      const loaded = await reread()
      const shown = loaded.kind === 'done' ? loaded.page.view.tasks : []
      return new Set(shown.flatMap((task) => (task.take_back === 'locked' ? [task.number] : [])))
    },
    onUnsure: async (message) => {
      const loaded = await reread()
      setFailure(loaded.kind === 'done' ? '没有收到处理结果，已按最新状态显示' : message)
    },
  })

  const only = offset === 0 && next === null
  return (
    <CardSurface label={title}>
      <CardHeader
        count={only && tasks.length > 0 ? `${tasks.length} 条` : undefined}
        meta={
          only ? undefined : (
            <Pager
              count={tasks.length}
              disabled={loading || takeBack.pending}
              hasNext={next !== null}
              offset={offset}
              onNext={() => {
                if (next !== null) void go(page.query, next)
              }}
              onPrevious={() => void go(page.query, previous)}
            />
          )
        }
        title={
          query === null ? (
            title
          ) : (
            <>
              <span className="shrink-0 whitespace-nowrap">{title}</span>
              <span aria-hidden className="font-normal text-on-surface-faint">
                /
              </span>
              {/* 搜索词总是完整显示，一行放不下时在词内换行 */}
              <span className="font-normal wrap-anywhere text-on-surface-variant">{query}</span>
            </>
          )
        }
        titleAction={
          query === null ? undefined : (
            <IconButton
              disabled={loading || takeBack.pending}
              label="清空搜索"
              name="close"
              onClick={() => void go({ query: null, status }, null)}
              size="xs"
            />
          )
        }
      >
        <ChipGroup
          aria-label="按状态筛选"
          className="@max-2xl:w-full"
          onValueChange={(value) => {
            const next = STATUS_FILTERS.find((each) => each === value)
            if (next === undefined || loading || takeBack.pending) return
            void go({ query, status: next }, null)
          }}
          type="single"
          value={status}
          variant="segmented"
        >
          {STATUS_FILTERS.map((each) => (
            <FilterChip
              aria-disabled={loading || undefined}
              key={each}
              value={each}
              variant="segmented"
            >
              {FILTER_LABELS[each]}
            </FilterChip>
          ))}
        </ChipGroup>
      </CardHeader>
      {failure === null && stale === null ? null : (
        <div className="flex flex-col gap-2 border-b border-hairline px-4 py-2.5 @lg:px-5">
          {failure === null ? null : <InlineAlert message={failure} />}
          {stale === null ? null : (
            <InlineAlert
              action={{ label: '重新读取', onClick: () => void settle(stale, () => true) }}
              message={`${stale}，列表暂时没有更新`}
            />
          )}
        </div>
      )}
      {tasks.length === 0 ? (
        <CardNotice>没有符合条件的需求单</CardNotice>
      ) : (
        <CardTable
          busy={loading}
          label="需求单列表"
          lead
          listRef={listRef}
          moment="状态"
          subject="需求"
        >
          {tasks.map((row) => {
            const { number } = row
            return (
              <TaskListRow
                detail={expanded?.number === number ? expanded.detail : null}
                key={number}
                onPick={(on) =>
                  setChecked(on ? [...checked, number] : checked.filter((each) => each !== number))
                }
                onRefreshed={(view) =>
                  setExpanded((open) =>
                    open?.number === number ? { detail: { view }, number } : open,
                  )
                }
                onResolved={(resolution) =>
                  // 还在本页时行上与展开的详情已经说明了，离开了本页才写结果
                  void settle(
                    resolvedTextOf(number, resolution),
                    (shown) => !shown.some((task) => task.number === number),
                  )
                }
                onTakenBack={(action) => void takenBack(action, [number])}
                onToggle={() => void toggle(number)}
                opening={opening === number}
                pickLocked={takeBack.asking !== null}
                picked={checked.includes(number) && row.take_back === 'free'}
                row={row}
              />
            )
          })}
        </CardTable>
      )}
      {takeBack.asking !== null ? (
        <AskBar drafts={false} takeBack={takeBack} />
      ) : picked.length > 0 ? (
        <ActionBar
          buttons={
            <>
              {picked.length === free.length ? null : (
                <Button
                  className="px-3"
                  onClick={() => setChecked(free.map((task) => task.number))}
                  size="md"
                  variant="ghost"
                >
                  全选
                </Button>
              )}
              <Button
                className="bg-state-active"
                disabled={loading}
                leadingIcon="undo"
                onClick={() => takeBack.ask('withdraw', picked)}
                size="md"
                variant="ghost"
              >
                撤回
              </Button>
              <Button
                disabled={loading}
                leadingIcon="delete"
                onClick={() => takeBack.ask('delete', picked)}
                size="md"
                variant="ghost"
              >
                删除
              </Button>
              <BarRule />
              <IconButton label="清空选择" name="close" onClick={() => setChecked([])} size="md" />
            </>
          }
          note={claimedNoteOf(picked)}
          tasks={picked}
          title={`已选 ${picked.length} 条`}
        />
      ) : done.text !== null ? (
        <DoneBar text={done.text} />
      ) : null}
    </CardSurface>
  )
}
