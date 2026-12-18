import { Tag } from '@/shared/ui/tag'
import { TASK_STAGE_LABELS } from '../task-labels'
import type { TaskStage } from '../tasks.api'

// 绿色只留给「生成」，状态只用中性与琥珀区分：待认领、待修改、待重交在等人动手，用琥珀；进行中用实底；
// 其余不用制作人再动手，同为淡色
const STAGE_VARIANT = {
  draft: 'soft',
  submitted: 'running',
  producing: 'solid',
  changes_requested: 'running',
  delivery_withdrawn: 'running',
  delivered: 'soft',
  accepted: 'soft',
  published: 'soft',
  withdrawn: 'soft',
} as const satisfies Record<TaskStage, 'soft' | 'running' | 'solid'>

/** 需求单状态的标签；只有粗状态（`status`）时直接传它，取值是 `stage` 的子集。 */
export function TaskStatusTag({ stage }: { stage: TaskStage }) {
  return <Tag variant={STAGE_VARIANT[stage]}>{TASK_STAGE_LABELS[stage]}</Tag>
}
