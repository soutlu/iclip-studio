import { CardTable, TaskLineCells } from '../shared/card-row'
import { CardShell, CardSurface } from '../shared/card-frame'
import { StageMoment } from '../shared/stage-moment'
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

/** 需求详情及验收反馈卡：一张需求单，上面一行与列表里的相同，下面是展开的内容。 */
export function TaskReviewCard() {
  const card = useCard(SOURCE)
  return (
    <CardShell card={card} title="需求详情">
      {(view) => {
        const [first] = view.products
        return (
          <CardSurface label="需求详情">
            <CardTable label="需求单" lead={false} moment="状态" subject="需求">
              <li>
                <div className="task-line">
                  <TaskLineCells
                    moment={
                      <StageMoment
                        latestVersion={view.deliveries.at(-1)?.version ?? null}
                        stage={view.stage}
                        status={view.status}
                      />
                    }
                    task={{
                      ...view,
                      brand: first?.brand ?? null,
                      cover_url: first?.image_urls[0] ?? null,
                      style_no: first?.style_no ?? '',
                    }}
                  />
                </div>
              </li>
            </CardTable>
            <TaskDetail
              onRefreshed={(next) => card.setState({ kind: 'ready', view: next })}
              view={view}
            />
          </CardSurface>
        )
      }}
    </CardShell>
  )
}
