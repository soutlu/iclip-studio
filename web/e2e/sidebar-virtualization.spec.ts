/// <reference lib="dom" />

import { expect, test, type Locator, type Page, type Response } from '@playwright/test'
import { pauseMockResponses, releaseMockResponses } from './helpers'
import { login } from './login'

const COLLECTION_NAME = '历史任务合集'
const COLLECTION_ID = '10000000-0000-4000-8000-000000000000'
const SESSION_COUNT = 1000
// 每次拖动都会重读合集的全部分页；这个条数够让拖拽源滚出视口，又不用等上百页
const DRAG_SESSION_COUNT = 60
const sessionTitle = (number: number) => `历史任务 ${String(number).padStart(4, '0')}`
const paginationPath = `/api/conversations/by-collection/${COLLECTION_ID}`
const listOf = (page: Page) =>
  page.getByRole('region', { name: '任务列表', exact: true, includeHidden: true })
const sessionRows = (page: Page) => listOf(page).getByRole('link', { name: /^历史任务 \d{4}$/ })
const scrollTopOf = (list: Locator) => list.evaluate((element) => element.scrollTop)

const pageEnded = async (response: Response) => {
  if (new URL(response.url()).pathname !== paginationPath) return false
  const payload = (await response.json()) as { nextCursor: string | null }
  return payload.nextCursor === null
}

const prepareHistory = async (page: Page, count = SESSION_COUNT) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript((value) => {
    window.localStorage.setItem('cue.mock.sidebar-history-count', value)
  }, String(count))
  await page.goto('/')
  await login(page)
  await expect(
    page.getByRole('button', { name: `${COLLECTION_NAME} (${count})`, exact: true }),
  ).toBeVisible()
}

const expandHistory = async (page: Page, count = SESSION_COUNT) => {
  const complete = page.waitForResponse(pageEnded)
  await page.getByRole('button', { name: `${COLLECTION_NAME} (${count})`, exact: true }).click()
  await complete
  await expect(listOf(page).getByRole('link', { name: sessionTitle(1), exact: true })).toBeVisible()
}

test('展开千条合集只挂载视口附近的行，滚到底可打开最后一条', async ({ page }) => {
  await prepareHistory(page)
  const pageRequests: string[] = []
  const transcriptRequests: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path === paginationPath) pageRequests.push(request.url())
    if (path.endsWith('/transcript')) transcriptRequests.push(request.url())
  })
  await expandHistory(page)

  expect(pageRequests).toHaveLength(100)
  expect(transcriptRequests).toHaveLength(0)
  expect(await scrollTopOf(listOf(page))).toBe(0)
  expect(await sessionRows(page).count()).toBeLessThan(SESSION_COUNT)
  const earlyRow = listOf(page).getByRole('link', { name: sessionTitle(3), exact: true })
  await expect(earlyRow).toBeInViewport()

  await listOf(page).evaluate((element) => {
    element.scrollTop = element.scrollHeight
  })
  const last = listOf(page).getByRole('link', { name: sessionTitle(SESSION_COUNT), exact: true })
  await expect(last).toBeVisible()
  expect(await sessionRows(page).count()).toBeLessThan(SESSION_COUNT)
  await expect(earlyRow).toHaveCount(0)
  await last.click()
  await expect(page).toHaveURL(/\/c\/10000000-0000-4000-8000-000000001000$/)
})

test('上方合集继续追加分页时，下方正在阅读的未分组会话留在原来的屏幕位置', async ({ page }) => {
  await prepareHistory(page)
  await page.setViewportSize({ width: 1440, height: 600 })
  await pauseMockResponses(page, paginationPath)
  const complete = page.waitForResponse(pageEnded)
  const firstContinuation = page.waitForRequest(
    (request) => new URL(request.url()).pathname === paginationPath,
  )
  await page
    .getByRole('button', { name: `${COLLECTION_NAME} (${SESSION_COUNT})`, exact: true })
    .click()
  await firstContinuation
  const list = listOf(page)
  await list.hover()
  await page.mouse.wheel(0, 100_000)
  const reading = list.getByRole('link', { name: '夜景延时素材生成', exact: true })
  await expect(reading).toBeInViewport({ ratio: 1 })
  const before = await reading.boundingBox()
  if (before === null) throw new Error('未分组任务必须在视口内')
  const initialScrollTop = await scrollTopOf(list)
  await releaseMockResponses(page, paginationPath)

  await complete
  await expect
    .poll(async () => {
      const after = await reading.boundingBox()
      return after === null ? Number.POSITIVE_INFINITY : Math.abs(after.y - before.y)
    })
    .toBeLessThanOrEqual(1)
  expect(await scrollTopOf(list)).toBeGreaterThan(initialScrollTop + 1000)
  expect(await sessionRows(page).count()).toBeLessThan(SESSION_COUNT)
})

test('虚拟列表中把对话拖出合集再拖回原合集，跨滚出源行仍生效且不误打开会话', async ({ page }) => {
  await prepareHistory(page, DRAG_SESSION_COUNT)
  await expandHistory(page, DRAG_SESSION_COUNT)
  const list = listOf(page)
  const title = sessionTitle(1)

  const dragAcrossList = async (source: Locator, scrollToEnd: boolean, target: Locator) => {
    await source.scrollIntoViewIfNeeded()
    const start = await source.boundingBox()
    if (start === null) throw new Error('拖拽源必须可见')
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2 + 12, { steps: 4 })
    const bounds = await list.boundingBox()
    if (bounds === null) throw new Error('任务列表必须可见')
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 4 })
    await list.evaluate((element, end) => {
      element.scrollTop = end ? element.scrollHeight : 0
    }, scrollToEnd)
    await expect(target).toBeVisible()
    await target.hover()
    await page.mouse.up()
  }

  const movedOut = page.waitForResponse(pageEnded)
  await dragAcrossList(
    list.getByRole('link', { name: title, exact: true }),
    true,
    list.getByRole('heading', { name: '任务', exact: true }),
  )
  await movedOut
  await expect(page).toHaveURL('/')
  const source = list.getByRole('link', { name: title, exact: true })
  await expect(source).toBeVisible()
  const movedBack = page.waitForResponse(pageEnded)
  await dragAcrossList(
    source,
    false,
    list.getByRole('button', {
      name: `${COLLECTION_NAME} (${DRAG_SESSION_COUNT - 1})`,
      exact: true,
    }),
  )
  await movedBack
  await expect(page).toHaveURL('/')
  await expect(
    list.getByRole('button', { name: `${COLLECTION_NAME} (${DRAG_SESSION_COUNT})`, exact: true }),
  ).toBeVisible()
})
