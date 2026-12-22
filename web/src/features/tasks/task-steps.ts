import { targetsTikTok } from '@/shared/publications/tiktok'
import type { Task } from './tasks.api'

/** 时间轴上的一步：到了哪一步、什么时候、是谁。 */
export type TaskStep = {
  label: string
  state: 'done' | 'next' | 'todo'
  at: string | null
  by: string | null
}

/** 排时间轴要用的几项；还没发生的时刻是 null。 */
export type TaskProgress = Pick<
  Task,
  'claimedAt' | 'platform' | 'stage' | 'startedAt' | 'status' | 'submittedAt'
> & {
  creatorName: string
  producerName: string | null
  /** 最近一版的交付时刻。 */
  deliveredAt: string | null
  acceptedAt: string | null
  publishedAt: string | null
}

/**
 * 一张单从提交到验收的各步，投放到 TikTok（或已经发布过）的再加发布。放弃认领、撤回交付、提修改意见之后退回到
 * 对应的那一步。
 */
export const taskStepsOf = (task: TaskProgress): TaskStep[] => {
  const claimed = task.status !== 'draft' && task.status !== 'submitted'
  const accepted = task.status === 'accepted'
  const delivered = accepted || task.status === 'delivered'
  const published = task.stage === 'published'
  const steps = [
    { at: task.submittedAt, by: task.creatorName, label: '提交', reached: task.status !== 'draft' },
    { at: task.claimedAt, by: task.producerName, label: '认领', reached: claimed },
    { at: task.startedAt, by: null, label: '制作', reached: claimed && task.startedAt !== null },
    { at: task.deliveredAt, by: null, label: '交付', reached: delivered },
    { at: task.acceptedAt, by: null, label: '验收', reached: accepted },
    ...(published || targetsTikTok(task.platform)
      ? [{ at: task.publishedAt, by: null, label: '发布', reached: published }]
      : []),
  ]
  const next = steps.findIndex(({ reached }) => !reached)
  return steps.map(({ at, by, label, reached }, index) => ({
    at: reached ? at : null,
    by: reached ? by : null,
    label,
    state: reached ? 'done' : index === next ? 'next' : 'todo',
  }))
}
