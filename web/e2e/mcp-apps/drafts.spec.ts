import {
  type Card,
  callsOf,
  errorResult,
  expect,
  hostLog,
  openCard,
  sample,
  test,
  textResult,
} from './card-host'

type Draft = {
  number: number
  status: string
  stage: string
  stage_label: string
  title: string | null
}
const DRAFTS = sample<{ drafts: Draft[] }>('drafts').drafts

const draftItem = (card: Card, number: number) =>
  card.getByRole('listitem', { name: `草稿 #${number}` })

/** 提交后各单的视图：状态改为待认领，带正式标题。 */
const submittedView = (numbers: number[]) => ({
  drafts: DRAFTS.filter((draft) => numbers.includes(draft.number)).map((draft) => ({
    ...draft,
    stage: 'submitted',
    stage_label: '待认领',
    status: 'submitted',
    title: `20261215_DREAM PAIRS_A1001_TikTok_${draft.number}_US`,
  })),
  offset: 0,
  previous_cursor: null,
  next_cursor: null,
  can_write: true,
  generated_at: new Date().toISOString(),
})

test('带新鲜视图出卡时直接渲染，不调任何工具；已提交的单只读', async ({ page }) => {
  const card = await openCard(page, { card: 'drafts' })
  await expect(draftItem(card, 1205)).toContainText('A1001')
  await expect(draftItem(card, 1204)).toContainText('C3003')
  const submitted = card.getByRole('listitem', { name: '需求单 #1203' })
  await expect(submitted).toContainText('20261215_DREAM PAIRS_A1001_TikTok_1203_US')
  await expect(submitted.getByRole('button')).toHaveCount(0)
  await expect(card.getByRole('button', { name: '提交 2 条需求' })).toBeEnabled()
  expect(await callsOf(page)).toEqual([])
})

test('出卡结果没带视图时，按结果里的编号取草稿视图', async ({ page }) => {
  const shown = DRAFTS.map(({ number, stage, stage_label, status }) => ({
    number,
    products: [],
    stage,
    stage_label,
    status,
  }))
  const card = await openCard(page, {
    card: 'drafts',
    toolInput: {},
    toolResult: textResult({ drafts: shown }),
  })
  await expect(draftItem(card, 1205)).toBeVisible()
  expect(await callsOf(page)).toEqual([
    { arguments: { numbers: [1205, 1204, 1203] }, name: 'app_get_video_task_drafts_view' },
  ])
})

test('编辑只发改动过的字段，清空视频时长传 null，成功后刷新这一张并同步上下文', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'drafts' })
  const item = draftItem(card, 1205)
  await item.getByRole('button', { name: '编辑' }).click()
  await item.getByLabel('需求描述').fill('开场给鞋面特写')
  await item.getByLabel('视频时长').fill('')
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

test('有草稿在编辑时不能整卡提交，其他草稿不能编辑或删除；保存后恢复提交', async ({ page }) => {
  const card = await openCard(page, { card: 'drafts' })
  const item = draftItem(card, 1204)
  await item.getByRole('button', { name: '编辑' }).click()
  await item.getByLabel('视频时长').fill('30')

  await expect(card.getByRole('button', { name: /^提交/ })).toHaveCount(0)
  const other = draftItem(card, 1205)
  await expect(other.getByRole('button', { name: '编辑' })).toBeDisabled()
  await expect(other.getByRole('button', { name: '删除' })).toBeDisabled()
  await expect(other.getByRole('checkbox', { name: '选择 #1205' })).toBeEnabled()

  await item.getByRole('button', { name: '保存修改' }).click()
  await expect(card.getByRole('button', { name: '提交 2 条需求' })).toBeEnabled()
  const calls = await callsOf(page)
  expect(calls.map((call) => call.name)).toEqual([
    'lookup_video_task_style',
    'update_video_task_draft',
    'app_get_video_task_drafts_view',
  ])
  expect(calls[1]?.arguments).toEqual({ changes: { duration_seconds: 30 }, number: 1204 })
})

