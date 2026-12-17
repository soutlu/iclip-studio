import type { PromptContentPart } from '@/shared/transcript/vendor'
import { DELIVERY_TYPE_LABELS, PRODUCTION_METHOD_LABELS, TASK_COUNTRIES } from './task-labels'
import { taskNameOf, type Task } from './tasks.api'

export type TaskCreationDraft = {
  taskId: string
  title: string
  content: readonly PromptContentPart[]
}

export type TaskCreationAgents = {
  items: readonly { id: string; name: string }[] | undefined
  pending: boolean
  error: Error | null
  retry: () => void
}

/** 由路由层注入的「开始创作」：Agent 名册，以及用开场内容新开一段对话。 */
export type TaskCreationStarter = {
  agents: TaskCreationAgents
  start: (draft: TaskCreationDraft, agentId: string) => Promise<void>
}

const OPENING = '请基于以下需求单开始创作，用中文回复。'

const countryOf = (code: string) => {
  const name = TASK_COUNTRIES[code]
  return name === undefined ? code : `${name}（${code}）`
}

/**
 * 「开始创作」的开场内容：一段文字（商品、规格、需求描述、参考链接，没填的段跳过）加上全部产品图，
 * 图按商品顺序排列并去重。系统取的封面（`coverUrl`）只用于展示，不带进去。
 */
export function buildTaskCreationDraft(
  task: Pick<
    Task,
    | 'id'
    | 'number'
    | 'title'
    | 'products'
    | 'deliveryType'
    | 'platform'
    | 'country'
    | 'durationSeconds'
    | 'productionMethod'
    | 'description'
    | 'referenceUrls'
  >,
): TaskCreationDraft {
  const products = task.products.map(({ styleNo, color }) =>
    color.trim() === '' ? `- ${styleNo}` : `- ${styleNo}，颜色 ${color}`,
  )
  const specs = [
    `- 交付类型：${DELIVERY_TYPE_LABELS[task.deliveryType]}`,
    task.platform ? `- 投放平台：${task.platform}` : null,
    `- 目标国家：${countryOf(task.country)}`,
    task.durationSeconds === null ? null : `- 视频时长：${task.durationSeconds} 秒`,
    `- 制作方式：${PRODUCTION_METHOD_LABELS[task.productionMethod]}`,
  ].filter((line) => line !== null)

  const paragraphs = [OPENING, `## 商品\n${products.join('\n')}`, `## 规格\n${specs.join('\n')}`]
  if (task.description.trim() !== '') paragraphs.push(`## 需求描述\n${task.description}`)
  if (task.referenceUrls.length > 0) {
    paragraphs.push(`## 参考链接\n${task.referenceUrls.map((url) => `- ${url}`).join('\n')}`)
  }

  const images = [...new Set(task.products.flatMap((product) => product.imageUrls))]
  return {
    taskId: task.id,
    title: taskNameOf(task),
    content: [
      { type: 'text', text: paragraphs.join('\n\n') },
      ...images.map((url): PromptContentPart => ({ type: 'image', source: { kind: 'url', url } })),
    ],
  }
}
