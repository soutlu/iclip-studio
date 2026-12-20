import type { Page } from '@playwright/test'
import { callsOf, expect, test } from './card-host'
import {
  checkbox,
  draftItem,
  draftStore,
  expandedRows,
  manyDrafts,
  openDrafts,
  pager,
  toggleRow,
} from './drafts-views'

// 需求草稿卡：跨页勾选、上限、全选本页与「查看已选」

const ALL = manyDrafts(47)

const openList = (page: Page) => {
  const store = draftStore(ALL)
  return openDrafts(page, {
    drafts: ALL.slice(0, 20),
    entry: 'list',
    next: 'o20',
    respond: store.respond,
  })
}

test('跨页共选 5 张：翻页后勾选保留；「查看已选」一起显示，返回列表页码与展开的行不变；提交带上这 5 个编号', async ({
  page,
}) => {
  const card = await openList(page)
  await checkbox(card, 2000).click()
  await checkbox(card, 1995).click()
  await card.getByRole('button', { name: '下一页' }).click()
  await expect(pager(card)).toContainText('21–40')
  await checkbox(card, 1980).click()
  await checkbox(card, 1975).click()
  await card.getByRole('button', { name: '下一页' }).click()
  await expect(pager(card)).toContainText('41–47')
  await checkbox(card, 1960).click()
  await card.getByRole('button', { name: '上一页' }).click()
  await expect(pager(card)).toContainText('21–40')
  await expect(checkbox(card, 1980)).toBeChecked()
  await expect(card.getByText('已选 5 / 20')).toBeVisible()
  await expect(card.getByText('#2000、#1995、#1980、#1975、#1960')).toBeVisible()
  await toggleRow(card, 1979)

  await card.getByRole('button', { name: '查看已选' }).click()
  await expect(card.getByRole('heading', { level: 1 })).toHaveText('已选草稿')
  const rows = card.getByRole('list', { name: '草稿列表' }).getByRole('listitem')
  await expect(rows).toHaveCount(5)
  await expect(card.getByRole('checkbox', { checked: true })).toHaveCount(5)
  await card.getByRole('button', { name: '返回列表' }).click()
  await expect(pager(card)).toContainText('21–40')
  await expect(draftItem(card, 1979).locator('button[aria-expanded]')).toHaveAttribute(
    'aria-expanded',
    'true',
  )

  await card.getByRole('button', { name: '提交 5 条需求' }).click()
  await expect(card.getByText('已提交 5 条需求')).toBeVisible()
  const calls = await callsOf(page)
  expect(calls.filter((call) => call.name === 'submit_video_task_drafts')).toEqual([
    { arguments: { numbers: [2000, 1995, 1980, 1975, 1960] }, name: 'submit_video_task_drafts' },
  ])
  // 「查看已选」按编号读出已选的这些
  const selected = calls.find(
    (call) => call.name === 'app_get_video_task_drafts_view' && 'numbers' in call.arguments,
  )
  expect(selected?.arguments).toEqual({ numbers: [2000, 1995, 1980, 1975, 1960] })
})

test('超过 20 张：再勾一张不勾并提示；全选本页会超过时一张都不加并提示', async ({ page }) => {
  const card = await openList(page)
  await card.getByRole('button', { name: '全选本页' }).click()
  await expect(card.getByText('已选 20 / 20')).toBeVisible()
  await expect(card.getByRole('button', { name: '取消全选本页' })).toBeVisible()
  await expect(card.getByText('#2000、#1999、#1998、#1997、#1996 等 20 张')).toBeVisible()

  await card.getByRole('button', { name: '下一页' }).click()
  await expect(pager(card)).toContainText('21–40')
  await checkbox(card, 1980).click()
  await expect(checkbox(card, 1980)).not.toBeChecked()
  await expect(card.getByRole('alert')).toHaveText('一次最多提交 20 张，已选满')

  await card.getByRole('button', { name: '全选本页' }).click()
  await expect(card.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await expect(card.getByRole('alert')).toHaveText('全选本页会超过 20 张，本页没有勾选')
  await expect(card.getByText('已选 20 / 20')).toBeVisible()
})

test('取消全选本页只去掉本页的勾选，别页的保留', async ({ page }) => {
  const card = await openList(page)
  await checkbox(card, 2000).click()
  await card.getByRole('button', { name: '下一页' }).click()
  // 本页 20 张加上一页的 1 张超过上限
  await card.getByRole('button', { name: '全选本页' }).click()
  await expect(card.getByRole('alert')).toHaveText('全选本页会超过 20 张，本页没有勾选')
  await expect(card.getByText('已选 1 / 20')).toBeVisible()
  await checkbox(card, 1980).click()
  await expect(card.getByText('已选 2 / 20')).toBeVisible()
  await card.getByRole('button', { name: '下一页' }).click()
  await card.getByRole('button', { name: '全选本页' }).click()
  await expect(card.getByText('已选 9 / 20')).toBeVisible()
  await card.getByRole('button', { name: '取消全选本页' }).click()
  await expect(card.getByText('已选 2 / 20')).toBeVisible()
})

test('查看已选里可以取消勾选与清空选择；没选时没有「查看已选」，提交不可用', async ({ page }) => {
  const card = await openList(page)
  await expect(card.getByRole('button', { name: '查看已选' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: '提交需求' })).toBeDisabled()
  await checkbox(card, 2000).click()
  await checkbox(card, 1999).click()
  await card.getByRole('button', { name: '查看已选' }).click()
  await expect(card.getByRole('heading', { level: 1 })).toContainText('已选草稿')
  await expect(card.getByText('2 张', { exact: true })).toBeVisible()

  await checkbox(card, 1999).click()
  await expect(card.getByText('1 张', { exact: true })).toBeVisible()
  await expect(card.getByRole('button', { name: '提交 1 条需求' })).toBeEnabled()
  await card.getByRole('button', { name: '清空选择' }).click()
  await expect(card.getByRole('button', { name: '提交需求' })).toBeDisabled()
  await card.getByRole('button', { name: '返回列表' }).click()
  await expect(card.getByText('已选 0 / 20')).toBeVisible()
  await expect(expandedRows(card)).toHaveCount(0)
})
