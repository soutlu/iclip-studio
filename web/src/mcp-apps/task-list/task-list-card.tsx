import { useRef, useState } from 'react'
import { z } from 'zod'
import { Icon } from '@/shared/icons'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { useCardRuntime } from '../shared/card-runtime-context'
import { CardHeader, CardNotice, CardShell, CardSurface } from '../shared/card-frame'
import { Pager } from '../shared/pager'
import { RESOLVED_TEXT } from '../shared/task-format'
import { callCardTool } from '../shared/tool-calls'
import { type CardSource, type ToolArgs, useCard } from '../shared/use-card'
import { type TaskListView, type TaskRow, taskListViewSchema } from '../shared/views'
import { TaskListHead, TaskListRow } from './task-list-row'

const STATUS_FILTERS = [
  'all',
  'submitted',
  'producing',
  'delivered',
  'accepted',
  'withdrawn',
] as const
type StatusFilter = (typeof STATUS_FILTERS)[number]

const FILTER_LABELS = {
  all: '全部',
  submitted: '待认领',
  producing: '进行中',
  delivered: '待验收',
  accepted: '已验收',
  withdrawn: '已撤回',
} as const satisfies Record<StatusFilter, string>

const listInput = z.object({
  status: z.enum(STATUS_FILTERS).optional(),
  cursor: z.string().nullable().optional(),
  limit: z.int().optional(),
})

/** 出卡调用的筛选条件；没有或对不上时按全部、第一页。 */
const inputOf = (input: ToolArgs | undefined) => {
  const parsed = listInput.safeParse(input ?? {})
  return parsed.success ? parsed.data : {}
}

/** 查一页的参数：每页条数沿用出卡那次调用的，没给就用视图工具的默认值。 */
const listArgs = (status: StatusFilter, cursor: string | null, limit: number | undefined) => ({
  status,
  ...(cursor === null ? {} : { cursor }),
  ...(limit === undefined ? {} : { limit }),
})

const SOURCE: CardSource<TaskListView> = {
  name: 'video-tasks-task-list',
  schema: taskListViewSchema,
  viewArgs: (_structured, input) => {
    const { cursor, limit, status } = inputOf(input)
    return listArgs(status ?? 'all', cursor ?? null, limit)
  },
  viewTool: 'app_list_video_tasks_view',
}

/**
 * 卡片上正在看的一页：筛选、取本页用的游标（第一页为 null），以及视图给的位置（本页之前的条数、上一页与下一页的
 * 游标）与本页的单。
 */
type Page = {
  status: StatusFilter
  cursor: string | null
  offset: number
  previous: string | null
  next: string | null
  tasks: TaskRow[]
}

const pageOf = (status: StatusFilter, cursor: string | null, view: TaskListView): Page => ({
  cursor,
  next: view.next_cursor,
  offset: view.offset,
  previous: view.previous_cursor,
  status,
  tasks: view.tasks,
})

/**
 * 需求查询卡：按六种状态筛选已提交的需求单，标题旁翻页，行内展开详情与验收。
 * 出卡调用带了游标时，照视图给的位置显示范围，也能往前翻。
 */
export function TaskListCard() {
  const card = useCard(SOURCE)
  const { cursor = null, limit, status = 'all' } = inputOf(card.input)
  return (
    <CardShell card={card} title="我的需求">
      {(view) => <TaskListBoard initial={pageOf(status, cursor, view)} limit={limit} />}
    </CardShell>
  )
}

/** 查一页的结果：换上了、失败了（那句话）、被后来的查询取代了。 */
type Loaded = { kind: 'done' } | { kind: 'failed'; message: string } | { kind: 'superseded' }

/** 刚在卡片上处理过的单：一句结果说明；处理后重新读取列表失败时 `stale` 为真。 */
type Handled = { number: number; text: string; stale: boolean }

