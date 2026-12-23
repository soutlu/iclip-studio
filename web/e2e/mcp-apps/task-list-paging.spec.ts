import type { Page } from '@playwright/test'
import {
  type Card,
  callsOf,
  errorResult,
  expect,
  horizontalOverflow,
  openCard,
  test,
  textResult,
} from './card-host'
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

test('带新鲜视图出卡时直接渲染：五个筛选，选中「全部」，标题旁是本页范围，不调任何工具', async ({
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
  ])
  await expect(filterOf(card, '全部')).toBeChecked()
  await expect(rows(card)).toHaveCount(LIST.tasks.length)
  await expect(pager(card)).toContainText(`1–${LIST.tasks.length}`)
  expect(await callsOf(page)).toEqual([])
})

test('五个筛选各自带对应状态重新查询', async ({ page }) => {
  const card = await openCard(page, { card: 'task-list' })
  for (const label of ['待认领', '进行中', '待验收', '已验收', '全部']) {
    await filterOf(card, label).click()
    await expect(filterOf(card, label)).toBeChecked()
  }
  expect((await callsOf(page)).map((call) => call.arguments)).toEqual([
    { status: 'submitted' },
    { status: 'producing' },
    { status: 'delivered' },
    { status: 'accepted' },
    { status: 'all' },
  ])
})

test('按待认领出卡时选中「待认领」；视图过期时按调用参数（含每页条数与搜索词）重新取', async ({
  page,
}) => {
  const stale = { ...LIST, tasks: LIST.tasks.slice(0, 1) }
  const card = await openCard(page, {
    card: 'task-list',
    toolInput: { limit: 5, query: 'A1001', status: 'submitted' },
    toolResult: textResult({ account: '张三', next_cursor: null, tasks: [] }, { view: stale }),
  })
  await expect(rowItem(card, 1112)).toBeVisible()
  await expect(filterOf(card, '待认领')).toBeChecked()
  expect(await callsOf(page)).toEqual([
    {
      arguments: { limit: 5, query: 'A1001', status: 'submitted' },
      name: 'app_list_video_tasks_view',
    },
  ])
})

test('带搜索词出卡：标题里写出完整的搜索词；翻页、换筛选都带着同一个搜索词', async ({ page }) => {
  const card = await openList(page, {
    input: { limit: 3, query: 'B2040', status: 'all' },
    respond: pagedRespond,
    tasks: PAGES[0] ?? [],
    ...positionOf(0),
  })
  const heading = card.getByRole('heading', { level: 1 })
  await expect(heading).toHaveText('我的需求/B2040')

  await card.getByRole('button', { name: '下一页' }).click()
  await expect(pager(card)).toContainText('4–6')
  await filterOf(card, '待认领').click()
  await expect(filterOf(card, '待认领')).toBeChecked()
  // 样例里没有命中 B2040 的单
  await expect(card.getByText('没有符合条件的需求单')).toBeVisible()
  await expect(heading).toHaveText('我的需求/B2040')
  expect((await callsOf(page)).map((call) => call.arguments)).toEqual([
    { cursor: 'c2', limit: 3, query: 'B2040', status: 'all' },
    { limit: 3, query: 'B2040', status: 'submitted' },
  ])
})

test('按制作人身份出卡：标题写「我认领的需求」，翻页、换筛选都带着同一个身份', async ({ page }) => {
  const card = await openList(page, {
    input: { limit: 3, role: 'producer', status: 'all' },
    respond: pagedRespond,
    tasks: PAGES[0] ?? [],
    ...positionOf(0),
  })
  await expect(card.getByRole('heading', { level: 1 })).toHaveText('我认领的需求')

  await card.getByRole('button', { name: '下一页' }).click()
  await expect(pager(card)).toContainText('4–6')
  await filterOf(card, '进行中').click()
  await expect(filterOf(card, '进行中')).toBeChecked()
  expect((await callsOf(page)).map((call) => call.arguments)).toEqual([
    { cursor: 'c2', limit: 3, role: 'producer', status: 'all' },
    { limit: 3, role: 'producer', status: 'producing' },
  ])
})

test('点「清空搜索」按当前筛选、从第一页重新读取，不带搜索词；读取失败时搜索词保留，成功后标题回到「我的需求」', async ({
  page,
}) => {
  let failing = true
  const card = await openList(page, {
    input: { cursor: 'c2', limit: 3, query: 'B2040', status: 'producing' },
    respond: (name) => {
      if (name !== 'app_list_video_tasks_view') return null
      if (failing) {
        failing = false
        return errorResult('服务暂时不可用')
      }
      return listResult(PAGES[0] ?? [], positionOf(0))
    },
    tasks: PAGES[1] ?? [],
    ...positionOf(1),
  })
  const heading = card.getByRole('heading', { level: 1 })
  const clear = card.getByRole('button', { name: '清空搜索' })
  await clear.click()
  await expect(card.getByRole('alert')).toHaveText('服务暂时不可用')
  await expect(heading).toHaveText('我的需求/B2040')
  await expect(pager(card)).toContainText('4–6')

  await clear.click()
  await expect(heading).toHaveText('我的需求')
  await expect(clear).toHaveCount(0)
  await expect(pager(card)).toContainText('1–3')
  await expect(filterOf(card, '进行中')).toBeChecked()
  expect((await callsOf(page)).map((call) => call.arguments)).toEqual([
    { limit: 3, status: 'producing' },
    { limit: 3, status: 'producing' },
  ])
})

test('360 宽、18 个字符的搜索词且有下一页：搜索词完整显示，翻页条换到下一行并靠右，仍可点', async ({
  page,
}) => {
  const term = 'DP2040-BLK-38-2026'
  await page.setViewportSize({ height: 900, width: 400 })
  const card = await openList(page, {
    input: { limit: 3, query: term, status: 'all' },
    respond: pagedRespond,
    tasks: PAGES[0] ?? [],
    width: 360,
    ...positionOf(0),
  })
  const heading = card.getByRole('heading', { level: 1 })
  const shown = heading.getByText(term, { exact: true })
  await expect(shown).toBeVisible()
  // 没有被截断或省略：文字没有溢出自己的框，框在卡片之内，卡片也没有横向滚动
  expect(await shown.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  const [termBox, headingBox, surface, pagerBox, filters] = await Promise.all(
    [
      shown,
      heading,
      card.getByRole('region', { name: '我的需求' }),
      pager(card),
      card.getByRole('radiogroup', { name: '按状态筛选' }),
    ].map((each) => each.boundingBox()),
  )
  if (!termBox || !headingBox || !surface || !pagerBox || !filters) {
    throw new Error('找不到搜索词、标题、卡片、翻页条或筛选')
  }
  expect(termBox.x + termBox.width).toBeLessThanOrEqual(surface.x + surface.width)
  expect(await horizontalOverflow(page)).toBe(0)
  // 翻页条在标题下面一行，右边与整行宽的筛选对齐
  expect(pagerBox.y).toBeGreaterThanOrEqual(headingBox.y + headingBox.height)
  expect(Math.abs(pagerBox.x + pagerBox.width - (filters.x + filters.width))).toBeLessThan(1)

  await card.getByRole('button', { name: '下一页' }).click()
  await expect(pager(card)).toContainText('4–6')
  expect((await callsOf(page)).map((call) => call.arguments)).toEqual([
    { cursor: 'c2', limit: 3, query: term, status: 'all' },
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

test('在第二页切换筛选回到第一页；只有一页时没有翻页条，写条数', async ({ page }) => {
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
