import { useState } from 'react'
import { TaskStatusTag } from '@/features/tasks/components/task-status-tag'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { useCardRuntime } from '../shared/card-runtime-context'
import { CardNotice } from '../shared/card-frame'
import type { Resolution } from '../shared/delivery-actions'
import { TaskDetail } from '../shared/task-detail'
import {
  countryLabel,
  deadlineLabel,
  durationLabel,
  taskIdLine,
  taskNameOf,
} from '../shared/task-format'
import { CoverStack, TaskName } from '../shared/task-name'
import { callCardTool } from '../shared/tool-calls'
import { type TaskDetailView, type TaskRow, taskDetailViewSchema } from '../shared/views'

// 列头与各行共用的列：窄时是 需求 | 状态与期望交付（上下叠放）| 展开标记；中等宽度加上投放，状态与期望交付分成两列；
// 宽时再加交付内容与制作人
const COLUMNS =
  'grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 px-4 @lg:px-5 @2xl:gap-x-4 @2xl:grid-cols-[minmax(0,1fr)_6rem_4.5rem_5.5rem_1rem] @4xl:grid-cols-[minmax(0,1fr)_6rem_6rem_4.5rem_4.5rem_5.5rem_1rem]'

const WIDE_ONLY = 'hidden @4xl:flex'
const MID_UP = 'hidden @2xl:flex'

/** 列头；窄时各行收成两行，不显示列头。 */
export function TaskListHead() {
  return (
    <div
      aria-hidden
      className={cn(
        COLUMNS,
        'hidden border-b border-hairline py-2 text-label text-on-surface-muted @2xl:grid',
      )}
    >
      <span>需求</span>
      <span className={WIDE_ONLY}>交付内容</span>
      <span>投放</span>
      <span className={WIDE_ONLY}>制作人</span>
      <span>状态</span>
      <span>期望交付</span>
      <span />
    </div>
  )
}

type Detail =
  | { kind: 'loading' }
  | { kind: 'ready'; view: TaskDetailView }
  | { kind: 'failed'; message: string }

type TaskListRowProps = {
  row: TaskRow
  expanded: boolean
  onToggle: () => void
  /** 在展开的详情里验收或提修改意见成功之后。 */
  onResolved: (resolution: Resolution) => void
}

/**
 * 一行需求单：封面、名称与「N 款」，下一行编号、品牌与 CT；随宽度依次加上投放、交付内容与制作人，后面是状态与期望交付日。
 * 点开时才取这张单的详情，在行下原位展开（详情不再重复行上已有的封面、名称与状态）。
 */
export function TaskListRow({ expanded, onResolved, onToggle, row }: TaskListRowProps) {
  const { app } = useCardRuntime()
  const [detail, setDetail] = useState<Detail>({ kind: 'loading' })

  const open = async () => {
    setDetail({ kind: 'loading' })
    const loaded = await callCardTool(
      app,
      'app_get_video_task_view',
      { number: row.number },
      taskDetailViewSchema,
    )
    setDetail(
      loaded.ok
        ? { kind: 'ready', view: loaded.data }
        : { kind: 'failed', message: loaded.message },
    )
  }

  const name = taskNameOf(row.latest_delivery_file_name, row.title, row.number)
  const brief = [row.production_method, durationLabel(row.duration_seconds)]
  return (
    <li
      className={cn(
        'border-b border-hairline last:border-b-0',
        expanded && 'bg-surface-container-low',
      )}
    >
      <button
        aria-expanded={expanded}
        className={cn(
          COLUMNS,
          'w-full ui-state cursor-pointer ui-focus-row py-3 text-left ui-focus',
        )}
        onClick={() => {
          onToggle()
          if (!expanded) void open()
        }}
        type="button"
      >
        <span className="flex min-w-0 items-center gap-3">
          <CoverStack dense name={name} urls={row.cover_urls} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <TaskName heading={false} name={name} styles={row.products.length} />
            <span className="truncate text-label text-on-surface-muted tabular-nums">
              {taskIdLine(row.number, row.products)}
            </span>
          </span>
        </span>
        <span className={cn(WIDE_ONLY, 'min-w-0 flex-col gap-0.5')}>
          <span className="truncate">{row.delivery_type}</span>
          <span className="truncate text-label text-on-surface-muted tabular-nums">
            {brief.filter((part) => part !== null).join(' · ')}
          </span>
        </span>
        <span className={cn(MID_UP, 'min-w-0 flex-col gap-0.5')}>
          {row.platform === null ? null : <span className="truncate">{row.platform}</span>}
          <span className="truncate text-label text-on-surface-muted">
            {countryLabel(row.country)}
          </span>
        </span>
        <span className={cn(WIDE_ONLY, 'min-w-0')}>
          <span className="truncate">{row.producer ?? '—'}</span>
        </span>
        <span className="flex flex-col items-end gap-1 @2xl:contents">
          <span className="flex">
            <TaskStatusTag label={row.stage_label} stage={row.stage} />
          </span>
          <span className="text-label whitespace-nowrap text-on-surface-variant tabular-nums @2xl:text-body @2xl:text-on-surface">
            {row.deadline === null ? '—' : deadlineLabel(row.deadline)}
          </span>
        </span>
        <Icon
          className={cn('shrink-0 text-on-surface-variant ui-motion-s', expanded && 'rotate-180')}
          decorative
          name="expand"
          size="sm"
        />
      </button>
      {expanded ? (
        // 展开区是浅灰底，里面的浅色块换一档底色（见 BLOCK_SURFACE）
        <div className="border-t border-hairline" data-sunken>
          {detail.kind === 'loading' ? (
            <CardNotice tone="pending">正在读取…</CardNotice>
          ) : detail.kind === 'failed' ? (
            <CardNotice tone="error">{detail.message}</CardNotice>
          ) : (
            <TaskDetail
              embedded
              onRefreshed={(view) => setDetail({ kind: 'ready', view })}
              onResolved={onResolved}
              view={detail.view}
            />
          )}
        </div>
      ) : null}
    </li>
  )
}
