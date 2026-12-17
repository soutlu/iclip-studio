/** 需求单一版交付的状态：待验收只给需求单待验收的那一版，其余三种是这一版的结论。 */
export type DeliveryStatus = 'pending' | 'accepted' | 'changes_requested' | 'withdrawn'

/**
 * 一版的状态：有结论取结论；没有结论时，是待验收的那一版才算待验收，否则没有状态（为 null）。
 */
export const deliveryStatusOf = (
  outcome: Exclude<DeliveryStatus, 'pending'> | null,
  pending: boolean,
): DeliveryStatus | null => outcome ?? (pending ? 'pending' : null)
