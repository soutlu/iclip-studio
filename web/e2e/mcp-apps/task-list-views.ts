import type { Page } from '@playwright/test'
import { type Card, openCard, sample, textResult } from './card-host'
import { DETAIL, type DetailView, detailView } from './task-detail-views'

// 需求查询卡各用例共用：由样例改出的行与列表应答、未交付的详情，以及出卡与找行的操作。

export type ListRow = {
  number: number
  status: string
  stage: string
  stage_label: string
  title: string | null
  cover_url: string | null
  latest_version: number | null
  producer: string | null
  take_back: 'free' | 'locked' | null
}

type ListView = { account: string; next_cursor: string | null; tasks: ListRow[] }

export const LIST = sample<ListView>('task-list')

const sampleRow = (number: number): ListRow => {
  const found = LIST.tasks.find((row) => row.number === number)
  if (found === undefined) throw new Error(`样例里没有 #${number}`)
  return found
}

/** 样例里的几行：待认领、已认领、制作中、待验收。 */
export const SUBMITTED = sampleRow(1112)
export const CLAIMED = sampleRow(1105)
export const PRODUCING = sampleRow(1111)
export const DELIVERED = sampleRow(1108)

/** 照着某一行改出另一张单：换编号，名称里的编号跟着换。 */
export const rowOf = (number: number, from: ListRow = SUBMITTED): ListRow => ({
  ...from,
  number,
  title: from.title?.replace(`_${from.number}_`, `_${number}_`) ?? null,
})

/** 一页的位置，同视图：本页之前的条数、上一页与下一页的游标；不给的按第一页、没有下一页。 */
export type Position = { offset?: number; previous?: string | null; next?: string | null }

const listView = (tasks: ListRow[], { next = null, offset = 0, previous = null }: Position) => ({
  account: LIST.account,
  generated_at: new Date().toISOString(),
  next_cursor: next,
  offset,
  previous_cursor: previous,
  tasks,
})

export const listResult = (tasks: ListRow[], position: Position = {}) =>
  textResult(listView(tasks, position))

type OpenOptions = Omit<Parameters<typeof openCard>[1], 'card' | 'toolInput' | 'toolResult'> &
  Position & {
    input?: Record<string, unknown>
    tasks: ListRow[]
  }

/** 带着这一页的新鲜视图出查询卡。 */
export const openList = (
  page: Page,
  { input = { status: 'all' }, next, offset, previous, tasks, ...options }: OpenOptions,
) => {
  const view = listView(tasks, { next, offset, previous })
  return openCard(page, {
    ...options,
    card: 'task-list',
    toolInput: input,
    toolResult: textResult(
      { account: view.account, next_cursor: view.next_cursor, tasks },
      { view },
    ),
  })
}

/** 列表里编号为 number 的那一行。 */
export const rowItem = (card: Card, number: number) =>
  card.getByRole('list', { name: '需求单列表' }).locator(`li[data-task="${number}"]`)

/** 铺在行上的展开、收起按钮。 */
export const rowButton = (card: Card, number: number) =>
  rowItem(card, number).getByRole('button', { name: new RegExp(`^#${number}\\b`) })

export const checkbox = (card: Card, number: number) =>
  card.getByRole('checkbox', { name: `选择 #${number}` })

/** 卡片底部的操作条。 */
export const actionBar = (card: Card) => card.getByRole('region', { name: '批量操作' })

export const filterOf = (card: Card, label: string) =>
  card.getByRole('radiogroup', { name: '按状态筛选' }).getByRole('radio', { name: label })

export const pager = (card: Card) => card.getByRole('navigation', { name: '翻页' })

/** 还没有交付的一张单的详情。 */
export const undeliveredView = (row: ListRow): DetailView =>
  detailView({
    can_take_back: row.take_back === 'free',
    claimed_at: row.producer === null ? null : DETAIL.claimed_at,
    deliveries: [],
    number: row.number,
    producer: row.producer,
    stage: row.stage,
    stage_label: row.stage_label,
    started_at: row.take_back === 'locked' ? DETAIL.started_at : null,
    status: row.status,
    title: row.title,
    version: null,
  })
