import { useState, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { formatLocalDate } from '@/shared/lib/date-range'
import { cn } from '@/shared/lib/utils'
import { UserAvatar } from '@/shared/ui/user-avatar'
import { monthDayLabel, shortDateLabel } from '../task-dates'
import { PRODUCTION_METHOD_LABELS, TASK_EVENT_LABELS } from '../task-labels'
import type { Task, TaskUser } from '../tasks.api'
import { TaskDeliveryVideos } from './task-delivery-videos'

type StepState = 'done' | 'current' | 'todo'

// 期望交付日已过而单还没交付，提示逾期（与列表一致）
const OPEN_STATUSES: ReadonlySet<Task['status']> = new Set(['submitted', 'producing'])

/** 「处理进度」页签：三步进度（草稿、已撤回只有一句说明）、制作人等三项、交付物、交付链接、处理记录。 */
export function TaskProgress({ task }: { task: Task }) {
  const [today] = useState(() => formatLocalDate(new Date()))
  const overdue = task.deadline !== null && task.deadline < today && OPEN_STATUSES.has(task.status)
  return (
    <div className="flex flex-col gap-6 pt-6">
      {task.status === 'draft' ? (
        <p className="text-body-sm text-on-surface-variant">草稿尚未提交，制作团队暂不可见。</p>
      ) : task.status === 'withdrawn' ? (
        <p className="text-body-sm text-on-surface-variant">
          {task.withdrawnAt === null
            ? '已撤回。'
            : `已于 ${monthDayLabel(task.withdrawnAt)} 撤回。`}
        </p>
      ) : (
        <TaskSteps task={task} />
      )}

      <dl className="grid rounded-lg bg-surface-container-low px-4 py-1 sm:grid-cols-3 sm:px-0 sm:py-3">
        <Fact label="制作人">
          {task.producer === null ? (
            <span className="text-on-surface-muted">待分配</span>
          ) : (
            <Person user={task.producer} />
          )}
        </Fact>
        <Fact label="制作方式">{PRODUCTION_METHOD_LABELS[task.productionMethod]}</Fact>
        <Fact label="期望交付">
          {task.deadline === null ? (
            <span className="text-on-surface-muted">未填写</span>
          ) : (
            <span className={cn('tabular-nums', overdue && 'text-warning')}>
              {monthDayLabel(task.deadline)}
              {overdue ? <span className="ml-1.5 text-label">逾期</span> : null}
            </span>
          )}
        </Fact>
      </dl>

      {task.status === 'delivered' && task.deliveryVideos.length > 0 ? (
        <TaskDeliveryVideos taskId={task.id} videos={task.deliveryVideos} />
      ) : null}

      {task.status === 'delivered' && task.deliveryUrl !== null ? (
        <p className="flex min-w-0 items-center gap-3 text-body">
          <span className="shrink-0 text-on-surface-muted">交付链接</span>
          <a
            className="inline-flex min-w-0 items-center gap-1 rounded-xs text-on-surface underline decoration-hairline underline-offset-4 ui-focus hover:decoration-on-surface"
            href={task.deliveryUrl}
            rel="noreferrer"
            target="_blank"
          >
            <span className="truncate">{task.deliveryUrl}</span>
            <Icon
              className="shrink-0 text-on-surface-variant"
              decorative
              name="external"
              size="sm"
            />
          </a>
        </p>
      ) : null}

      <ul aria-label="处理记录" className="flex flex-col border-t border-hairline pt-3">
        {task.events.map((event) => (
          <li
            className="grid grid-cols-[auto_minmax(0,7rem)_minmax(0,1fr)_auto] items-center gap-3 py-2 text-body"
            key={event.kind}
          >
            <UserAvatar
              avatarUrl={event.user.avatarUrl ?? ''}
              className="size-6 text-caption"
              name={event.user.name}
            />
            <span className="truncate font-medium" title={event.user.name}>
              {event.user.name}
            </span>
            <span className="truncate text-on-surface-variant">
              {TASK_EVENT_LABELS[event.kind]}
            </span>
            <time className="text-label text-on-surface-muted tabular-nums" dateTime={event.at}>
              {monthDayLabel(event.at)}
            </time>
          </li>
        ))}
      </ul>
    </div>
  )
}

function TaskSteps({ task }: { task: Task }) {
  const steps: { label: string; at: string | null; state: StepState }[] = [
    { at: task.submittedAt, label: '已提交', state: task.submittedAt === null ? 'todo' : 'done' },
    {
      at: task.claimedAt,
      label: '进行中',
      state:
        task.status === 'producing' ? 'current' : task.status === 'delivered' ? 'done' : 'todo',
    },
    { at: task.deliveredAt, label: '已交付', state: task.status === 'delivered' ? 'done' : 'todo' },
  ]
  return (
    <ol aria-label="进度" className="grid grid-cols-3">
      {steps.map((step, index) => {
        const next = steps[index + 1]
        return (
          <li
            aria-current={step.state === 'current' ? 'step' : undefined}
            className="flex min-w-0 flex-col items-center gap-1.5"
            key={step.label}
          >
            <span className="flex w-full items-center">
              <Connector hidden={index === 0} state={step.state} />
              <StepMarker state={step.state} />
              <Connector hidden={next === undefined} state={next?.state ?? 'todo'} />
            </span>
            <span
              className={cn(
                'text-body-sm',
                step.state === 'todo' ? 'text-on-surface-faint' : 'text-on-surface',
                step.state === 'current' && 'font-semibold',
              )}
            >
              {step.label}
            </span>
            <time
              className="h-4 text-label text-on-surface-muted tabular-nums"
              dateTime={step.at ?? undefined}
            >
              {step.at === null || step.state === 'todo' ? '' : shortDateLabel(step.at)}
            </time>
          </li>
        )
      })}
    </ol>
  )
}

// 两步之间的线按右边那一步着色：已完成用完成色，进行中用墨色，未到用细线色
function Connector({ hidden, state }: { hidden: boolean; state: StepState }) {
  return (
    <span
      aria-hidden
      className={cn(
        'h-0.5 flex-1',
        hidden
          ? 'invisible'
          : state === 'done'
            ? 'bg-primary'
            : state === 'current'
              ? 'bg-on-surface'
              : 'bg-hairline',
      )}
    />
  )
}

function StepMarker({ state }: { state: StepState }) {
  if (state === 'done') {
    return (
      <span className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-on-primary">
        <Icon label="已完成" name="check" size="xs" />
      </span>
    )
  }
  if (state === 'current') {
    return (
      <span className="grid size-5 shrink-0 place-items-center rounded-full border-2 border-on-surface">
        <span className="size-2 rounded-full bg-on-surface" />
      </span>
    )
  }
  return <span className="size-5 shrink-0 rounded-full border border-outline-variant" />
}

function Fact({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3 py-2.5 not-last:border-b not-last:border-hairline sm:flex-col sm:justify-center sm:gap-1 sm:px-3 sm:py-0 sm:not-last:border-r sm:not-last:border-b-0">
      <dt className="shrink-0 text-label text-on-surface-muted">{label}</dt>
      <dd className="flex min-w-0 items-center text-body font-semibold text-on-surface">
        {children}
      </dd>
    </div>
  )
}

/** 头像、姓名与部门名；部门没有就不写。 */
function Person({ user }: { user: TaskUser }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <UserAvatar
        avatarUrl={user.avatarUrl ?? ''}
        className="size-5 text-caption"
        name={user.name}
      />
      <span className="truncate">{user.name}</span>
      {user.departments.length > 0 ? (
        <span className="truncate text-label font-normal text-on-surface-muted">
          {user.departments.join(' · ')}
        </span>
      ) : null}
    </span>
  )
}
