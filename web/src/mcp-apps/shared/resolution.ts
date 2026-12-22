/** 对待验收那一版做的处理：验收通过、提修改意见。 */
export type Resolution = 'accept' | 'changes'

export const RESOLVED_TEXT = {
  accept: '已验收通过',
  changes: '修改意见已提交',
} as const satisfies Record<Resolution, string>

export const resolvedTextOf = (number: number, resolution: Resolution): string =>
  `#${number} ${RESOLVED_TEXT[resolution]}`
