import { Tag } from '@/shared/ui/tag'
import type { DeliveryStatus } from './delivery-status'

const LABELS = {
  pending: '待验收',
  accepted: '已验收',
  changes_requested: '有修改意见',
  withdrawn: '已撤回',
} satisfies Record<DeliveryStatus, string>

// 绿色只留给「生成」：等人处理的待验收用琥珀，其余已有结论的同为淡色，与需求单的状态标签一致
const VARIANT = {
  pending: 'running',
  accepted: 'soft',
  changes_requested: 'soft',
  withdrawn: 'soft',
} as const satisfies Record<DeliveryStatus, 'soft' | 'running'>

/** 一版交付的状态标签。 */
export function DeliveryStatusTag({ status }: { status: DeliveryStatus }) {
  return (
    <Tag className="shrink-0" variant={VARIANT[status]}>
      {LABELS[status]}
    </Tag>
  )
}
