import { Tag } from '@/shared/ui/tag'
import { TASK_STATUS_LABELS } from '../task-labels'
import type { TaskStatus } from '../tasks.api'

// 绿色只留给「生成」，状态只用中性、琥珀与警示色区分
const STATUS_VARIANT = {
  draft: 'soft',
  submitted: 'running',
  producing: 'solid',
  delivered: 'soft',
  withdrawn: 'error',
} as const satisfies Record<TaskStatus, 'soft' | 'running' | 'solid' | 'error'>

export function TaskStatusTag({ status }: { status: TaskStatus }) {
  return <Tag variant={STATUS_VARIANT[status]}>{TASK_STATUS_LABELS[status]}</Tag>
}
