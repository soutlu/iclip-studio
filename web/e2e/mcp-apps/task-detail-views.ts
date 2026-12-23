import type { Page } from '@playwright/test'
import { type Card, openCard, sample, textResult } from './card-host'

// 需求详情卡各用例共用：由样例改出的场景视图（样例是 V1 有修改意见、V2 待验收），以及换版本的操作。

export type Delivery = {
  version: number
  delivered_at: string
  delivery_url: string | null
  video: { file_name: string; url: string; size_bytes: number; duration_ms: number | null } | null
  outcome: 'accepted' | 'changes_requested' | 'withdrawn' | null
  outcome_label: string | null
  feedback: string | null
  producer: string
  resolved_at: string | null
}

type Product = { style_no: string; image_urls: string[] }

type Reference = {
  url: string
  source_url: string | null
  status: string
  duration_ms: number | null
  error: string | null
}

export type DetailView = {
  number: number
  status: string
  stage: string
  stage_label: string
  title: string | null
  version: number | null
  producer: string | null
  products: Product[]
  description: string
  references: Reference[]
  deliveries: Delivery[]
  claimed_at: string | null
  started_at: string | null
  events: { kind: string; at: string; user: string; version: number | null }[]
  can_take_back: boolean
  can_resolve: boolean
  generated_at: string
}

export const DETAIL = sample<DetailView>('task-detail')

const delivery = (version: number): Delivery => {
  const found = DETAIL.deliveries.find((each) => each.version === version)
  if (found === undefined) throw new Error(`样例里没有第 ${version} 版`)
  return found
}
export const V1 = delivery(1)
export const V2 = delivery(2)

/** 样例改出的一份新鲜视图。 */
export const detailView = (patch: Partial<DetailView> = {}): DetailView => ({
  ...DETAIL,
  ...patch,
  generated_at: new Date().toISOString(),
})

/** V2 又被提了修改意见：需求单回到制作中，没有待验收的版本。 */
export const changesRequestedView = (feedback = '片尾的多色同框再延长一秒。') =>
  detailView({
    deliveries: [
      V1,
      {
        ...V2,
        feedback,
        outcome: 'changes_requested',
        outcome_label: '有修改意见',
        resolved_at: '2026-12-20T10:00:00Z',
      },
    ],
    stage: 'changes_requested',
    stage_label: '待修改',
    status: 'producing',
    version: null,
  })

/** V2 验收通过。 */
export const acceptedView = () =>
  detailView({
    deliveries: [
      V1,
      { ...V2, outcome: 'accepted', outcome_label: '已验收', resolved_at: '2026-12-20T10:00:00Z' },
    ],
    stage: 'accepted',
    stage_label: '已验收',
    status: 'accepted',
    version: null,
  })

/** 制作人撤回第 2 版、重新交付第 3 版之后。 */
export const redeliveredView = () =>
  detailView({
    deliveries: [
      V1,
      {
        ...V2,
        outcome: 'withdrawn',
        outcome_label: '已撤回',
        resolved_at: '2026-12-18T10:20:00Z',
      },
      {
        ...V2,
        delivered_at: '2026-12-19T09:00:00Z',
        outcome: null,
        outcome_label: '待验收',
        version: 3,
      },
    ],
    version: 3,
  })

type OpenOptions = Omit<Parameters<typeof openCard>[1], 'card' | 'toolInput' | 'toolResult'>

/** 带着这份视图出详情卡。 */
export const openDetail = (page: Page, view: DetailView, options: OpenOptions = {}) =>
  openCard(page, {
    ...options,
    card: 'task-review',
    toolInput: { number: view.number },
    toolResult: textResult({ number: view.number }, { view }),
  })

/** 交付视频标题旁的版本切换，只有一版时没有。 */
export const versions = (card: Card) => card.getByRole('radiogroup', { name: '交付版本' })

export const versionOf = (card: Card, version: number) =>
  versions(card).getByRole('radio', { name: `第 ${version} 版` })

/** 需求单在行上的名称，提示里是完整的标题。 */
export const taskName = (card: Card) => card.getByTitle(/^\d{8}_/)

/** 在底部栏里确认验收。 */
export const confirmAccept = async (card: Card) => {
  await card.getByRole('button', { name: '验收通过' }).click()
  await card.getByRole('alertdialog').getByRole('button', { name: '确认验收' }).click()
}
