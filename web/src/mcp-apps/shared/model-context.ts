import { versionLabel } from '@/features/tasks/task-labels'

/** `update_video_task_draft` 的 `changes`：只带改动过的字段，字段与后端 `DraftChanges` 一致。 */
export type DraftChanges = {
  products?: { style_no: string; color: string }[]
  business_line?: string
  delivery_type?: string
  deadline?: string
  description?: string
  production_method?: string
  country?: string
  platform?: string | null
  duration_seconds?: number | null
  reference_urls?: string[]
}

const DESCRIPTION_PREVIEW = 40

const clip = (text: string) =>
  text.length > DESCRIPTION_PREVIEW ? `${text.slice(0, DESCRIPTION_PREVIEW)}…` : text

/** 改动的各项，按表单顺序写成「名称 新值」。 */
const changedParts = (changes: DraftChanges): string[] => {
  const parts: (string | null)[] = [
    changes.products === undefined
      ? null
      : `商品 ${changes.products.map((item) => `${item.style_no} ${item.color}`).join('、')}`,
    changes.business_line === undefined ? null : `业务线 ${changes.business_line}`,
    changes.delivery_type === undefined ? null : `交付类型 ${changes.delivery_type}`,
    changes.deadline === undefined ? null : `期望交付日 ${changes.deadline}`,
    changes.description === undefined ? null : `需求描述「${clip(changes.description)}」`,
    changes.country === undefined ? null : `目标国家 ${changes.country}`,
    changes.platform === undefined ? null : `使用平台 ${changes.platform ?? '未填'}`,
    changes.duration_seconds === undefined
      ? null
      : `视频时长 ${changes.duration_seconds === null ? '未填' : `${changes.duration_seconds} 秒`}`,
    changes.production_method === undefined ? null : `制作方式 ${changes.production_method}`,
    changes.reference_urls === undefined ? null : `参考链接 ${changes.reference_urls.length} 条`,
  ]
  return parts.filter((part) => part !== null)
}

export const draftSavedLine = (number: number, changes: DraftChanges): string =>
  `#${number} 已修改：${changedParts(changes).join('，')}`

export const taskDeletedLine = (number: number): string => `#${number} 已删除`

export const taskWithdrawnLine = (number: number): string => `#${number} 已撤回到草稿箱`

export const draftSubmittedLine = (task: {
  number: number
  title: string
  stage_label: string
}): string => `#${task.number} 已提交，标题 ${task.title}，状态 ${task.stage_label}`

export const deliveryAcceptedLine = (number: number, version: number): string =>
  `#${number} ${versionLabel(version)}已验收`

export const changesRequestedLine = (number: number, version: number, feedback: string): string =>
  `#${number} ${versionLabel(version)}已提修改意见：${clip(feedback)}`

/** 记下一张单的最新结果：同一张单只留最新一行，排到最后（按最近操作的先后）。 */
export const withResult = (
  lines: ReadonlyMap<number, string>,
  number: number,
  line: string,
): Map<number, string> => {
  const next = new Map(lines)
  next.delete(number)
  next.set(number, line)
  return next
}

/**
 * 发给宿主的模型上下文全文：这张卡片上按编号汇总的最新操作结果，一张单一行。宿主每次覆盖上一次，所以每次都发全文。
 */
export const modelContextText = (lines: ReadonlyMap<number, string>): string =>
  ['用户在卡片上完成了以下操作：', ...lines.values()].join('\n')
