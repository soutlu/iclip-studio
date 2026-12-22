import type { BatchAction } from './components/use-task-selection'

/** 操作条里的一张单：`styleNo` 是第一款的款号，`claimedBy` 是认领了还没开始制作的人。 */
export type PickedTask = {
  id: string
  number: number
  styleNo: string
  coverUrl: string | null
  claimedBy: string | null
}

/** 整批被拒时处理不了的一张：`started` 是它已经开始制作，其余情况看 `message`。 */
export type RefusedPick = { task: PickedTask; started: boolean; message: string }

const VERBS = { delete: '删除', withdraw: '撤回' } satisfies Record<BatchAction, string>

export const actionVerbOf = (action: BatchAction): string => VERBS[action]

/** 「王越、周宁已认领」：这批里已有人认领的，写出是谁。 */
export const claimedNoteOf = (tasks: readonly PickedTask[]): string => {
  const names = new Set(tasks.flatMap(({ claimedBy }) => (claimedBy === null ? [] : [claimedBy])))
  return names.size === 0 ? '' : `${[...names].join('、')}已认领`
}

const MB = 1024 * 1024

/** 几个视频一共多大，如「208 MB」「1.2 GB」。 */
export const totalSizeOf = (videos: readonly { sizeBytes: number }[]): string => {
  const total = videos.reduce((sum, { sizeBytes }) => sum + sizeBytes, 0) / MB
  return total < 1024 ? `${Math.max(1, Math.round(total))} MB` : `${(total / 1024).toFixed(1)} GB`
}

/** 等确认时的标题与说明；`refused` 不为空时写处理不了的那几张。 */
export const askTextOf = ({
  action,
  drafts,
  left,
  refused,
}: {
  action: BatchAction
  /** 处理的是草稿。 */
  drafts: boolean
  /** 去掉处理不了的，还剩的这些。 */
  left: readonly PickedTask[]
  refused: readonly RefusedPick[]
}): { title: string; note: string } => {
  const verb = VERBS[action]
  const [first] = refused
  if (first !== undefined) {
    const subject =
      refused.length === 1 ? first.task.styleNo || `#${first.task.number}` : `${refused.length} 条`
    return refused.every(({ started }) => started)
      ? { note: `已关联对话，不能再${verb}`, title: `${subject} 刚开始制作` }
      : {
          note: [...new Set(refused.map(({ message }) => message))].join('；'),
          title: `${subject} 不能${verb}`,
        }
  }
  const consequence = action === 'withdraw' ? '编号不变，改完可重新提交' : '删除后无法恢复'
  return {
    note: [claimedNoteOf(left), consequence].filter((part) => part !== '').join('，'),
    title:
      action === 'withdraw'
        ? `撤回 ${left.length} 条到草稿箱？`
        : `删除 ${left.length} ${drafts ? '张草稿' : '条需求'}？`,
  }
}
