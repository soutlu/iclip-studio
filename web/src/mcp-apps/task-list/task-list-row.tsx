import { useState } from 'react'
import { cn } from '@/shared/lib/utils'
import { useCardRuntime } from '../shared/card-runtime-context'
import { CardNotice } from '../shared/card-frame'
import type { Resolution } from '../shared/delivery-actions'
import { StageTag } from '../shared/stage-tag'
import { TaskDetail } from '../shared/task-detail'
import { briefLine, countryLabel, deadlineLabel, taskNameOf } from '../shared/task-format'
import { ExpandableRow, RowHead, StackCell, TitleCell } from '../shared/task-rows'
import { callCardTool } from '../shared/tool-calls'
import { type TaskDetailView, type TaskRow, taskDetailViewSchema } from '../shared/views'

// 列头与各行共用的列：窄时是 需求 | 状态与期望交付（上下叠放）| 展开标记；中等宽度加上投放，状态与期望交付分成两列；
// 宽时再加交付内容与制作人
const COLUMNS =
  'grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 @2xl:gap-x-4 @2xl:grid-cols-[minmax(0,1fr)_6rem_4.5rem_5.5rem_1rem] @4xl:grid-cols-[minmax(0,1fr)_6rem_6rem_4.5rem_4.5rem_5.5rem_1rem]'

const WIDE_ONLY = 'hidden @4xl:flex'
const MID_UP = 'hidden @2xl:flex'

/** 列头；窄时各行收成两行，不显示列头。 */
export function TaskListHead() {
  return (
    <RowHead columns={COLUMNS}>
      <span>需求</span>
      <span className={WIDE_ONLY}>交付内容</span>
      <span>投放</span>
      <span className={WIDE_ONLY}>制作人</span>
      <span>状态</span>
      <span>期望交付</span>
    </RowHead>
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
  return (
    <ExpandableRow
      cells={
        <>
          <TitleCell
            covers={row.cover_urls}
            name={name}
            number={row.number}
            products={row.products}
          />
          <StackCell className={WIDE_ONLY} main={row.delivery_type} sub={briefLine(row)} />
          <StackCell className={MID_UP} main={row.platform} sub={countryLabel(row.country)} />
          <span className={cn(WIDE_ONLY, 'min-w-0')}>
            <span className="truncate">{row.producer ?? '—'}</span>
          </span>
          <span className="flex flex-col items-end gap-1 @2xl:contents">
            <span className="flex">
              <StageTag label={row.stage_label} stage={row.stage} />
            </span>
            <span className="text-label whitespace-nowrap text-on-surface-variant tabular-nums @2xl:text-body @2xl:text-on-surface">
              {row.deadline === null ? '—' : deadlineLabel(row.deadline)}
            </span>
          </span>
        </>
      }
      columns={COLUMNS}
      expanded={expanded}
      onToggle={() => {
        onToggle()
        if (!expanded) void open()
      }}
    >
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
    </ExpandableRow>
  )
}
