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

type StageVariant = (typeof STAGE_VARIANT)[TaskStage]

/**
 * 需求单状态的标签；只有粗状态（`status`）时直接传它，取值是 `stage` 的子集。颜色按 `stage`，给了 `variant` 时用它
 * （MCP 卡片面向下单人，个别状态换色）；`label` 给了就显示它（MCP 卡片用视图里后端给的说法），不给用全站的说法。
 */
export function TaskStatusTag({
  label,
  stage,
  variant,
}: {
  label?: string
  stage: TaskStage
  variant?: StageVariant
}) {
  return <Tag variant={variant ?? STAGE_VARIANT[stage]}>{label ?? TASK_STAGE_LABELS[stage]}</Tag>
}
