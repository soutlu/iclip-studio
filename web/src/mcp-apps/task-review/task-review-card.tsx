import { CardShell, CardSurface } from '../shared/card-frame'
import { TaskDetail } from '../shared/task-detail'
import { numberIn } from '../shared/tool-args'
import { type CardSource, useCard } from '../shared/use-card'
import { type TaskDetailView, taskDetailViewSchema } from '../shared/views'

const SOURCE: CardSource<TaskDetailView> = {
  name: 'video-tasks-task-review',
  schema: taskDetailViewSchema,
  viewArgs: (structured, input) => ({ number: numberIn(structured) ?? numberIn(input) }),
  viewTool: 'app_get_video_task_view',
}

/** 需求详情及验收反馈卡：一张需求单的交付各版与验收，以及下单内容。 */
export function TaskReviewCard() {
  const card = useCard(SOURCE)
  return (
    <CardShell card={card} title="需求详情">
      {(view) => (
        <CardSurface label="需求详情">
          <TaskDetail
            onRefreshed={(next) => card.setState({ kind: 'ready', view: next })}
            view={view}
          />
        </CardSurface>
      )}
    </CardShell>
  )
}
