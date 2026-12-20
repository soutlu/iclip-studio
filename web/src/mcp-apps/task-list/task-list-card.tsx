import { useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { useCardRuntime } from '../shared/card-runtime-context'
import { CardHeader, CardNotice, CardShell, CardSurface } from '../shared/card-frame'
import { callCardTool } from '../shared/tool-calls'
import { type CardSource, type ToolArgs, useCard } from '../shared/use-card'
import { type TaskListView, type TaskRow, taskListViewSchema } from '../shared/views'
import { TaskListRow } from './task-list-row'

const STATUS_FILTERS = [
  'all',
  'submitted',
  'producing',
  'delivered',
  'accepted',
  'withdrawn',
] as const
type StatusFilter = (typeof STATUS_FILTERS)[number]

// 卡片上常驻的四段；待认领、已撤回只能由模型查，选中时四段都不亮
const SEGMENTS = [
  { label: '全部', value: 'all' },
  { label: '已交付', value: 'delivered' },
  { label: '进行中', value: 'producing' },
  { label: '已验收', value: 'accepted' },
] as const satisfies readonly { label: string; value: StatusFilter }[]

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

const SOURCE: CardSource<TaskListView> = {
  name: 'video-tasks-task-list',
  schema: taskListViewSchema,
  viewArgs: (_structured, input) => {
    const { cursor, limit, status } = inputOf(input)
    return {
      status: status ?? 'all',
      ...(cursor == null ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    }
  },
  viewTool: 'app_list_video_tasks_view',
}

/** 需求查询卡：按四种状态筛选已提交的需求单，行内展开详情与验收。 */
export function TaskListCard() {
  const card = useCard(SOURCE)
  return (
    <CardShell card={card} title="需求单">
      {(view) => <TaskListBoard initial={view} status={inputOf(card.input).status ?? 'all'} />}
    </CardShell>
  )
}

type Loading = null | 'filter' | 'more'

function TaskListBoard({ initial, status }: { initial: TaskListView; status: StatusFilter }) {
  const { app } = useCardRuntime()
  const [filter, setFilter] = useState<StatusFilter>(status)
  const [rows, setRows] = useState(initial.tasks)
  const [cursor, setCursor] = useState(initial.next_cursor)
  const [loading, setLoading] = useState<Loading>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<number | null>(null)
  // 连着切换筛选时只认最后一次查询的结果
  const latestRef = useRef(0)

  /** 按筛选查一页；成功后筛选项、列表与游标一起更新，失败时都保持上一次成功的样子。 */
  const load = async (next: StatusFilter, from: string | null) => {
    const request = ++latestRef.current
    setLoading(from === null ? 'filter' : 'more')
    setFailure(null)
    const result = await callCardTool(
      app,
      'app_list_video_tasks_view',
      { status: next, ...(from === null ? {} : { cursor: from }) },
      taskListViewSchema,
    )
    if (request !== latestRef.current) return
    setLoading(null)
    if (!result.ok) {
      setFailure(result.message)
      return
    }
    setRows((current) => (from === null ? result.data.tasks : [...current, ...result.data.tasks]))
    setCursor(result.data.next_cursor)
    if (from === null) {
      setFilter(next)
      setExpanded(null)
    }
  }

  const replaceRow = (number: number, patch: Partial<TaskRow>) =>
    setRows((current) => current.map((row) => (row.number === number ? { ...row, ...patch } : row)))

  const segment = SEGMENTS.some((each) => each.value === filter) ? filter : ''
  return (
    <CardSurface label="需求单">
      <CardHeader
        title={
          <>
            需求单
            <span className="text-label font-normal text-on-surface-muted">{initial.account}</span>
          </>
        }
      >
        <ChipGroup
          aria-label="按状态筛选"
          onValueChange={(value) => {
            const picked = SEGMENTS.find((each) => each.value === value)
            if (picked === undefined) return
            void load(picked.value, null)
          }}
          type="single"
          value={segment}
          variant="segmented"
        >
          {SEGMENTS.map((each) => (
            <FilterChip key={each.value} value={each.value} variant="segmented">
              {each.label}
            </FilterChip>
          ))}
        </ChipGroup>
      </CardHeader>
      <div
        aria-busy={loading === 'filter'}
        className={loading === 'filter' ? 'opacity-60' : undefined}
      >
        {failure === null ? null : <InlineAlert className="px-4 pt-3 @lg:px-5" message={failure} />}
        {rows.length === 0 && loading === null ? (
          <CardNotice>没有符合条件的需求单</CardNotice>
        ) : (
          <ul aria-label="需求单列表" className="flex flex-col">
            {rows.map((row) => (
              <TaskListRow
                expanded={expanded === row.number}
                key={row.number}
                onRowChange={(patch) => replaceRow(row.number, patch)}
                onToggle={() => setExpanded((open) => (open === row.number ? null : row.number))}
                row={row}
              />
            ))}
          </ul>
        )}
        {cursor === null ? null : (
          <div className="flex justify-center border-t border-hairline px-4 py-3">
            <Button
              disabled={loading !== null}
              loading={loading === 'more'}
              onClick={() => void load(filter, cursor)}
              size="md"
              variant="ghost"
            >
              加载更多
            </Button>
          </div>
        )}
      </div>
    </CardSurface>
  )
}
