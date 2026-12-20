import { TaskStatusTag } from '@/features/tasks/components/task-status-tag'
import { CardShell, CardSurface } from '../shared/card-frame'
import { countryLabel, durationLabel } from '../shared/task-format'
import { TaskDetailBody } from '../shared/task-detail'
import { numberIn } from '../shared/tool-args'
import { type CardSource, useCard } from '../shared/use-card'
import { type TaskDetailView, taskDetailViewSchema } from '../shared/views'

const SOURCE: CardSource<TaskDetailView> = {
  name: 'video-tasks-task-review',
  schema: taskDetailViewSchema,
  viewArgs: (structured, input) => ({ number: numberIn(structured) ?? numberIn(input) }),
  viewTool: 'app_get_task_view',
}

/** 需求详情及验收反馈卡：一张需求单的状态、交付各版与验收，以及下单内容。 */
export function TaskReviewCard() {
  const card = useCard(SOURCE)
  return (
    <CardShell card={card} title="需求详情">
      {(view) => (
        <CardSurface label="需求详情">
          <header className="flex flex-col gap-1.5 border-b border-hairline px-4 py-3.5 @lg:px-5">
            <div className="flex min-w-0 items-start justify-between gap-3">
              <h1 className="min-w-0 text-title font-semibold wrap-anywhere">
                {view.title ?? `#${view.number}`}
              </h1>
              <span className="shrink-0 pt-0.5">
                <TaskStatusTag stage={view.stage} />
              </span>
            </div>
            <p className="text-label text-on-surface-muted tabular-nums">{summaryOf(view)}</p>
          </header>
          <div className="px-4 py-4 @lg:px-5">
            <TaskDetailBody
              onRefreshed={(next) => card.setState({ kind: 'ready', view: next })}
              view={view}
            />
          </div>
        </CardSurface>
      )}
    </CardShell>
  )
}

/** 头部概要：编号、制作方式与交付类型、时长、国家、平台、制作人，没有的项跳过。 */
const summaryOf = (view: TaskDetailView): string =>
  [
    `#${view.number}`,
    `${view.production_method} ${view.delivery_type}`,
    durationLabel(view.duration_seconds),
    countryLabel(view.country),
    view.platform,
    view.producer === null ? null : `制作人 ${view.producer}`,
  ]
    .filter((part) => part !== null)
    .join(' · ')