function TaskListBoard({ initial, limit }: { initial: Page; limit: number | undefined }) {
  const { app } = useCardRuntime()
  const [page, setPage] = useState(initial)
  // 卡片上最后一次换上的页；处理完单子后的重新读取按它来，不按触发时那一刻的旧页
  const pageRef = useRef(initial)
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [handled, setHandled] = useState<Handled | null>(null)
  const [expanded, setExpanded] = useState<number | null>(null)
  // 连着查询时只认最后一次的结果
  const latestRef = useRef(0)

  const fetchPage = (status: StatusFilter, cursor: string | null) =>
    callCardTool(
      app,
      'app_list_video_tasks_view',
      listArgs(status, cursor, limit),
      taskListViewSchema,
    )

  /**
   * 用 `cursor` 取一页；它空了而前面还有（`offset` 大于 0）时退回上一页，直到有内容或回到第一页。成功后筛选项、
   * 本页与位置一起换上，已不在本页的展开行收起；失败时都保持原样。被后来的查询取代时什么都不换。
   */
  const load = async (status: StatusFilter, cursor: string | null): Promise<Loaded> => {
    const request = ++latestRef.current
    setLoading(true)
    let used = cursor
    let result = await fetchPage(status, used)
    while (result.ok && result.data.tasks.length === 0 && result.data.offset > 0) {
      if (request !== latestRef.current) return { kind: 'superseded' }
      used = result.data.previous_cursor
      result = await fetchPage(status, used)
    }
    if (request !== latestRef.current) return { kind: 'superseded' }
    setLoading(false)
    if (!result.ok) return { kind: 'failed', message: result.message }
    const shown = pageOf(status, used, result.data)
    pageRef.current = shown
    setPage(shown)
    setExpanded((open) => (shown.tasks.some((task) => task.number === open) ? open : null))
    return { kind: 'done' }
  }

  /** 切换筛选或翻页：成功后收起展开的行，失败时显示那句话；上一次处理的结果说明不再留着。 */
  const go = async (status: StatusFilter, cursor: string | null) => {
    setFailure(null)
    setHandled(null)
    const loaded = await load(status, cursor)
    if (loaded.kind === 'done') setExpanded(null)
    if (loaded.kind === 'failed') setFailure(loaded.message)
  }

  /** 验收或提修改意见成功后按当前筛选与当前页重新读取；读取失败时保留结果说明并给出重新读取的入口。 */
  const reread = async (number: number, text: string) => {
    setFailure(null)
    setHandled({ number, stale: false, text })
    const { cursor, status } = pageRef.current
    const loaded = await load(status, cursor)
    if (loaded.kind === 'failed') setHandled({ number, stale: true, text })
  }

  const { next, offset, previous, status, tasks } = page
  // 处理过的单离开了本页才写结果说明；还在本页时行上与展开的详情已经说明了
  const outcome =
    handled === null
      ? null
      : handled.stale
        ? 'stale'
        : tasks.some((task) => task.number === handled.number)
          ? null
          : 'left'
  return (
    <CardSurface label="我的需求">
      <CardHeader
        meta={
          <Pager
            count={tasks.length}
            disabled={loading}
            hasNext={next !== null}
            offset={offset}
            onNext={() => {
              if (next !== null) void go(status, next)
            }}
            onPrevious={() => void go(status, previous)}
          />
        }
        title="我的需求"
      >
        <ChipGroup
          aria-label="按状态筛选"
          className="@max-2xl:w-full"
          onValueChange={(value) => {
            const picked = STATUS_FILTERS.find((each) => each === value)
            if (picked === undefined || loading) return
            void go(picked, null)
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
      {failure === null && outcome === null ? null : (
        <div className="flex flex-col gap-2 border-b border-hairline px-4 py-2.5 @lg:px-5">
          {failure === null ? null : <InlineAlert message={failure} />}
          {handled === null ? null : outcome === 'stale' ? (
            <InlineAlert
              action={{
                label: '重新读取',
                onClick: () => void reread(handled.number, handled.text),
              }}
              message={`${handled.text}，列表暂时没有更新`}
            />
          ) : outcome === 'left' ? (
            <p
              className="flex items-center gap-1.5 text-body-sm text-on-surface-variant"
              role="status"
            >
              <Icon decorative name="check" size="sm" />
              {handled.text}
            </p>
          ) : null}
        </div>
      )}
      {tasks.length === 0 ? (
        <CardNotice>没有符合条件的需求单</CardNotice>
      ) : (
        <div aria-busy={loading}>
          <TaskListHead />
          <ul aria-label="需求单列表" className="flex flex-col">
            {tasks.map((row) => (
              <TaskListRow
                expanded={expanded === row.number}
                key={row.number}
                onResolved={(resolution) =>
                  void reread(row.number, `#${row.number} ${RESOLVED_TEXT[resolution]}`)
                }
                onToggle={() => setExpanded((open) => (open === row.number ? null : row.number))}
                row={row}
              />
            ))}
          </ul>
        </div>
      )}
    </CardSurface>
  )
}
