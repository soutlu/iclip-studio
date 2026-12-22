import type { ComponentProps } from 'react'
import { TaskStatusTag } from '@/features/tasks/components/task-status-tag'

type Stage = ComponentProps<typeof TaskStatusTag>['stage']

/**
 * 卡片上需求单的状态标签：文字与颜色同网页端，只有待验收（`delivered`）换成琥珀：卡片面向下单人，待验收是在等
 * 下单人动手，与待认领同一种颜色；网页端面向制作人，这一档仍是淡色。
 */
export function StageTag({ stage }: { stage: Stage }) {
  return stage === 'delivered' ? (
    <TaskStatusTag stage={stage} variant="running" />
  ) : (
    <TaskStatusTag stage={stage} />
  )
}
