import { useId, type ReactNode, type Ref } from 'react'
import { TaskCover } from '@/features/tasks/components/task-cover'
import {
  MissingText,
  PlatformMark,
  TaskDue,
  TaskNameText,
} from '@/features/tasks/components/task-line-parts'
import { TASK_COUNTRIES } from '@/features/tasks/task-labels'
import { taskNameLinesOf } from '@/features/tasks/task-name'
import { Icon } from '@/shared/icons'
import { useBusinessToday } from '@/shared/lib/date-time'
import { cn } from '@/shared/lib/utils'
import type { TaskRow } from './views'
import '@/features/tasks/components/task-row.css'
import './card-rows.css'

/**
 * 卡片里的一张列表：列头与各行共用一套列。`moment` 是倒数第二列的列头（状态或创建时间）；`lead` 为假时没有行首的
 * 勾选列。
 */
export function CardTable({
  busy = false,
  children,
  label,
  lead,
  listRef,
  moment,
  subject,
}: {
  label: string
  subject: string
  moment: string
  lead: boolean
  busy?: boolean
  listRef?: Ref<HTMLUListElement>
  children: ReactNode
}) {
  return (
    <div aria-busy={busy} className="card-table" data-lead={lead ? undefined : 'none'}>
      <div aria-hidden className="card-head text-label text-on-surface-muted">
        {lead ? <span /> : null}
        <span>{subject}</span>
        <span>业务线</span>
        <span>投放</span>
        <span>{moment}</span>
        <span>期望交付</span>
      </div>
      <ul aria-label={label} className="card-rows" ref={listRef}>
        {children}
      </ul>
    </div>
  )
}

type CardRowProps = {
  number: number
  /** 整行按钮的读屏名字。 */
  label: string
  /** 行首的勾选圆点或锁。 */
  lead: ReactNode
  /** 行上的各格，见 `TaskLineCells`。 */
  cells: ReactNode
  picked?: boolean
  expanded: boolean
  /** 正在读取要展开的内容。 */
  opening?: boolean
  onToggle: () => void
  /** 展开时行下面的面板。 */
  panel: ReactNode
}

/** 一行：整行铺着展开 / 收起的按钮，展开后与下面的面板合成一张浮起的卡。 */
export function CardRow({
  cells,
  expanded,
  label,
  lead,
  number,
  onToggle,
  opening = false,
  panel,
  picked = false,
}: CardRowProps) {
  const panelId = useId()
  return (
    <li
      className="task-item"
      data-open={expanded ? '' : undefined}
      data-picked={picked ? '' : undefined}
      data-task={number}
    >
      <div className="task-line">
        <button
          aria-busy={opening || undefined}
          aria-controls={expanded ? panelId : undefined}
          aria-expanded={expanded}
          aria-label={label}
          className="absolute inset-0 cursor-pointer rounded-[inherit] ui-focus-row ui-focus"
          onClick={onToggle}
          type="button"
        />
        <span className="card-lead">{lead}</span>
        {cells}
        <Icon
          className={cn(
            'task-chevron pointer-events-none relative text-on-surface-muted transition-transform duration-(--dur-l) ease-(--ease)',
            expanded && 'rotate-180 text-on-surface',
            opening && 'animate-spin',
          )}
          decorative
          name={opening ? 'loading' : 'expand'}
          size="md"
        />
      </div>
      {expanded ? (
        <>
          <div data-part="panel" id={panelId}>
            <div>{panel}</div>
          </div>
          <div aria-hidden className="task-ground" data-part="ground" />
        </>
      ) : null}
    </li>
  )
}

/** 行首的勾选圆点。 */
export function RowCheck({
  checked,
  disabled = false,
  number,
  onChange,
}: {
  number: number
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <button
      aria-checked={checked}
      aria-label={`选择 #${number}`}
      className="task-check ui-focus"
      disabled={disabled}
      onClick={() => onChange(!checked)}
      role="checkbox"
      type="button"
    >
      <Icon decorative name="check" size="xs" />
    </button>
  )
}

type TaskLineCellsProps = {
  task: Pick<
    TaskRow,
    'business_line' | 'country' | 'deadline' | 'number' | 'platform' | 'status' | 'title'
  > & {
    /** 第一款的款号与品牌；没有标题时名称由它们拼出来。 */
    style_no: string
    brand: string | null
    cover_url: string | null
  }
  /** 倒数第二格：状态或创建时间，每项一行。 */
  moment: ReactNode
  /** 名称下面补的一行。 */
  note?: ReactNode
}

/** 行上的各格：封面与名称、业务线、投放、状态或创建时间、期望交付。 */
export function TaskLineCells({ moment, note, task }: TaskLineCellsProps) {
  const today = useBusinessToday()
  const lines = taskNameLinesOf({ ...task, brandName: task.brand, styleNo: task.style_no })
  return (
    <>
      <div className="task-cell task-cell-name flex items-center gap-3">
        <span data-part="cover">
          <TaskCover url={task.cover_url} />
        </span>
        <span
          className="flex min-w-0 flex-col"
          title={task.title ?? [lines.lead, lines.main, ...lines.rest].filter(Boolean).join('_')}
        >
          <TaskNameText lines={lines} />
          {note}
        </span>
      </div>
      <div className="task-cell task-cell-business text-body font-semibold">
        {task.business_line ?? <MissingText />}
      </div>
      <div className="task-cell task-cell-platform flex items-center gap-1.5 text-body">
        <PlatformMark platform={task.platform} />
        <span className="truncate">{TASK_COUNTRIES[task.country] ?? task.country}</span>
      </div>
      <div className="task-cell task-cell-moment flex flex-col gap-0.5">{moment}</div>
      <div className="task-cell task-cell-due">
        <TaskDue deadline={task.deadline} status={task.status} today={today} />
      </div>
    </>
  )
}
