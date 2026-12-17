import { useState, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { imageThumbnailUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { UserAvatar } from '@/shared/ui/user-avatar'
import {
  DELIVERY_TYPE_LABELS,
  PRODUCTION_METHOD_LABELS,
  TASK_COUNTRIES,
  TASK_STAGE_LABELS,
} from '../task-labels'
import { taskNameOf, type Task } from '../tasks.api'
import { TASK_COLUMN_SHOWN, TASK_COLUMNS_CLASS } from './task-columns'
import { TaskStatusTag } from './task-status-tag'

// 窄时没有表头：需求占两行，状态与期望交付在右侧上下叠放，箭头在最右
const NARROW_PLACE = {
  task: 'row-span-2 @2xl:row-span-1',
  stage:
    'col-start-2 row-start-1 justify-self-end @2xl:col-start-auto @2xl:row-start-auto @2xl:justify-self-start',
  due: 'col-start-2 row-start-2 @2xl:col-start-auto @2xl:row-start-auto',
  action:
    'col-start-3 row-span-2 row-start-1 @2xl:col-start-auto @2xl:row-span-1 @2xl:row-start-auto',
} as const

const MINOR_CLASS = 'truncate text-label text-on-surface-muted tabular-nums'
const STACK_CLASS = 'min-w-0 flex-col justify-center gap-0.5'

// 期望交付日已过而单还没交付，提示逾期
const OPEN_STATUSES: ReadonlySet<Task['status']> = new Set(['submitted', 'producing'])

/** 行的无障碍名称里的单名：有标题时是「#编号 标题」，草稿只有「#编号」。 */
const rowNameOf = (task: Task) =>
  task.title === null ? `#${task.number}` : `#${task.number} ${task.title}`

/** 各款的 CT 去重，保持出现的先后。 */
const ctsOf = (task: Task) => [
  ...new Map(task.products.flatMap(({ ct }) => (ct === null ? [] : [[ct.code, ct.name]]))),
]

type TaskRowProps = {
  task: Task
  /** 当前用户；当前处理人是自己时写「我」。 */
  meId: string | undefined
  today: string
  onOpen: (taskId: string) => void
}

export function TaskRow({ task, meId, today, onOpen }: TaskRowProps) {
  const [first] = task.products
  const cts = ctsOf(task)
  const overdue = task.deadline !== null && task.deadline < today && OPEN_STATUSES.has(task.status)
  const styleNo = first?.styleNo ?? ''
  const style = task.products.length > 1 ? `${styleNo} 等 ${task.products.length} 款` : styleNo
  const spec = [
    PRODUCTION_METHOD_LABELS[task.productionMethod],
    task.durationSeconds === null ? null : `${task.durationSeconds} 秒`,
  ].filter((part) => part !== null)
  const name = taskNameOf(task)

  return (
    <li>
      <button
        aria-label={`${rowNameOf(task)} ${TASK_STAGE_LABELS[task.stage]}`}
        className={cn(
          'grid w-full ui-state cursor-pointer items-center gap-y-1 rounded-md px-2 py-3 text-left text-on-surface ui-focus @2xl:px-3',
          TASK_COLUMNS_CLASS,
        )}
        onClick={() => onOpen(task.id)}
        type="button"
      >
        <span className={cn('flex min-w-0 items-center gap-3', NARROW_PLACE.task)}>
          <TaskCover key={first?.coverUrl ?? 'none'} url={first?.coverUrl ?? null} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <Hint label={name}>
              <span className="truncate text-body font-medium">{name}</span>
            </Hint>
            <span className={cn(MINOR_CLASS, 'flex gap-1.5')}>
              {style === '' ? null : <span className="min-w-0 truncate">{style}</span>}
              {style === '' ? null : <span aria-hidden>·</span>}
              <span className="shrink-0">#{task.number}</span>
              {cts.length === 0 ? null : (
                <span className="flex shrink-0 gap-1.5 @5xl:hidden">
                  <span aria-hidden>·</span>
                  {cts.map(([code]) => code).join('、')}
                </span>
              )}
            </span>
          </span>
        </span>

        <span className={cn(TASK_COLUMN_SHOWN.ct, STACK_CLASS, 'text-body')}>
          {cts.length === 0 ? (
            <span className="text-on-surface-faint">—</span>
          ) : (
            cts.map(([code, ctName]) => (
              <Hint key={code} label={ctName}>
                <span className="truncate">{code}</span>
              </Hint>
            ))
          )}
        </span>

        <span className={cn(TASK_COLUMN_SHOWN.platform, STACK_CLASS)}>
          {task.platform === null ? null : (
            <span className="truncate text-body">{task.platform}</span>
          )}
          <span className={MINOR_CLASS}>{TASK_COUNTRIES[task.country] ?? task.country}</span>
        </span>

        <span className={cn(TASK_COLUMN_SHOWN.delivery, STACK_CLASS)}>
          <span className="truncate text-body">{DELIVERY_TYPE_LABELS[task.deliveryType]}</span>
          <span className={MINOR_CLASS}>{spec.join(' · ')}</span>
        </span>

        <span className={cn('flex', NARROW_PLACE.stage)}>
          <TaskStatusTag stage={task.stage} />
        </span>

        <span className={cn(TASK_COLUMN_SHOWN.handler, 'min-w-0 items-center gap-2')}>
          <HandlerCell handler={task.handler} meId={meId} />
        </span>

        <TaskDue deadline={task.deadline} overdue={overdue} />

        <span
          className={cn('grid place-items-center text-on-surface-variant', NARROW_PLACE.action)}
        >
          <Icon decorative name="expand" size="sm" />
        </span>
      </button>
    </li>
  )
}

/** 悬停给全文；行本身是按钮，提示挂在文字上，不另加可聚焦的东西。 */
function Hint({ label, children }: { label: string; children: ReactNode }) {
  return (
    <TooltipRoot>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent className="wrap-anywhere">{label}</TooltipContent>
    </TooltipRoot>
  )
}

function HandlerCell({ handler, meId }: { handler: Task['handler']; meId: string | undefined }) {
  if (handler === null) return <span className="text-body text-on-surface-faint">—</span>
  return (
    <>
      <UserAvatar
        avatarUrl={handler.avatarUrl ?? ''}
        className="size-6 text-caption"
        name={handler.name}
      />
      <span className="truncate text-body">{handler.id === meId ? '我' : handler.name}</span>
    </>
  )
}

function TaskDue({ deadline, overdue }: { deadline: string | null; overdue: boolean }) {
  const place = cn('justify-self-end @2xl:justify-self-start', NARROW_PLACE.due)
  if (deadline === null) {
    return <span className={cn(place, 'text-body text-on-surface-faint')}>—</span>
  }
  const [year, month, day] = deadline.split('-')
  return (
    <span
      className={cn(
        place,
        'flex flex-col items-end text-body tabular-nums @2xl:items-start',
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
    <span className="relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-md bg-surface-container-low after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:inset-ring after:inset-ring-hairline">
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
