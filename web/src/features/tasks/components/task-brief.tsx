import { PublicationDataLine, PublicationStatusLine, type Publication } from '@/shared/publications'
import { DELIVERY_TYPE_LABELS, PRODUCTION_METHOD_LABELS, TASK_COUNTRIES } from '../task-labels'
import type { Task } from '../tasks.api'
import { TaskDescription } from './task-brief-parts'
import { TaskVersionHistory } from './task-version-history'

type TaskBriefProps = {
  task: Task
  /** 验收通过那一版的发布记录：已发布时在描述旁写数据，其余写状态。 */
  publication: Publication | undefined
  /** 左边是交付视频时描述矮一些，给素材让位置。 */
  compact: boolean
}

/** 面板里的需求描述，下面依次是列表上收起的几列、发布状态、返工过的各版。 */
export function TaskBrief({ compact, publication, task }: TaskBriefProps) {
  const published = publication?.status === 'published' ? publication : undefined
  return (
    <div className="task-panel-brief flex flex-col gap-3.5" data-part="brief">
      <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-3">
        <TaskDescription compact={compact} text={task.description} />
        {published === undefined ? null : <PublicationDataLine publication={published} />}
      </div>
      <HiddenColumns task={task} />
      {publication === undefined || published !== undefined ? null : (
        <PublicationStatusLine publication={publication} withAccount />
      )}
      <TaskVersionHistory
        deliveries={task.deliveries.map((each) => ({ ...each, producer: each.producer.name }))}
        producer={task.producer?.name ?? null}
      />
    </div>
  )
}

/** 列表因为窄而收起的几列，展开后补在这里；哪几项出现由样式按列表的宽度定。 */
function HiddenColumns({ task }: { task: Task }) {
  const cts = [...new Set(task.products.flatMap(({ ct }) => (ct === null ? [] : [ct.code])))]
  const delivery = [
    DELIVERY_TYPE_LABELS[task.deliveryType],
    PRODUCTION_METHOD_LABELS[task.productionMethod],
    ...(task.durationSeconds === null ? [] : [`${task.durationSeconds} 秒`]),
  ]
  const platform = [task.platform, TASK_COUNTRIES[task.country] ?? task.country].filter(
    (each) => each !== null,
  )
  const requester = [task.creator.name, ...task.creator.departments]
  const items = [
    { key: 'requester', label: '提交人', text: requester.join(' · ') },
    { key: 'platform', label: '平台与地区', text: platform.join(' · ') },
    { key: 'ct', label: 'CT', text: cts.join('、') },
    { key: 'delivery', label: '交付内容', text: delivery.join(' · ') },
  ].filter(({ text }) => text !== '')
  return (
    <ul className="task-panel-meta flex-wrap gap-x-5 gap-y-1.5 text-ui text-on-surface-variant">
      {items.map(({ key, label, text }) => (
        <li data-meta={key} key={key} title={label}>
          {text}
        </li>
      ))}
    </ul>
  )
}
