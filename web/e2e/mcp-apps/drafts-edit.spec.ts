import { callsOf, expect, hostLog, openCard, refusedResult, test } from './card-host'
import {
  actionBar,
  checkbox,
  draftItem,
  draftStore,
  expandedRows,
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
  await expect(actionBar(card).getByRole('button', { name: '删除' })).toBeDisabled()
  await expect(actionBar(card).getByRole('button', { name: '清空选择' })).toBeDisabled()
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

test('列表入口编辑中：翻页、全选本页、批量删除与提交都不可用；取消后恢复', async ({ page }) => {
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
    card.getByRole('button', { name: '全选本页' }),
    actionBar(card).getByRole('button', { name: '删除' }),
    card.getByRole('button', { name: '提交 1 条需求' }),
  ]
  for (const control of locked) await expect(control).toBeDisabled()
  await draftItem(card, 1999).getByRole('button', { name: '取消' }).click()
  for (const control of locked) await expect(control).toBeEnabled()
  await expect(pager(card)).toContainText('1–20')
})

test('编辑时补查没读到的颜色，颜色用商品库的原值；加一款，点选加手填颜色，保存带上新商品', async ({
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
  await colors.getByRole('textbox', { name: '颜色' }).fill('navy、Wine Red')
  await colors.getByRole('textbox', { name: '颜色' }).press('Enter')
  await expect(colors.getByRole('checkbox', { name: 'NAVY' })).toBeChecked()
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
        { color: 'Wine Red', style_no: 'D4004' },
      ],
    },
    number: 1204,
  })
})

test('展开里删除一张：在底部栏里确认，成功后移除；同步上下文失败时不重发删除', async ({ page }) => {
  const card = await openCard(page, { card: 'drafts', modelContext: 'reject' })
  const item = draftItem(card, 1204)
  await item.getByRole('button', { name: '删除' }).click()
  const confirm = item.getByRole('alertdialog', { name: '删除这张草稿？' })
  await expect(confirm).toContainText('删除后无法恢复')
  await confirm.getByRole('button', { name: '取消' }).click()
  await expect(confirm).toBeHidden()
  expect(await callsOf(page)).toEqual([])

  await item.getByRole('button', { name: '删除' }).click()
  await confirm.getByRole('button', { name: '删除' }).click()
  await expect(item).toBeHidden()
  await expect(card.getByRole('button', { name: '提交 1 条需求' })).toBeVisible()
  const log = await hostLog(page)
  expect(log.calls).toEqual([{ arguments: { numbers: [1204] }, name: 'delete_video_tasks' }])
  expect(log.contexts).toEqual(['用户在卡片上完成了以下操作：\n#1204 已删除'])
})

test('跨页批量删除：确认后一次删掉，离开列表并按当前页重新读取，底部写结果', async ({ page }) => {
  const all = manyDrafts(47)
  const card = await openDrafts(page, {
    drafts: all.slice(0, 20),
    entry: 'list',
    next: 'o20',
    respond: draftStore(all).respond,
  })
  await checkbox(card, 2000).click()
  await card.getByRole('button', { name: '下一页' }).click()
  await expect(pager(card)).toContainText('21–40')
  await checkbox(card, 1980).click()
  const bar = actionBar(card)
  await bar.getByRole('button', { name: '删除' }).click()
  await expect(bar).toContainText('删除 2 张草稿？')
  await expect(bar).toContainText('删除后无法恢复')
  // 等确认时不能改勾选
  await expect(checkbox(card, 1979)).toBeDisabled()
  await bar.getByRole('button', { name: '取消' }).click()
  await expect(bar).toContainText('已选 2 张')

  await bar.getByRole('button', { name: '删除' }).click()
  await bar.getByRole('button', { name: '删除' }).click()
  await expect(card.getByRole('status').filter({ hasText: '已删除 2 张草稿' })).toBeVisible()
  await expect(draftItem(card, 1980)).toHaveCount(0)
  await expect(card.getByRole('checkbox', { checked: true })).toHaveCount(0)
  expect((await callsOf(page)).slice(1)).toEqual([
    { arguments: { numbers: [2000, 1980] }, name: 'delete_video_tasks' },
    { arguments: { cursor: 'o20' }, name: 'app_get_video_task_drafts_view' },
  ])
  expect((await hostLog(page)).contexts.at(-1)).toBe(
    '用户在卡片上完成了以下操作：\n#2000 已删除\n#1980 已删除',
  )
})

test('批量删除整批被拒：写出是哪一张和原因，可接着删除其余的', async ({ page }) => {
  const message = '这张单已提交，不能按草稿删除'
  let refused = false
  const card = await openCard(page, {
    card: 'drafts',
    respond: (name) => {
      if (name !== 'delete_video_tasks' || refused) return null
      refused = true
      return refusedResult(message, [{ code: 'task_not_draft', message, number: 1205 }])
    },
  })
  const bar = actionBar(card)
  await bar.getByRole('button', { name: '删除' }).click()
  await bar.getByRole('button', { name: '删除' }).click()
  await expect(bar).toContainText('A1001 不能删除')
  await expect(bar).toContainText(message)
  await expect(expandedRows(card)).toHaveCount(2)

  await bar.getByRole('button', { name: '删除其余 1 张' }).click()
  await expect(draftItem(card, 1204)).toHaveCount(0)
  await expect(draftItem(card, 1205)).toBeVisible()
  const deletes = (await callsOf(page)).filter((call) => call.name === 'delete_video_tasks')
  expect(deletes.map((call) => call.arguments)).toEqual([
    { numbers: [1205, 1204] },
    { numbers: [1204] },
  ])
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
  await expect(actionBar(card)).toContainText('已选 2 张')
  await toggleRow(card, 1980)
  const item = draftItem(card, 1980)
  await item.getByRole('button', { name: '删除' }).click()
  await item.getByRole('alertdialog').getByRole('button', { name: '删除' }).click()

  await expect(pager(card)).toHaveCount(0)
  await expect(card.getByText('20 张', { exact: true })).toBeVisible()
  await expect(actionBar(card)).toContainText('已选 1 张')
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
