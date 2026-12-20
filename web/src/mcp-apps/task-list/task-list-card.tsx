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
 * 走过的一页：取它用的游标（第一页为 null），以及它之前已经翻过的条数；出卡调用自带游标时不知道前面有多少条，
 * 条数为 null，范围就不写。
 */
type Stop = { cursor: string | null; offset: number | null }

/** 卡片上正在看的一页：筛选、从第一页走到这一页的各页（最后一项是本页）、本页的单与下一页的游标。 */
type Page = {
  status: StatusFilter
  trail: readonly Stop[]
  tasks: TaskRow[]
  next: string | null
}

const FIRST: Stop = { cursor: null, offset: 0 }

/**
 * 需求查询卡：按六种状态筛选已提交的需求单，标题旁翻页，行内展开详情与验收。
 * 出卡调用带了游标时，那一页就是卡片上的第一页。
 */
export function TaskListCard() {
  const card = useCard(SOURCE)
  const { cursor = null, limit, status = 'all' } = inputOf(card.input)
  return (
    <CardShell card={card} title="我的需求">
      {(view) => (
        <TaskListBoard
          initial={{
            next: view.next_cursor,
            status,
            tasks: view.tasks,
            trail: [{ cursor, offset: cursor === null ? 0 : null }],
          }}
          limit={limit}
        />
      )}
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

  const fetchPage = (status: StatusFilter, trail: readonly Stop[]) =>
    callCardTool(
      app,
      'app_list_video_tasks_view',
      listArgs(status, (trail.at(-1) ?? FIRST).cursor, limit),
      taskListViewSchema,
    )

  /**
   * 取 `trail` 的最后一页；它空了而前面还有页时退回上一页，直到有内容或回到第一页。成功后筛选项、本页与游标一起换上，
   * 已不在本页的展开行收起；失败时都保持原样。被后来的查询取代时什么都不换。
   */
  const load = async (status: StatusFilter, trail: readonly Stop[]): Promise<Loaded> => {
    const request = ++latestRef.current
    setLoading(true)
    let stops = trail
    let result = await fetchPage(status, stops)
    while (result.ok && result.data.tasks.length === 0 && stops.length > 1) {
      if (request !== latestRef.current) return { kind: 'superseded' }
      stops = stops.slice(0, -1)
      result = await fetchPage(status, stops)
    }
    if (request !== latestRef.current) return { kind: 'superseded' }
    setLoading(false)
    if (!result.ok) return { kind: 'failed', message: result.message }
    const shown: Page = {
      next: result.data.next_cursor,
      status,
      tasks: result.data.tasks,
      trail: stops,
    }
    pageRef.current = shown
    setPage(shown)
    setExpanded((open) => (shown.tasks.some((task) => task.number === open) ? open : null))
    return { kind: 'done' }
  }

  /** 切换筛选或翻页：成功后收起展开的行，失败时显示那句话；上一次处理的结果说明不再留着。 */
  const go = async (status: StatusFilter, trail: readonly Stop[]) => {
    setFailure(null)
    setHandled(null)
    const loaded = await load(status, trail)
    if (loaded.kind === 'done') setExpanded(null)
    if (loaded.kind === 'failed') setFailure(loaded.message)
  }

  /** 验收或提修改意见成功后按当前筛选与当前页重新读取；读取失败时保留结果说明并给出重新读取的入口。 */
  const reread = async (number: number, text: string) => {
    setFailure(null)
    setHandled({ number, stale: false, text })
    const { status, trail } = pageRef.current
    const loaded = await load(status, trail)
    if (loaded.kind === 'failed') setHandled({ number, stale: true, text })
  }

  const { next, status, tasks, trail } = page
  const here = trail.at(-1) ?? FIRST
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
            hasPrevious={trail.length > 1}
            offset={here.offset}
            onNext={() => {
              if (next === null) return
              const offset = here.offset === null ? null : here.offset + tasks.length
              void go(status, [...trail, { cursor: next, offset }])
            }}
            onPrevious={() => void go(status, trail.slice(0, -1))}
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
            void go(picked, [FIRST])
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
