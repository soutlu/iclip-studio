import type { Page } from '@playwright/test'
import type { DraftsEntry, ToolResultJson } from '../../src/testing/mcp-host/scenario'
import { type Card, openCard, sample, textResult } from './card-host'

// 需求草稿卡各用例共用：由样例改出的草稿、按页与按编号应答的一组草稿（像后端一样记着提交与删除），以及出卡与找行的操作。

export type Draft = {
  number: number
  status: string
  stage: string
  stage_label: string
  title: string | null
  products: { style_no: string; color: string; brand: string | null; ct: string | null }[]
  [field: string]: unknown
}

export const DRAFTS = sample<{ drafts: Draft[] }>('drafts').drafts

const sampleDraft = (number: number): Draft => {
  const found = DRAFTS.find((draft) => draft.number === number)
  if (found === undefined) throw new Error(`样例里没有 #${number}`)
  return found
}

/** 样例里的两款草稿、一款草稿与已提交的单。 */
export const TWO_STYLES = sampleDraft(1205)
export const ONE_STYLE = sampleDraft(1204)
export const SUBMITTED = sampleDraft(1203)

/** 样例里编号在这次调用的 `numbers` 里的那几张。 */
export const samplesIn = (args: Record<string, unknown>): Draft[] => {
  const numbers = args['numbers'] as number[]
  return DRAFTS.filter((draft) => numbers.includes(draft.number))
}

/** 照着某一张改出另一张，换编号。 */
export const draftOf = (number: number, from: Draft = TWO_STYLES): Draft => ({ ...from, number })

/** 提交后的样子：待认领，带正式标题。 */
export const submittedOf = (draft: Draft): Draft => ({
  ...draft,
  stage: 'submitted',
  stage_label: '待认领',
  status: 'submitted',
  title: `20261215_DREAM PAIRS_A1001_TikTok_${draft.number}_US`,
})

/** 一页的位置，同视图：本页之前的条数、上一页与下一页的游标；不给的按第一页、没有下一页。 */
type Position = { offset?: number; previous?: string | null; next?: string | null }

const draftsView = (
  drafts: Draft[],
  { next = null, offset = 0, previous = null }: Position = {},
  canWrite = true,
) => ({
  can_write: canWrite,
  drafts,
  generated_at: new Date().toISOString(),
  next_cursor: next,
  offset,
  previous_cursor: previous,
})

export const draftsResult = (drafts: Draft[], position: Position = {}, canWrite = true) =>
  textResult(draftsView(drafts, position, canWrite))

type OpenOptions = Omit<Parameters<typeof openCard>[1], 'card' | 'toolInput' | 'toolResult'> &
  Pick<Position, 'next'> & {
    entry: DraftsEntry
    drafts: Draft[]
    canWrite?: boolean
    /** 出卡结果不带视图（旧卡片重开），卡片自己用视图工具取。 */
    stale?: boolean
  }

const inputOf = (entry: DraftsEntry, drafts: Draft[]) =>
  entry === 'create'
    ? { drafts: drafts.map(({ products }) => ({ products })) }
    : entry === 'check'
      ? { numbers: drafts.map((draft) => draft.number) }
      : {}

/** 按某个入口出草稿卡；出卡结果的编号与视图都取 `drafts`。 */
export const openDrafts = (
  page: Page,
  { canWrite, drafts, entry, next, stale = false, ...options }: OpenOptions,
) => {
  const view = draftsView(drafts, { next }, canWrite)
  const out = drafts.map(({ number, products, stage, stage_label, status }) => ({
    number,
    products,
    stage,
    stage_label,
    status,
  }))
  return openCard(page, {
    ...options,
    card: 'drafts',
    toolInput: inputOf(entry, drafts),
    toolResult: textResult(
      entry === 'create' ? { drafts: out } : { drafts: out, next_cursor: view.next_cursor },
      stale ? undefined : { view },
    ),
  })
}

const PAGE_SIZE = 20

/**
 * 一组草稿，像后端一样应答：不带编号时按游标分页（每页 20 张，游标写成 `o<之前的张数>`，上一页是第一页时上一页游标
 * 为 null），按编号时照给的顺序返回（含已提交的）；提交把这几张改成待认领，删除去掉那一张。其余工具用样例应答。
 */
export const draftStore = (all: Draft[]) => {
  const items = new Map(all.map((draft) => [draft.number, draft]))
  const open = () => [...items.values()].filter((draft) => draft.status === 'draft')
  const pageAt = (offset: number) => {
    const drafts = open().slice(offset, offset + PAGE_SIZE)
    return draftsResult(drafts, {
      next: offset + PAGE_SIZE < open().length ? `o${offset + PAGE_SIZE}` : null,
      offset,
      previous: offset - PAGE_SIZE > 0 ? `o${offset - PAGE_SIZE}` : null,
    })
  }
  const respond = (name: string, args: Record<string, unknown>): ToolResultJson | null => {
    const numbers = Array.isArray(args['numbers']) ? (args['numbers'] as number[]) : null
    switch (name) {
      case 'app_get_video_task_drafts_view': {
        if (numbers === null) {
          const cursor = typeof args['cursor'] === 'string' ? args['cursor'] : 'o0'
          return pageAt(Number(cursor.slice(1)))
        }
        return draftsResult(numbers.flatMap((number) => items.get(number) ?? []))
      }
      case 'submit_video_task_drafts': {
        const done = (numbers ?? []).flatMap((number) => items.get(number) ?? []).map(submittedOf)
        for (const draft of done) items.set(draft.number, draft)
        return textResult({
          tasks: done.map(({ number, products, stage, stage_label, status, title }) => ({
            number,
            stage,
            stage_label,
            status,
            style_nos: products.map((product) => product.style_no),
            title,
          })),
        })
      }
      case 'delete_video_tasks':
        for (const number of args['numbers'] as number[]) items.delete(number)
        return null
      default:
        return null
    }
  }
  return { pageAt, respond }
}

/** 编号从 first 往下数的 count 张草稿（列表按编号从新到旧）。 */
export const manyDrafts = (count: number, first = 2000) =>
  Array.from({ length: count }, (_, at) => draftOf(first - at))

/** 编号为 number 的那一行（草稿或已提交的单）。 */
export const draftItem = (card: Card, number: number) =>
  card.getByRole('list', { name: '草稿列表' }).locator(`li[data-task="${number}"]`)

/** 铺在行上的展开、收起按钮。 */
export const rowButton = (card: Card, number: number) =>
  draftItem(card, number).getByRole('button', { name: new RegExp(`^#${number}\\b`) })

/** 行展开后的面板。 */
export const panelOf = (card: Card, number: number) =>
  draftItem(card, number).getByRole('region', { name: '需求内容' })

/** 点行展开或收起。 */
export const toggleRow = (card: Card, number: number) => rowButton(card, number).click()

export const checkbox = (card: Card, number: number) =>
  card.getByRole('checkbox', { name: `选择 #${number}` })

export const pager = (card: Card) => card.getByRole('navigation', { name: '翻页' })

/** 卡片底部的操作条。 */
export const actionBar = (card: Card) => card.getByRole('region', { name: '批量操作' })

/** 列表里展开着的各行。 */
export const expandedRows = (card: Card) =>
  card.getByRole('list', { name: '草稿列表' }).locator('li[data-open]')
