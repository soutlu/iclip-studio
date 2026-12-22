import type { Approval, Item, ToolCall, Turn } from '@soutlu/cue-sdk'

export type ApprovalCall = ToolCall & { approval: Approval }

const isApprovalCall = (item: Item): item is ApprovalCall =>
  item.type === 'tool_call' && item.approval !== undefined

/** 正在等审批的那一步里所有要审批的调用，含已经决定的。 */
export const approvalBatch = (turns: readonly Turn[]): ApprovalCall[] => {
  const calls = turns.at(-1)?.items.filter(isApprovalCall) ?? []
  const waiting = new Set(
    calls.flatMap((call) => (call.approval.state === 'pending' ? [call.step_index] : [])),
  )
  return calls.filter((call) => waiting.has(call.step_index))
}
