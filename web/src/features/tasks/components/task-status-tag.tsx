import { Tag } from '@/shared/ui/tag'
import { TASK_STATUS_LABELS } from '../task-labels'
import type { TaskStatus } from '../tasks.api'

// 绿色只留给「生成」，状态只用中性与琥珀区分；已交付在等下单人验收，已验收、已撤回已结束，
// 三者都不用制作人再动手，同为淡色
const STATUS_VARIANT = {
  draft: 'soft',
  submitted: 'running',
  producing: 'solid',
  delivered: 'soft',
  accepted: 'soft',
  withdrawn: 'soft',
} as const satisfies Record<TaskStatus, 'soft' | 'running' | 'solid'>

export function TaskStatusTag({ status }: { status: TaskStatus }) {
  return <Tag variant={STATUS_VARIANT[status]}>{TASK_STATUS_LABELS[status]}</Tag>
}
