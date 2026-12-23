import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { momentShortLabel } from '../task-dates'
import { TASK_STAGE_LABELS, versionLabel } from '../task-labels'
import type { TaskDelivery } from '../tasks.api'
import { TaskStageIcon } from './task-stage-mark'

type HistoryVersion = Pick<
  TaskDelivery,
  'deliveredAt' | 'feedback' | 'outcome' | 'resolvedAt' | 'version'
> & { producer: string }

type TaskVersionHistoryProps = {
  /** 按版本号升序。 */
  deliveries: readonly HistoryVersion[]
  /** 现在的制作人，时间轴上写着；有一版是别人交付的，各版才写出交付人。 */
  producer: string | null
}

const ENDINGS = {
  accepted: '验收',
  changes_requested: '提出意见',
  withdrawn: '撤回',
} satisfies Record<NonNullable<TaskDelivery['outcome']>, string>

/**
 * 返工过的单的各版交付，新的在前：每版写修改意见的原文或状态，以及交付、提意见（或撤回、验收）的时刻。
 * 没有一版被提过意见或撤回时不显示。
 */
export function TaskVersionHistory({ deliveries, producer }: TaskVersionHistoryProps) {
  const reworked = deliveries.some(
    ({ outcome }) => outcome === 'changes_requested' || outcome === 'withdrawn',
  )
  if (!reworked) return null
  const named = deliveries.some((each) => each.producer !== producer)
  return (
    <div className="@container/history max-w-6xl rounded-md bg-surface-container-low px-3.5 py-2.5 text-ui">
      <ol
        aria-label="各版交付"
        className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2.5 @min-[560px]/history:grid-cols-[auto_minmax(0,1fr)_fit-content(240px)_auto]"
      >
        {deliveries.toReversed().map((delivery) => (
          <li
            className="col-span-full grid grid-cols-subgrid items-baseline gap-y-0.5"
            key={delivery.version}
          >
            <b
              className={cn(
                'tabular-nums',
                delivery.outcome === 'withdrawn'
                  ? 'font-medium text-on-surface-muted'
                  : 'font-semibold text-on-surface',
              )}
            >
              {versionLabel(delivery.version)}
            </b>
            <VersionResult delivery={delivery} />
            <VersionTimes delivery={delivery} named={named} />
          </li>
        ))}
      </ol>
    </div>
  )
}

function VersionResult({ delivery }: { delivery: HistoryVersion }) {
  const { feedback, outcome, producer, version } = delivery
  if (outcome === 'changes_requested') {
    return (
      <p
        aria-label={`${versionLabel(version)}的修改意见`}
        className="min-w-0 text-pretty wrap-anywhere whitespace-pre-wrap text-on-surface"
        role="note"
      >
        {feedback}
      </p>
    )
  }
  const withdrawn = outcome === 'withdrawn'
  return (
    <p
      className={cn(
        'flex min-w-0 items-baseline gap-1.5',
        withdrawn ? 'text-on-surface-muted' : 'text-on-surface',
      )}
    >
      {withdrawn ? (
        <Icon className="shrink-0 self-center" decorative name="undo" size="sm" />
      ) : (
        <TaskStageIcon
          className="size-(--icon-sm) self-center"
          stage={outcome === 'accepted' ? 'accepted' : 'delivered'}
        />
      )}
      <span className="min-w-0 wrap-anywhere">
        {withdrawn
          ? `${producer}撤回了这次交付`
          : outcome === 'accepted'
            ? '验收通过'
            : TASK_STAGE_LABELS.delivered}
      </span>
    </p>
  )
}

/** 宽时两个时刻各占一列、各版上下对齐，窄时一起写在内容下面；同一天的第二个时刻不写日期。 */
function VersionTimes({ delivery, named }: { delivery: HistoryVersion; named: boolean }) {
  const { deliveredAt, outcome, producer, resolvedAt } = delivery
  const delivered = momentShortLabel(deliveredAt)
  const [day] = delivered.split(' ')
  const resolved = resolvedAt === null ? '' : momentShortLabel(resolvedAt)
  const [resolvedDay, resolvedClock] = resolved.split(' ')
  return (
    <p className="col-start-2 flex flex-wrap gap-x-3 text-label text-on-surface-muted tabular-nums @min-[560px]/history:contents">
      <span className="min-w-0 wrap-anywhere @min-[560px]/history:ml-5">
        <time dateTime={deliveredAt}>{delivered}</time>
        {named && outcome !== 'withdrawn' ? ` ${producer} 交付` : ' 交付'}
      </span>
      {outcome === null || resolvedAt === null ? null : (
        <span className="whitespace-nowrap">
          <time dateTime={resolvedAt}>{resolvedDay === day ? resolvedClock : resolved}</time>
          {` ${ENDINGS[outcome]}`}
        </span>
      )}
    </p>
  )
}
