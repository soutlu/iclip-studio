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

type TaskProduct = Task['products'][number]
type TaskReferenceStatus = Task['references'][number]['status']

const OPENING = '请基于以下需求单开始创作，用中文回复。'
const openingWithChanges = (version: number) =>
  `请根据以下需求单和第 ${version} 版的修改意见进行创作，用中文回复。`

// 已转存的参考项作为视频附件发出，不在文字里列；其余列在参考链接里，按状态加注
const REFERENCE_NOTES: Record<Exclude<TaskReferenceStatus, 'ready'>, string> = {
  link: '',
  pending: '（正在转存，暂时无法拆解）',
  failed: '（转存失败，暂时无法拆解）',
}

const countryOf = (code: string) => {
  const name = TASK_COUNTRIES[code]
  return name === undefined ? code : `${name}（${code}）`
}

/** 待修改的单最新一版的修改意见；不是待修改或意见为空时为 null。 */
const changeRequestOf = (task: Pick<Task, 'stage' | 'deliveries'>) => {
  if (task.stage !== 'changes_requested') return null
  const latest = task.deliveries.at(-1)
  const feedback = latest?.feedback ?? ''
  return latest === undefined || feedback.trim() === ''
    ? null
    : { version: latest.version, feedback }
}

/** 一款商品的行，末尾写明它对应附件里的第几张产品图（`images` 是去重后的全部产品图）。 */
const productLine = ({ styleNo, color, imageUrls }: TaskProduct, images: readonly string[]) => {
  const head = color.trim() === '' ? `- ${styleNo}` : `- ${styleNo}，颜色 ${color}`
  const numbers = [...new Set(imageUrls.map((url) => images.indexOf(url) + 1))]
  return numbers.length === 0
    ? `${head}，未提供产品图`
    : `${head}，对应产品图 ${numbers.join('、')}`
}

const attachment = (type: 'image' | 'video', url: string): PromptContentPart => ({
  type,
  source: { kind: 'url', url },
})

/**
 * 「开始创作」的开场内容：一段文字，后面依次是全部产品图和已转存的参考视频。
 *
 * 文字依次是修改意见（只有待修改的单才带，取最新一版）、商品、规格、需求描述、参考链接，没有内容的段跳过。
 * 产品图按商品顺序去重，每款商品写明对应第几张；系统取的封面（`coverUrl`）只用于展示，不带进去。
 * 参考项已转存的按顺序作为视频附件发出，其余列在参考链接里，转存中和转存失败的注明暂时无法拆解。
 */
export function buildTaskCreationDraft(
  task: Pick<
    Task,
    | 'id'
    | 'number'
    | 'title'
    | 'stage'
    | 'deliveries'
    | 'products'
    | 'deliveryType'
    | 'platform'
    | 'country'
    | 'durationSeconds'
    | 'productionMethod'
    | 'description'
    | 'references'
  >,
): TaskCreationDraft {
  const images = [...new Set(task.products.flatMap((product) => product.imageUrls))]
  const videos = task.references.filter((item) => item.status === 'ready').map((item) => item.url)
  const links = task.references.flatMap(({ status, url }) =>
    status === 'ready' ? [] : [`- ${url}${REFERENCE_NOTES[status]}`],
  )
  const specs = [
    `- 交付类型：${DELIVERY_TYPE_LABELS[task.deliveryType]}`,
    task.platform ? `- 投放平台：${task.platform}` : null,
    `- 目标国家：${countryOf(task.country)}`,
    task.durationSeconds === null ? null : `- 视频时长：${task.durationSeconds} 秒`,
    `- 制作方式：${PRODUCTION_METHOD_LABELS[task.productionMethod]}`,
  ].filter((line) => line !== null)

  const changes = changeRequestOf(task)
  const paragraphs =
    changes === null
      ? [OPENING]
      : [
          openingWithChanges(changes.version),
          `## 修改意见（第 ${changes.version} 版）\n${changes.feedback}`,
        ]
  paragraphs.push(
    `## 商品\n${task.products.map((product) => productLine(product, images)).join('\n')}`,
    `## 规格\n${specs.join('\n')}`,
  )
  if (task.description.trim() !== '') paragraphs.push(`## 需求描述\n${task.description}`)
  if (links.length > 0) paragraphs.push(`## 参考链接\n${links.join('\n')}`)

  return {
    taskId: task.id,
    title: taskNameOf(task),
    content: [
      { type: 'text', text: paragraphs.join('\n\n') },
      ...images.map((url) => attachment('image', url)),
      ...videos.map((url) => attachment('video', url)),
    ],
  }
}
