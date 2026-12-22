import { callsOf, expect, hostLog, openCard, test } from './card-host'
import {
  checkbox,
  draftItem,
  draftStore,
  manyDrafts,
  openDrafts,
  pager,
  toggleRow,
} from './drafts-views'

// 需求草稿卡：原位编辑与删除

test('编辑只发改动过的字段，取消时长传 null，成功后刷新这一张并同步上下文', async ({ page }) => {
  const card = await openCard(page, { card: 'drafts' })
  const item = draftItem(card, 1205)
  await item.getByRole('button', { name: '编辑' }).click()
  await expect(item).toContainText('编辑中 · #1205')
  await item.getByLabel('需求描述').fill('开场给鞋面特写')
  // 再点一次已选的时长就是取消
  await item.getByRole('radiogroup', { name: '时长' }).getByRole('radio', { name: '30 秒' }).click()
  await item.getByRole('button', { name: '保存修改' }).click()

  await expect(item.getByRole('button', { name: '编辑' })).toBeVisible()
  expect(await callsOf(page)).toEqual([
    {
      arguments: {
        changes: { description: '开场给鞋面特写', duration_seconds: null },
        number: 1205,
      },
      name: 'update_video_task_draft',
    },
    { arguments: { numbers: [1205] }, name: 'app_get_video_task_drafts_view' },
  ])
  expect((await hostLog(page)).contexts).toEqual([
    '用户在卡片上完成了以下操作：\n#1205 已修改：需求描述「开场给鞋面特写」，视频时长 未填',
  ])
})

test('有草稿在编辑时不能整卡提交，其他草稿不能编辑或删除，勾选不受影响；保存后恢复提交', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'drafts' })
  const item = draftItem(card, 1204)
  await item.getByRole('button', { name: '编辑' }).click()
  await item.getByRole('textbox', { name: /^自定义时长/ }).fill('45')

  await expect(card.getByRole('button', { name: '提交 2 条需求' })).toBeDisabled()
  await expect(card.getByRole('button', { name: '取消全选' })).toBeDisabled()
  const other = draftItem(card, 1205)
  await expect(other.getByRole('button', { name: '编辑' })).toBeDisabled()
  await expect(other.getByRole('button', { name: '删除' })).toBeDisabled()
  await expect(checkbox(card, 1205)).toBeEnabled()

  await item.getByRole('button', { name: '保存修改' }).click()
  await expect(card.getByRole('button', { name: '提交 2 条需求' })).toBeEnabled()
  const calls = await callsOf(page)
  expect(calls.map((call) => call.name)).toEqual([
    'lookup_video_task_style',
    'update_video_task_draft',
    'app_get_video_task_drafts_view',
  ])
  expect(calls[1]?.arguments).toEqual({ changes: { duration_seconds: 45 }, number: 1204 })
})

test('列表入口编辑中：翻页、查看已选、全选本页与提交都不可用；取消后恢复', async ({ page }) => {
  const all = manyDrafts(47)
  const card = await openDrafts(page, {
    drafts: all.slice(0, 20),
    entry: 'list',
    next: 'o20',
    respond: draftStore(all).respond,
  })
  await checkbox(card, 2000).click()
  await toggleRow(card, 1999)
  await draftItem(card, 1999).getByRole('button', { name: '编辑' }).click()

  const locked = [
    card.getByRole('button', { name: '下一页' }),
    card.getByRole('button', { name: '查看已选' }),
    card.getByRole('button', { name: '全选本页' }),
    card.getByRole('button', { name: '提交 1 条需求' }),
  ]
  for (const control of locked) await expect(control).toBeDisabled()
  await draftItem(card, 1999).getByRole('button', { name: '取消' }).click()
  for (const control of locked) await expect(control).toBeEnabled()
  await expect(pager(card)).toContainText('1–20')
})

