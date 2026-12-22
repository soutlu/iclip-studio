import { momentShortLabel } from '../task-dates'
import { versionLabel } from '../task-labels'
import { taskNameOf, type Task, type TaskDelivery } from '../tasks.api'
import { DeliveryThumb } from './task-delivery-videos'
import { TaskCover } from './task-cover'

/**
 * 弹窗里说明「对哪一张单、哪一版」的一行：封面、名称，下面是 `#编号 · 第 N 版 · 制作人 · 交付时刻`。
 * 不涉及某一版（`delivery` 为 null）时是需求单的封面、名称与编号。
 */
export function TaskDialogContext({
  delivery,
  task,
}: {
  task: Task
  delivery: TaskDelivery | null
}) {
  const name = taskNameOf(task)
  const meta =
    delivery === null
      ? [`#${task.number}`]
      : [
          `#${task.number}`,
          versionLabel(delivery.version),
          delivery.producer.name,
          momentShortLabel(delivery.deliveredAt),
        ]
  return (
    <div aria-label="对象" className="flex min-w-0 items-center gap-3" role="group">
      {delivery === null ? (
        <TaskCover url={task.products[0]?.coverUrl ?? null} />
      ) : (
        <DeliveryThumb
          className="w-20"
          placeholder={delivery.video === null ? 'link' : 'video'}
          url={delivery.video?.url ?? null}
        />
      )}
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="truncate text-body font-medium text-on-surface" title={name}>
          {name}
        </p>
        <p className="truncate text-label text-on-surface-muted tabular-nums">{meta.join(' · ')}</p>
      </div>
    </div>
  )
}
