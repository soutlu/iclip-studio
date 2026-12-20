import type { Page } from '@playwright/test'
import { type Card, callsOf, errorResult, expect, openCard, test, textResult } from './card-host'
import { LIST, filterOf, listResult, openList, pager, rowItem, rowOf } from './task-list-views'

// 需求查询卡：筛选与翻页

type Respond = NonNullable<Parameters<typeof openList>[1]['respond']>

const rows = (card: Card) =>
  card.getByRole('list', { name: '需求单列表' }).getByRole('button', { expanded: false })

// 每页 3 条，共 8 条：第一页 1–3，第二页 4–6，第三页 7–8
const PAGES = [
  [1301, 1302, 1303],
  [1304, 1305, 1306],
  [1307, 1308],
].map((numbers) => numbers.map((number) => rowOf(number)))
const CURSORS = [null, 'c2', 'c3'] as const

/** 第 at 页（从 0 数）的位置，同后端：之前的条数，上一页的游标（上一页是第一页时为 null）与下一页的游标。 */
const positionOf = (at: number) => ({
  next: CURSORS[at + 1] ?? null,
  offset: at * 3,
  previous: CURSORS[at - 1] ?? null,
})

const pagedRespond: Respond = (name, args) => {
  if (name !== 'app_list_video_tasks_view' || args['status'] !== 'all') return null
  const at = CURSORS.indexOf((args['cursor'] ?? null) as (typeof CURSORS)[number])
  return listResult(PAGES[at] ?? [], positionOf(at))
}

const openPaged = (page: Page, respond: Respond = pagedRespond) =>
  openList(page, {
    input: { limit: 3, status: 'all' },
    respond,
    tasks: PAGES[0] ?? [],
    ...positionOf(0),
  })

test('带新鲜视图出卡时直接渲染：六个筛选，选中「全部」，标题旁是本页范围，不调任何工具', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'task-list' })
  await expect(card.getByRole('heading', { level: 1 })).toHaveText('我的需求')
  const filters = card.getByRole('radiogroup', { name: '按状态筛选' })
  await expect(filters.getByRole('radio')).toHaveText([
    '全部',
    '待认领',
    '进行中',
    '待验收',
    '已验收',
    '已撤回',
  ])
  await expect(filterOf(card, '全部')).toBeChecked()
  await expect(rows(card)).toHaveCount(LIST.tasks.length)
  await expect(pager(card)).toContainText(`1–${LIST.tasks.length}`)
  expect(await callsOf(page)).toEqual([])
})

test('六个筛选各自带对应状态重新查询', async ({ page }) => {
  const card = await openCard(page, { card: 'task-list' })
  for (const label of ['待认领', '进行中', '待验收', '已验收', '已撤回', '全部']) {
    await filterOf(card, label).click()
    await expect(filterOf(card, label)).toBeChecked()
  }
  expect((await callsOf(page)).map((call) => call.arguments)).toEqual([
    { status: 'submitted' },
    { status: 'producing' },
    { status: 'delivered' },
    { status: 'accepted' },
    { status: 'withdrawn' },
    { status: 'all' },
  ])
})

test('按待认领出卡时选中「待认领」；视图过期时按调用参数（含每页条数）重新取', async ({ page }) => {
  const stale = { ...LIST, tasks: LIST.tasks.slice(0, 1) }
  const card = await openCard(page, {
    card: 'task-list',
    toolInput: { limit: 5, status: 'submitted' },
    toolResult: textResult({ account: '张三', next_cursor: null, tasks: [] }, { view: stale }),
  })
  await expect(rowItem(card, 1112)).toBeVisible()
  await expect(filterOf(card, '待认领')).toBeChecked()
  expect(await callsOf(page)).toEqual([
    { arguments: { limit: 5, status: 'submitted' }, name: 'app_list_video_tasks_view' },
  ])
})

test('来回翻页：下一页带应答里的下一页游标、沿用每页条数，上一页用应答里的上一页游标；范围照应答里的位置写', async ({
  page,
}) => {
  const card = await openPaged(page)
  const previous = card.getByRole('button', { name: '上一页' })
  const next = card.getByRole('button', { name: '下一页' })
  await expect(pager(card)).toContainText('1–3')
  await expect(previous).toBeDisabled()

  await next.click()
  await expect(pager(card)).toContainText('4–6')
  await expect(rowItem(card, 1304)).toBeVisible()
  await expect(rowItem(card, 1301)).toHaveCount(0)
  await next.click()
  await expect(pager(card)).toContainText('7–8')
  await expect(rows(card)).toHaveCount(2)
  await expect(next).toBeDisabled()

  await previous.click()
  await expect(pager(card)).toContainText('4–6')
  await expect(rowItem(card, 1305)).toBeVisible()
  await previous.click()
  await expect(pager(card)).toContainText('1–3')
  await expect(rowItem(card, 1301)).toBeVisible()
  await expect(previous).toBeDisabled()
  expect((await callsOf(page)).map((call) => call.arguments)).toEqual([
    { cursor: 'c2', limit: 3, status: 'all' },
    { cursor: 'c3', limit: 3, status: 'all' },
    { cursor: 'c2', limit: 3, status: 'all' },
    { limit: 3, status: 'all' },
  ])
})

