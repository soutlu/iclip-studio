import type { ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import type { PickedTask, RefusedPick } from '../task-selection-text'
import { TaskCover } from './task-cover'

// 最多叠这么多张封面，其余写「+n」
const PILE_MAX = 6

/** 操作条左侧的两行字；`noteClassName` 给第二行。 */
export function BarText({
  note,
  noteClassName,
  title,
}: {
  title: ReactNode
  note: string
  noteClassName?: string
}) {
  return (
    <p className="flex min-w-0 flex-col pr-3 tabular-nums">
      <span className="truncate text-body font-semibold">{title}</span>
      {note === '' ? null : (
        <span className={cn('truncate text-label text-on-surface-muted', noteClassName)}>
          {note}
        </span>
      )}
    </p>
  )
}

/** 叠放的封面；`refused` 里的变灰、带锁，从一叠里挪开一点。 */
export function CoverPile({
  refused = [],
  tasks,
}: {
  tasks: readonly PickedTask[]
  refused?: readonly RefusedPick[]
}) {
  if (tasks.length === 0) return null
  return (
    <span aria-hidden className="flex shrink-0 items-center @max-xl/tasks:hidden">
      {tasks.slice(0, PILE_MAX).map((task) => {
        const out = refused.some((each) => each.task.id === task.id)
        return (
          <span
            className={cn(
              'relative rounded-md bg-surface-container-lowest ring-2 ring-surface-container-lowest not-first:-ml-3',
              out && 'layer-local-1 mx-2 not-first:ml-2',
            )}
            data-cover={task.id}
            key={task.id}
          >
            <TaskCover
              className={cn('size-10', out && 'opacity-40 grayscale')}
              url={task.coverUrl}
            />
            {out ? (
              <span className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-action-neutral text-on-action-neutral ring-2 ring-surface-container-lowest">
                <Icon decorative name="locked" size="xs" />
              </span>
            ) : null}
          </span>
        )
      })}
      {tasks.length > PILE_MAX ? (
        <span className="ml-2 text-label text-on-surface-muted tabular-nums">
          +{tasks.length - PILE_MAX}
        </span>
      ) : null}
    </span>
  )
}
