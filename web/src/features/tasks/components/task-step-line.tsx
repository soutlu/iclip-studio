import { cn } from '@/shared/lib/utils'
import { momentShortLabel } from '../task-dates'
import type { TaskStep } from '../task-steps'

/** 横着的时间轴：每一步写名称、日期与时刻、是谁；窄时时刻换到日期下面。 */
export function TaskStepLine({ steps }: { steps: readonly TaskStep[] }) {
  return (
    <ol
      aria-label="进度"
      className="task-steps task-panel-steps pt-1.5 text-label text-on-surface-muted"
      data-part="steps"
    >
      {steps.map(({ at, by, label, state }) => {
        const [day, clock] = at === null ? [] : momentShortLabel(at).split(' ')
        return (
          <li
            aria-current={state === 'next' ? 'step' : undefined}
            className="task-step"
            data-state={state}
            key={label}
          >
            <span
              className={cn(
                'block text-ui',
                state === 'done' && 'font-medium text-on-surface',
                state === 'next' && 'text-on-surface',
              )}
            >
              {label}
            </span>
            {at === null ? null : (
              <time className="block tabular-nums" dateTime={at}>
                {day}
                <span className="task-step-clock"> {clock}</span>
              </time>
            )}
            {by === null ? null : (
              <span
                className="task-step-name block truncate pr-2 text-on-surface-variant"
                title={by}
              >
                {by}
              </span>
            )}
          </li>
        )
      })}
    </ol>
  )
}
