import { useState } from 'react'
import { z } from 'zod'
import { TASK_STAGE_LABELS } from '@/features/tasks/task-labels'
import { Icon } from '@/shared/icons'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { IconButton } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { useCardRuntime } from '../shared/card-runtime-context'
import { CardHeader, CardNotice, CardShell, CardSurface } from '../shared/card-frame'
import { Pager } from '../shared/pager'
import { RESOLVED_TEXT } from '../shared/task-format'
import { callCardTool } from '../shared/tool-calls'
import { type CardSource, type ToolArgs, useCard } from '../shared/use-card'
import { type ShownPage, usePagedView } from '../shared/use-paged-view'
import { type TaskListView, taskListViewSchema } from '../shared/views'
import { TaskListHead, TaskListRow } from './task-list-row'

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
  status: z.enum(STATUS_FILTERS).optional(),
  query: z.string().nullable().optional(),
  cursor: z.string().nullable().optional(),
  limit: z.int().optional(),
})

/** 查询条件：筛选与搜索词；搜索词去掉首尾空白，为 null 不搜索。 */
type Conditions = { status: StatusFilter; query: string | null }

/** 出卡调用的查询条件、游标与每页条数；没有或对不上时按全部、不搜索、第一页。 */
const inputOf = (input: ToolArgs | undefined) => {
  const parsed = listInput.safeParse(input ?? {})
  const { cursor = null, limit, query, status = 'all' } = parsed.success ? parsed.data : {}
  // 同后端：全是空白等于不搜索
  const term = query?.trim() ?? ''
  const conditions: Conditions = { query: term === '' ? null : term, status }
  return { conditions, cursor, limit }
}

/** 查一页的参数：每页条数沿用出卡那次调用的，没给就用视图工具的默认值。 */
const listArgs = (
  { query, status }: Conditions,
  cursor: string | null,
  limit: number | undefined,
) => ({
  status,
  ...(query === null ? {} : { query }),
  ...(cursor === null ? {} : { cursor }),
  ...(limit === undefined ? {} : { limit }),
})

const SOURCE: CardSource<TaskListView> = {
  name: 'video-tasks-task-list',
  schema: taskListViewSchema,
  viewArgs: (_structured, input) => {
    const { conditions, cursor, limit } = inputOf(input)
    return listArgs(conditions, cursor, limit)
  },
  viewTool: 'app_list_video_tasks_view',
}

/** 卡片上正在看的一页：查询条件是筛选与搜索词。 */
type Page = ShownPage<Conditions, TaskListView>

/**
 * 需求查询卡：按六种状态筛选已提交的需求单，标题旁翻页，行内展开详情与验收。
 * 出卡调用带了游标时，照视图给的位置显示范围，也能往前翻；带了搜索词时写在标题里，可以清空。
 */
export function TaskListCard() {
  const card = useCard(SOURCE)
  const { conditions, cursor, limit } = inputOf(card.input)
  return (
    <CardShell card={card} title="我的需求">
      {(view) => <TaskListBoard initial={{ cursor, query: conditions, view }} limit={limit} />}
    </CardShell>
  )
}

/** 刚在卡片上处理过的单：一句结果说明；处理后重新读取列表失败时 `stale` 为真。 */
type Handled = { number: number; text: string; stale: boolean }

function TaskListBoard({ initial, limit }: { initial: Page; limit: number | undefined }) {
  const { app } = useCardRuntime()
  const { load, loading, page, reload } = usePagedView({
    fetchPage: (conditions: Conditions, cursor: string | null) =>
      callCardTool(
        app,
        'app_list_video_tasks_view',
        listArgs(conditions, cursor, limit),
        taskListViewSchema,
      ),
    initial,
    sizeOf: (view) => view.tasks.length,
  })
  const [failure, setFailure] = useState<string | null>(null)
  const [handled, setHandled] = useState<Handled | null>(null)
  const [expanded, setExpanded] = useState<number | null>(null)

  /**
   * 切换筛选、翻页或清空搜索：成功后收起展开的行，失败时显示那句话、查询条件不变；上一次处理的结果说明不再
   * 留着。
   */
  const go = async (conditions: Conditions, cursor: string | null) => {
    setFailure(null)
    setHandled(null)
    const loaded = await load(conditions, cursor)
    if (loaded.kind === 'done') setExpanded(null)
    if (loaded.kind === 'failed') setFailure(loaded.message)
  }

  /**
   * 验收或提修改意见成功后按当前筛选与当前页重新读取，已不在本页的展开行收起；读取失败时保留结果说明并给出
   * 重新读取的入口。
   */
  const reread = async (number: number, text: string) => {
    setFailure(null)
    setHandled({ number, stale: false, text })
    const loaded = await reload()
    if (loaded.kind === 'failed') setHandled({ number, stale: true, text })
    if (loaded.kind === 'done') {
      const shown = loaded.page.view.tasks
      setExpanded((open) => (shown.some((task) => task.number === open) ? open : null))
    }
  }

  const { query, status } = page.query
  const { next_cursor: next, offset, previous_cursor: previous, tasks } = page.view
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
              if (next !== null) void go(page.query, next)
            }}
            onPrevious={() => void go(page.query, previous)}
          />
        }
        title={
          query === null ? (
            '我的需求'
          ) : (
            <>
              <span className="shrink-0 whitespace-nowrap">我的需求</span>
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
              disabled={loading}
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
            const picked = STATUS_FILTERS.find((each) => each === value)
            if (picked === undefined || loading) return
            void go({ query, status: picked }, null)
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
