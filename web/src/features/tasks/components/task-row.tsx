import { useState } from 'react'
import { Icon } from '@/shared/icons'
import { imageThumbnailUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { UserAvatar } from '@/shared/ui/user-avatar'
import {
  DELIVERY_TYPE_LABELS,
  PRODUCTION_METHOD_LABELS,
  TASK_COUNTRIES,
  TASK_STATUS_LABELS,
} from '../task-labels'
import type { Task, TaskUser } from '../tasks.api'
import { TaskStatusTag } from './task-status-tag'

/**
 * 窄时三列（封面、款号与编号、状态与期望交付日），宽时六列；列宽跟着列表容器（`@container`）变，
 * 不跟窗口，侧栏展开收起都成立。
 */
export const TASK_COLUMNS_CLASS =
  '@3xl:grid-cols-[minmax(0,1fr)_148px_148px_80px_128px_64px] @3xl:gap-x-5'

const ROW_CLASS = cn(
  'grid w-full grid-cols-[48px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-3 text-left @3xl:py-3.5',
  TASK_COLUMNS_CLASS,
)
const CELL_CLASS = 'hidden min-w-0 items-center gap-2 @3xl:flex'
// 平台与国家、交付类型与规格各占一格：主项定宽、超出截断，次项从同一条竖线起排，各行上下对齐
const PAIR_CLASS = 'hidden min-w-0 items-baseline gap-x-3 @3xl:grid'
const MINOR_CLASS = 'truncate text-label text-on-surface-muted tabular-nums'

// 期望交付日已过而单还没交付，提示逾期
const OPEN_STATUSES: ReadonlySet<Task['status']> = new Set(['submitted', 'producing'])

const rowNameOf = (task: Task) =>
  task.title === null ? `#${task.number}` : `#${task.number} ${task.title}`

type TaskRowProps = {
  task: Task
  /** 人员一列写谁：别人提的单看下单人，自己提的单看制作人。 */
  person: 'creator' | 'producer'
  today: string
  onOpen: (taskId: string) => void
}

export function TaskRow({ task, person, today, onOpen }: TaskRowProps) {
  const [first] = task.products
  const ctName = first?.ct?.name
  const name = rowNameOf(task)
  const overdue = task.deadline !== null && task.deadline < today && OPEN_STATUSES.has(task.status)
  const spec = [
    PRODUCTION_METHOD_LABELS[task.productionMethod],
    task.durationSeconds === null ? null : `${task.durationSeconds} 秒`,
  ].filter((part) => part !== null)

  return (
    <li>
      <button
        aria-label={`${name} ${TASK_STATUS_LABELS[task.status]}`}
        className={cn(
          ROW_CLASS,
          'ui-state cursor-pointer rounded-md px-2 text-on-surface ui-focus @3xl:px-3',
        )}
        onClick={() => onOpen(task.id)}
        title={name}
        type="button"
      >
        <span className="contents @3xl:flex @3xl:min-w-0 @3xl:items-center @3xl:gap-4">
          <TaskCover key={first?.coverUrl ?? 'none'} url={first?.coverUrl ?? null} />
          <span className="row-span-2 flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-title font-semibold">{first?.styleNo}</span>
            <span className={cn(MINOR_CLASS, 'flex gap-2')}>
              <span className="shrink-0">#{task.number}</span>
              {ctName === undefined ? null : (
                <span className="min-w-0 truncate" title={ctName}>
                  {ctName}
                </span>
              )}
              {task.products.length > 1 ? (
                <span className="shrink-0">共 {task.products.length} 款</span>
              ) : null}
            </span>
          </span>
        </span>

        <span className={cn(PAIR_CLASS, 'grid-cols-[72px_minmax(0,1fr)]')}>
          <span className="truncate text-body" title={task.platform ?? undefined}>
            {task.platform ?? '—'}
          </span>
          <span className={MINOR_CLASS} title={TASK_COUNTRIES[task.country]}>
            {task.country}
          </span>
        </span>

        <span className={cn(PAIR_CLASS, 'grid-cols-[64px_minmax(0,1fr)]')}>
          <span className="truncate text-body" title={DELIVERY_TYPE_LABELS[task.deliveryType]}>
            {DELIVERY_TYPE_LABELS[task.deliveryType]}
          </span>
          <span className={MINOR_CLASS} title={spec.join(' · ')}>
            {spec.join(' · ')}
          </span>
        </span>

        <span className="justify-self-end @3xl:justify-self-start">
          <TaskStatusTag status={task.status} />
        </span>

        <span className={CELL_CLASS}>
          <PersonCell user={person === 'creator' ? task.creator : task.producer} />
        </span>

        <TaskDue deadline={task.deadline} overdue={overdue} />
      </button>
    </li>
  )
}

function PersonCell({ user }: { user: TaskUser | null }) {
  if (user === null) return <span className="text-body text-on-surface-faint">—</span>
  return (
    <>
      <UserAvatar
        avatarUrl={user.avatarUrl ?? ''}
        className="size-6 text-caption"
        name={user.name}
      />
      <span className="truncate text-body" title={user.name}>
        {user.name}
      </span>
    </>
  )
}

function TaskDue({ deadline, overdue }: { deadline: string | null; overdue: boolean }) {
  if (deadline === null) {
    return <span className="justify-self-end text-body text-on-surface-faint">—</span>
  }
  const [year, month, day] = deadline.split('-')
  return (
    <span
      className={cn(
        'flex flex-col items-end justify-self-end text-body tabular-nums',
        overdue && 'text-warning',
      )}
      title={`期望交付 ${year} 年 ${Number(month)} 月 ${Number(day)} 日`}
    >
      <time dateTime={deadline}>
        {month}/{day}
      </time>
      {overdue ? <span className="text-label">逾期</span> : null}
    </span>
  )
}

function TaskCover({ url }: { url: string | null }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="relative row-span-2 grid size-12 shrink-0 place-items-center overflow-hidden rounded-md bg-surface-container-low after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:inset-ring after:inset-ring-hairline @3xl:size-16">
      {url === null || failed ? (
        <Icon className="text-outline-variant" decorative name="image" size="lg" />
      ) : (
        <img
          alt=""
          className="size-full object-cover"
          decoding="async"
          loading="lazy"
          onError={() => setFailed(true)}
          src={imageThumbnailUrl(url, 'resize,s_160/format,webp')}
        />
      )}
    </span>
  )
}
