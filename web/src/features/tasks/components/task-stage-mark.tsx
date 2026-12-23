import { cn } from '@/shared/lib/utils'
import { TASK_STAGE_LABELS } from '../task-labels'
import type { TaskStage } from '../tasks.api'

// 圆形进度填到百分之几；0 是虚线空圈，不在表里的没有图标
const PROGRESS: Partial<Record<TaskStage, number>> = {
  submitted: 0,
  claimed: 25,
  producing: 50,
  changes_requested: 50,
  delivery_withdrawn: 50,
  delivered: 75,
}
// 等人动手的状态用琥珀
const WAITING: ReadonlySet<TaskStage> = new Set([
  'submitted',
  'changes_requested',
  'delivery_withdrawn',
])
const DONE_PATHS: Partial<Record<TaskStage, string>> = {
  accepted: 'M5 8.3l2.1 2.1L11 6.2',
  published: 'M5.8 10.2 10.2 5.8M6.6 5.8h3.6v3.6',
}

/** 列表里的需求单状态：图标加文字。 */
export function TaskStageMark({ stage }: { stage: TaskStage }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-2 text-body whitespace-nowrap',
        DONE_PATHS[stage] === undefined && stage !== 'draft' && 'font-medium',
        WAITING.has(stage) && 'text-warning',
      )}
    >
      <TaskStageIcon className="size-4" stage={stage} />
      {TASK_STAGE_LABELS[stage]}
    </span>
  )
}

/** 状态的圆形进度图标，完成后是实心的勾（已验收）或箭头（已发布）；草稿没有图标。大小由 `className` 给。 */
export function TaskStageIcon({ className, stage }: { stage: TaskStage; className: string }) {
  const done = DONE_PATHS[stage]
  const progress = PROGRESS[stage]
  if (done !== undefined) {
    return (
      <svg
        aria-hidden
        className={cn('shrink-0 text-primary', className)}
        fill="none"
        viewBox="0 0 16 16"
      >
        <circle cx="8" cy="8" fill="currentColor" r="7.25" />
        <path
          className="stroke-surface-container-lowest"
          d={done}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.5"
        />
      </svg>
    )
  }
  if (progress === undefined) return null
  return (
    <svg aria-hidden className={cn('shrink-0', className)} fill="none" viewBox="0 0 16 16">
      <circle
        cx="8"
        cy="8"
        r="6.5"
        stroke="currentColor"
        strokeDasharray={progress === 0 ? '2.8 2.305' : undefined}
        strokeWidth="1.5"
      />
      {progress === 0 ? null : (
        <circle
          cx="8"
          cy="8"
          pathLength="100"
          r="2"
          stroke="currentColor"
          strokeDasharray={`${progress} 100`}
          strokeWidth="4"
          transform="rotate(-90 8 8)"
        />
      )}
    </svg>
  )
}