test('出卡调用自带游标：照视图给的位置写范围，上一页可用并取回前一页', async ({ page }) => {
  const card = await openList(page, {
    input: { cursor: 'c2', limit: 3, status: 'all' },
    respond: pagedRespond,
    tasks: PAGES[1] ?? [],
    ...positionOf(1),
  })
  const previous = card.getByRole('button', { name: '上一页' })
  await expect(rowItem(card, 1304)).toBeVisible()
  await expect(pager(card)).toContainText('4–6')
  await expect(previous).toBeEnabled()

  await previous.click()
  await expect(pager(card)).toContainText('1–3')
  await expect(rowItem(card, 1301)).toBeVisible()
  await expect(previous).toBeDisabled()
  await card.getByRole('button', { name: '下一页' }).click()
  await expect(pager(card)).toContainText('4–6')
  expect((await callsOf(page)).map((call) => call.arguments)).toEqual([
    { limit: 3, status: 'all' },
    { cursor: 'c2', limit: 3, status: 'all' },
  ])
})

test('在第二页切换筛选回到第一页；只有一页时不翻页，标题旁写条数', async ({ page }) => {
  const delivered = [rowOf(1401), rowOf(1402)]
  const card = await openPaged(page, (name, args) =>
    args['status'] === 'delivered' ? listResult(delivered) : pagedRespond(name, args),
  )
  await card.getByRole('button', { name: '下一页' }).click()
  await expect(pager(card)).toContainText('4–6')

  await filterOf(card, '待验收').click()
  await expect(filterOf(card, '待验收')).toBeChecked()
  await expect(pager(card)).toHaveCount(0)
  await expect(card.getByText('2 条', { exact: true })).toBeVisible()
  await expect(rowItem(card, 1401)).toBeVisible()
  expect((await callsOf(page)).at(-1)?.arguments).toEqual({ limit: 3, status: 'delivered' })
})

test('切换筛选失败时，筛选项、列表与范围都不变并显示那句话', async ({ page }) => {
  const card = await openPaged(page, (name, args) =>
    args['status'] === 'accepted' ? errorResult('服务暂时不可用') : pagedRespond(name, args),
  )
  await filterOf(card, '已验收').click()

  await expect(card.getByRole('alert')).toHaveText('服务暂时不可用')
  await expect(filterOf(card, '全部')).toBeChecked()
  await expect(filterOf(card, '已验收')).not.toBeChecked()
  await expect(rows(card)).toHaveCount(3)
  await expect(rowItem(card, 1301)).toBeVisible()
  await expect(pager(card)).toContainText('1–3')
})

test('翻页失败时，列表与范围都不变并显示那句话；之后仍可再翻', async ({ page }) => {
  let failing = true
  const card = await openPaged(page, (name, args) => {
    if (args['cursor'] === 'c2' && failing) {
      failing = false
      return errorResult('服务暂时不可用')
    }
    return pagedRespond(name, args)
  })
  const next = card.getByRole('button', { name: '下一页' })
  await next.click()

  await expect(card.getByRole('alert')).toHaveText('服务暂时不可用')
  await expect(pager(card)).toContainText('1–3')
  await expect(rowItem(card, 1301)).toBeVisible()
  await expect(card.getByRole('button', { name: '上一页' })).toBeDisabled()

  await next.click()
  await expect(pager(card)).toContainText('4–6')
  await expect(card.getByRole('alert')).toHaveCount(0)
})

test('读取中筛选与翻页不可用，列表不变淡也不清空', async ({ page }) => {
  let release = () => {}
  const gate = new Promise<null>((resolve) => {
    release = () => resolve(null)
  })
  const card = await openPaged(page, async (name, args) => {
    if (args['cursor'] === 'c2') await gate
    return pagedRespond(name, args)
  })
  await card.getByRole('button', { name: '下一页' }).click()

  await expect(card.getByRole('button', { name: '下一页' })).toBeDisabled()
  await expect(filterOf(card, '待认领')).toBeDisabled()
  await expect(rowItem(card, 1301)).toBeVisible()
  await expect(card.getByRole('list', { name: '需求单列表' }).locator('xpath=..')).toHaveCSS(
    'opacity',
    '1',
  )
  release()
  await expect(pager(card)).toContainText('4–6')
  await expect(filterOf(card, '待认领')).toBeEnabled()
})
