import { PublicationDataLine, PublicationStatusLine, type Publication } from '@/shared/publications'
import { momentShortLabel } from '../task-dates'
import { DELIVERY_TYPE_LABELS, PRODUCTION_METHOD_LABELS, TASK_COUNTRIES } from '../task-labels'
import { taskCtTextOf, type Task } from '../tasks.api'
import { TaskDescription } from './task-brief-parts'
import { TaskVersionHistory } from './task-version-history'

type TaskBriefProps = {
  task: Task
  /** 验收通过那一版的发布记录：已发布时在描述旁写数据，其余写状态。 */
  publication: Publication | undefined
  /** 左边是交付视频时描述矮一些，给素材让位置。 */
  compact: boolean
}

/** 面板里的需求描述，下面依次是列表的行上不写的几项、发布状态、返工过的各版。 */
export function TaskBrief({ compact, publication, task }: TaskBriefProps) {
  const published = publication?.status === 'published' ? publication : undefined
  return (
    <div className="task-panel-brief flex flex-col gap-3.5" data-part="brief">
      <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-3">
        <TaskDescription compact={compact} text={task.description} />
        {published === undefined ? null : <PublicationDataLine publication={published} />}
      </div>
      <TaskMeta task={task} />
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

/**
 * 列表的行上不写的几项：提交人的部门、交付内容、草稿最近保存的时刻；列表因为窄而收起的几列也补在这里，这几项
 * 由样式按列表的宽度决定出不出现。
 */
function TaskMeta({ task }: { task: Task }) {
  const delivery = [
    DELIVERY_TYPE_LABELS[task.deliveryType],
    PRODUCTION_METHOD_LABELS[task.productionMethod],
    ...(task.durationSeconds === null ? [] : [`${task.durationSeconds} 秒`]),
  ]
  const platform = [task.platform, TASK_COUNTRIES[task.country] ?? task.country].filter(
    (each) => each !== null,
  )
  const { departments, name } = task.creator
  const ct = taskCtTextOf(task)
  const saved = task.status === 'draft' ? `${momentShortLabel(task.updatedAt)} 保存` : ''
  // `column` 是列表上对应的列，那一列在行上时这里不出现
  const items = [
    {
      column: departments.length === 0 ? 'requester' : undefined,
      label: '提交人',
      text: [name, ...departments].join(' · '),
    },
    { column: 'platform', label: '平台与地区', text: platform.join(' · ') },
    // 有几个 CT 时列表上可能写不下
    { column: ct.includes('、') ? undefined : 'ct', label: 'CT', text: ct },
    { column: undefined, label: '交付内容', text: delivery.join(' · ') },
    { column: undefined, label: '最近保存', text: saved },
  ].filter(({ text }) => text !== '')
  return (
    <ul className="task-panel-meta flex flex-wrap gap-x-5 gap-y-1.5 text-ui text-on-surface-variant">
      {items.map(({ column, label, text }) => (
        <li data-column={column} key={label} title={label}>
          {text}
        </li>
      ))}
    </ul>
  )
}