test('编辑时补查没读到的颜色；添加款号后从它的颜色里选，保存带上新商品', async ({ page }) => {
  const card = await openCard(page, { card: 'drafts' })
  const item = draftItem(card, 1204)
  await item.getByRole('button', { name: '编辑' }).click()
  // C3003 在视图里没有颜色，打开表单时补查
  await expect(item.getByRole('radiogroup', { name: 'C3003 的颜色' })).toBeVisible()
  await item.getByLabel('款号').fill('d4004')
  await item.getByRole('button', { name: '添加款号' }).click()
  const colors = item.getByRole('radiogroup', { name: 'D4004 的颜色' })
  await colors.getByRole('radio', { name: 'WHITE' }).click()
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
  expect(log.calls).toEqual([{ arguments: { number: 1204 }, name: 'delete_video_task_draft' }])
  expect(log.contexts).toEqual(['用户在卡片上完成了以下操作：\n#1204 已删除'])
})

test('勾选的草稿一次提交，成功后变为只读行并同步各单结果', async ({ page }) => {
  const card = await openCard(page, {
    card: 'drafts',
    respond: (name, args) =>
      name === 'app_get_video_task_drafts_view'
        ? textResult(submittedView(args['numbers'] as number[]))
        : null,
  })
  await draftItem(card, 1204).getByRole('checkbox', { name: '选择 #1204' }).click()
  await card.getByRole('button', { name: '提交 1 条需求' }).click()

  const row = card.getByRole('listitem', { name: '需求单 #1205' })
  await expect(row).toContainText('20261215_DREAM PAIRS_A1001_TikTok_1205_US')
  await expect(row).toContainText('待认领')
  await expect(draftItem(card, 1204)).toBeVisible()
  const log = await hostLog(page)
  expect(log.calls).toEqual([
    { arguments: { numbers: [1205] }, name: 'submit_video_task_drafts' },
    { arguments: { numbers: [1205] }, name: 'app_get_video_task_drafts_view' },
  ])
  expect(log.contexts).toEqual([
    '用户在卡片上完成了以下操作：\n#1205 已提交，标题 20261215_DREAM PAIRS_A1001_TikTok_1205_US，状态 待认领',
  ])
})

test('提交成功但没取到新视图时，按提交结果显示只读行并如实说明', async ({ page }) => {
  const card = await openCard(page, {
    card: 'drafts',
    respond: (name) =>
      name === 'app_get_video_task_drafts_view' ? errorResult('服务暂时不可用') : null,
  })
  await draftItem(card, 1204).getByRole('checkbox', { name: '选择 #1204' }).click()
  await card.getByRole('button', { name: '提交 1 条需求' }).click()

  await expect(card.getByText('已提交，暂时没有取到最新状态')).toBeVisible()
  const row = card.getByRole('listitem', { name: '需求单 #1205' })
  await expect(row).toContainText('20261215_DREAM PAIRS_A1001_TikTok_1205_US')
  await expect(row).toContainText('待认领')
  await expect(card.getByRole('button', { name: '提交需求' })).toBeDisabled()
})

test('整批被拒时报错原样常驻，并重新取视图；关闭后才消失', async ({ page }) => {
  const rejection = '以下需求单未提交：\n#1204：期望交付日期不能早于今天'
  const card = await openCard(page, {
    card: 'drafts',
    respond: (name) => (name === 'submit_video_task_drafts' ? errorResult(rejection) : null),
  })
  await card.getByRole('button', { name: '提交 2 条需求' }).click()
  const alert = card.getByRole('alert')
  await expect(alert).toContainText(rejection)
  await expect
    .poll(async () => (await callsOf(page)).map((call) => call.name))
    .toEqual(['submit_video_task_drafts', 'app_get_video_task_drafts_view'])
  // 刷新之后仍在，等用户处理
  await expect(card.getByRole('button', { name: '提交 2 条需求' })).toBeEnabled()
  await expect(alert).toContainText(rejection)
  await card.getByRole('button', { name: '关闭' }).click()
  await expect(alert).toBeHidden()
  expect((await hostLog(page)).contexts).toEqual([])
})

test('卡片底部的下拉浮层向上翻，不被裁掉', async ({ page }) => {
  const card = await openCard(page, { card: 'drafts', width: 720 })
  const item = draftItem(card, 1204)
  await item.getByRole('button', { name: '编辑' }).click()
  await item.getByRole('button', { name: '选择使用平台' }).click()
  const menu = card.getByRole('menu')
  await expect(menu).toBeVisible()
  const frame = await page.locator('iframe').boundingBox()
  const box = await menu.boundingBox()
  if (frame === null || box === null) throw new Error('取不到浮层位置')
  expect(box.y).toBeGreaterThanOrEqual(frame.y)
  expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height)
})