test('编辑时补查没读到的颜色，颜色用商品库的原值；加一款选两个颜色，保存带上新商品', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'drafts' })
  const item = draftItem(card, 1204)
  await item.getByRole('button', { name: '编辑' }).click()
  // C3003 在视图里没有颜色，打开表单时补查
  await expect(
    item
      .getByRole('group', { name: 'C3003 的颜色，可多选' })
      .getByRole('checkbox', { name: 'RED' }),
  ).toBeChecked()
  await item.getByRole('button', { name: '再加一款' }).click()
  await item.getByRole('textbox', { name: '款号' }).fill('d4004')
  await item.getByRole('textbox', { name: '款号' }).press('Enter')
  const colors = item.getByRole('group', { name: 'D4004 的颜色，可多选' })
  await colors.getByRole('checkbox', { name: 'WHITE' }).click()
  await colors.getByRole('checkbox', { name: 'NAVY' }).click()
  await item.getByRole('button', { name: '保存修改' }).click()
  await expect(item.getByRole('button', { name: '编辑' })).toBeVisible()

  const calls = await callsOf(page)
  expect(calls.map((call) => call.name)).toEqual([
    'lookup_video_task_style',
    'lookup_video_task_style',
    'update_video_task_draft',
    'app_get_video_task_drafts_view',
  ])
  expect(calls[1]?.arguments).toEqual({ style_no: 'D4004' })
  expect(calls[2]?.arguments).toEqual({
    changes: {
      products: [
        { color: 'RED', style_no: 'C3003' },
        { color: 'WHITE', style_no: 'D4004' },
        { color: 'NAVY', style_no: 'D4004' },
      ],
    },
    number: 1204,
  })
})

test('删除要原位确认第二步；成功后移除；同步上下文失败时不重发删除', async ({ page }) => {
  const card = await openCard(page, { card: 'drafts', modelContext: 'reject' })
  const item = draftItem(card, 1204)
  await item.getByRole('button', { name: '删除' }).click()
  await expect(item).toContainText('删除后无法恢复这份草稿。')
  expect(await callsOf(page)).toEqual([])

  await item.getByRole('group', { name: '删除' }).getByRole('button', { name: '删除' }).click()
  await expect(item).toBeHidden()
  await expect(card.getByRole('button', { name: '提交 1 条需求' })).toBeVisible()
  const log = await hostLog(page)
  expect(log.calls).toEqual([{ arguments: { numbers: [1204] }, name: 'delete_video_tasks' }])
  expect(log.contexts).toEqual(['用户在卡片上完成了以下操作：\n#1204 已删除'])
})

test('列表入口删除后按当前页重新读取，本页空了退回上一页；删掉的那张离开已选', async ({ page }) => {
  const all = manyDrafts(21)
  const card = await openDrafts(page, {
    drafts: all.slice(0, 20),
    entry: 'list',
    next: 'o20',
    respond: draftStore(all).respond,
  })
  await checkbox(card, 2000).click()
  await card.getByRole('button', { name: '下一页' }).click()
  await expect(pager(card)).toContainText('21–21')
  await checkbox(card, 1980).click()
  await expect(card.getByText('已选 2 / 20')).toBeVisible()
  await toggleRow(card, 1980)
  const item = draftItem(card, 1980)
  await item.getByRole('button', { name: '删除' }).click()
  await item.getByRole('group', { name: '删除' }).getByRole('button', { name: '删除' }).click()

  await expect(pager(card)).toHaveCount(0)
  await expect(card.getByText('20 张', { exact: true })).toHaveCount(0)
  await expect(card.getByText('已选 1 / 20')).toBeVisible()
  expect((await callsOf(page)).slice(1)).toEqual([
    { arguments: { numbers: [1980] }, name: 'delete_video_tasks' },
    { arguments: { cursor: 'o20' }, name: 'app_get_video_task_drafts_view' },
    { arguments: {}, name: 'app_get_video_task_drafts_view' },
  ])
})

test('卡片底部的下拉浮层向上翻，不被裁掉', async ({ page }) => {
  const card = await openCard(page, { card: 'drafts', width: 720 })
  const item = draftItem(card, 1204)
  await item.getByRole('button', { name: '编辑' }).click()
  await item.getByRole('button', { name: '更多平台' }).click()
  const menu = card.getByRole('dialog', { name: '更多平台' })
  await expect(menu).toBeVisible()
  const frame = await page.locator('iframe').boundingBox()
  const box = await menu.boundingBox()
  if (frame === null || box === null) throw new Error('取不到浮层位置')
  expect(box.y).toBeGreaterThanOrEqual(frame.y)
  expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height)
})
