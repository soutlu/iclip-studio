import type { ReactNode } from 'react'
import { fileNameOfUrl } from '@/shared/lib/media-url'
import { readyAttachment, type ComposerPart } from '@/shared/ui/composer'
import type { ConversationBadgeStatus } from '@/shared/ui/status-badge'
import { groupByStyle } from './style-groups'
import { ANY_COLOR, sameColor } from './task-form'
import { TASK_COUNTRIES } from './task-labels'
import type { Task } from './tasks.api'

/** 本人挂在需求单下的一段对话，给「开始创作」的菜单用。 */
type TaskConversationOption = {
  id: string
  title: string
  updatedAt: string
  status: ConversationBadgeStatus
}

export type TaskConversationOptions = {
  items: readonly TaskConversationOption[] | undefined
  pending: boolean
  error: Error | null
  retry: () => void
}

/** 由路由层注入的「开始创作」：跳去填输入框，以及读本人挂在单下的对话。 */
export type TaskCreationStarter = {
  /** `conversationId` 为 null 时到首页新开对话，否则到这段对话里继续；都只填输入框，不发送。 */
  open: (taskId: string, conversationId: string | null) => void
  /** 读本人挂在这张单下的对话，把读取结果交给 `render`；挂上时才读。 */
  conversations: (
    taskId: string,
    render: (conversations: TaskConversationOptions) => ReactNode,
  ) => ReactNode
}

type TaskMessageInput = Pick<
  Task,
  | 'country'
  | 'deliveries'
  | 'description'
  | 'durationSeconds'
  | 'platform'
  | 'products'
  | 'references'
  | 'stage'
>

/** 一段：文字（首行是标题），之后另起一行放附件。 */
type Section = { text: string; media: readonly ComposerPart[] }

const CREATE_OPENING = '请根据以下要求创作视频，用中文回复。'
const REVISE_OPENING = '请根据以下修改意见调整视频，其他内容保持不变，用中文回复。'

const DIGITS = '一二三四五六七八九'

/** 1～99 的中文数字。 */
const chineseNumber = (n: number) => {
  const tens = Math.floor(n / 10)
  const ones = DIGITS.charAt((n % 10) - 1)
  return tens === 0 ? ones : `${tens === 1 ? '' : DIGITS.charAt(tens - 1)}十${ones}`
}

const media = (kind: 'image' | 'video', url: string, name = fileNameOfUrl(url)): ComposerPart => ({
  kind: 'media',
  media: readyAttachment({ kind, name, url }),
})

const section = (text: string, attached: readonly ComposerPart[] = []): Section => ({
  media: attached,
  text,
})

/** 段与段之间空一行；有附件的段文字后换行接附件。 */
const partsOf = (sections: readonly (Section | null)[]): ComposerPart[] => {
  const parts: ComposerPart[] = []
  let text = ''
  for (const each of sections) {
    if (each === null) continue
    text += `${parts.length === 0 && text === '' ? '' : '\n\n'}${each.text}`
    if (each.media.length === 0) continue
    parts.push({ kind: 'text', text: `${text}\n` }, ...each.media)
    text = ''
  }
  if (text !== '') parts.push({ kind: 'text', text })
  return parts
}

/** 待修改的单最新一版的修改意见与视频；不是待修改或意见为空时为 null。 */
const revisionOf = ({ deliveries, stage }: Pick<Task, 'deliveries' | 'stage'>) => {
  if (stage !== 'changes_requested') return null
  const latest = deliveries.at(-1)
  const feedback = latest?.feedback?.trim() ?? ''
  return latest === undefined || feedback === '' ? null : { feedback, video: latest.video }
}

const revisionSections = (revision: NonNullable<ReturnType<typeof revisionOf>>) => [
  section(REVISE_OPENING),
  section(`修改意见\n${revision.feedback}`),
  revision.video === null
    ? null
    : section('上一版视频', [media('video', revision.video.url, revision.video.fileName)]),
]

/** 同一款的各个颜色用同一个序号。 */
const productSections = (products: TaskMessageInput['products']) => {
  const styles = groupByStyle(products, ({ styleNo }) => styleNo)
  return styles.flatMap(({ colors }, index) => {
    const name = styles.length === 1 ? '产品' : `产品${chineseNumber(index + 1)}`
    return colors.map(({ product }) => productSection(name, product))
  })
}

const productSection = (
  name: string,
  { color, imageUrls }: TaskMessageInput['products'][number],
) => {
  const shown = color.trim() === '' || sameColor(color, ANY_COLOR) ? '' : `（${color.trim()}）`
  const images = [...new Set(imageUrls)]
  return images.length === 0
    ? section(`${name}${shown}\n未提供产品图`)
    : section(
        `${name}${shown}`,
        images.map((url) => media('image', url)),
      )
}

/**
 * 首页「开始创作」的完整消息：开场、创作要求、视频规格、各款产品图和已转存的参考视频，图文穿插。
 * 待修改且最新一版有修改意见时，开场换成按修改意见调整，修改意见和上一版视频放在原始创作要求之前。
 * 系统封面、款号、品牌、交付类型等不带；没有内容的段省略。
 */
export function taskCreationMessage(task: TaskMessageInput): ComposerPart[] {
  const revision = revisionOf(task)
  const description = task.description.trim()
  const specs = [
    task.platform ? `- 投放平台：${task.platform}` : null,
    `- 目标市场：${TASK_COUNTRIES[task.country] ?? task.country}`,
    task.durationSeconds === null ? null : `- 视频时长：${task.durationSeconds} 秒`,
  ].filter((line) => line !== null)
  const references = task.references
    .filter((item) => item.status === 'ready')
    .map((item) => media('video', item.url))
  return partsOf([
    ...(revision === null ? [section(CREATE_OPENING)] : revisionSections(revision)),
    description === ''
      ? null
      : section(`${revision === null ? '创作要求' : '原始创作要求'}\n${description}`),
    section(`视频规格\n${specs.join('\n')}`),
    ...productSections(task.products),
    references.length === 0 ? null : section('参考视频', references),
  ])
}

/** 在已有对话里继续修改的短消息：开场、修改意见和上一版视频；没有修改意见时为 null。 */
export function taskRevisionMessage(
  task: Pick<Task, 'deliveries' | 'stage'>,
): ComposerPart[] | null {
  const revision = revisionOf(task)
  return revision === null ? null : partsOf(revisionSections(revision))
}
