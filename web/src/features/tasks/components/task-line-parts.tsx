import { Fragment } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { platformIconOf } from '../platform-icons'
import { daysUntil } from '../task-dates'
import type { TaskNameLines } from '../task-name'
import type { Task } from '../tasks.api'

// 离期望交付日不到这么多天时用琥珀提醒
const DUE_SOON_DAYS = 3
// 期望交付日已过而单还没交付，提示逾期
const OPEN_STATUSES: ReadonlySet<Task['status']> = new Set(['submitted', 'producing'])

/** 需求单名称的两行，见 `taskNameLinesOf`。 */
export function TaskNameText({ lines: { lead, main, rest } }: { lines: TaskNameLines }) {
  return (
    <>
      {lead === '' ? null : (
        <span className="truncate text-label text-on-surface-variant">{lead}</span>
      )}
      <span className="line-clamp-2 text-body wrap-anywhere">
        <span className="font-semibold">{main}</span>
        {rest.map((part) => (
          <Fragment key={part}>
            _<wbr />
            {part}
          </Fragment>
        ))}
      </span>
    </>
  )
}

export function MissingText() {
  return <span className="text-label font-normal text-on-surface-faint">未填</span>
}

/** 投放平台的图标，没选平台时不显示。 */
export function PlatformMark({ platform }: { platform: string | null }) {
  if (platform === null) return null
  return (
    <span className="shrink-0" title={platform}>
      <Icon label={platform} name={platformIconOf(platform)} size="md" />
    </span>
  )
}

/** 期望交付日与还剩几天；三天之内和逾期用琥珀。 */
export function TaskDue({
  deadline,
  status,
  today,
}: Pick<Task, 'deadline' | 'status'> & { today: string }) {
  if (deadline === null) return <MissingText />
  const [year, month, day] = deadline.split('-')
  const days = daysUntil(deadline, today)
  const finished = status === 'accepted'
  const overdue = days < 0 && OPEN_STATUSES.has(status)
  const note = finished
    ? '已完成'
    : days > 0
      ? `${days} 天后`
      : days === 0
        ? '今天'
        : overdue
          ? '逾期'
          : null
  const soon = !finished && (overdue || (days >= 0 && days <= DUE_SOON_DAYS))
  return (
    <span
      className={cn('flex flex-col gap-0.5 tabular-nums', soon && 'text-warning')}
      title={`期望交付 ${year} 年 ${Number(month)} 月 ${Number(day)} 日`}
    >
      <time className="text-body" dateTime={deadline}>
        {month}/{day}
      </time>
      {note === null ? null : (
        <span className={cn('text-label', !soon && 'text-on-surface-muted')}>{note}</span>
      )}
    </span>
  )
}
