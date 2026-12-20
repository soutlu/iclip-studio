import type { Page } from '@playwright/test'
import { callsOf, errorResult, expect, hostLog, openCard, refusedResult, test } from './card-host'
import {
  checkbox,
  draftItem,
  draftStore,
  draftsResult,
  manyDrafts,
  openDrafts,
  pager,
  samplesIn,
  submittedOf,
} from './drafts-views'

// 需求草稿卡：整批提交、被拒时的逐张问题、成功与结果不明

type Respond = NonNullable<Parameters<typeof openDrafts>[1]['respond']>

const ALL = manyDrafts(47)

const REFUSED_TEXT = [
  '本批需求单未提交，请处理提示的问题后重试',
  '#1999：期望交付日不能早于今天',
  '#1979：请填写需求描述',
].join('\n')

const openList = (page: Page, respond: (store: ReturnType<typeof draftStore>) => Respond) => {
  const store = draftStore(ALL)
  return openDrafts(page, {
    drafts: ALL.slice(0, 20),
    entry: 'list',
    next: 'o20',
    respond: respond(store),
  })
}

const submitCalls = async (page: Page) =>
  (await callsOf(page)).filter((call) => call.name === 'submit_video_task_drafts')

/** 编号为 number 的草稿提交后给模型的那一行。 */
const submittedLine = (number: number) =>
  `#${number} 已提交，标题 20261215_DREAM PAIRS_A1001_TikTok_${number}_US，状态 待认领`

test('提交 4 张其中 2 张有问题：一张都没提交，勾选保留，两张标上后端的话并展开当前页那张；别页那张从提示条的「查看已选」看，改好保存后去掉标记', async ({
  page,
}) => {
  const refusal = refusedResult(REFUSED_TEXT, [
    { code: 'validation_failed', message: '期望交付日不能早于今天', number: 1999 },
    { code: 'validation_failed', message: '请填写需求描述', number: 1979 },
  ])
  const card = await openList(
    page,
    (store) => (name, args) =>
      name === 'submit_video_task_drafts' ? refusal : store.respond(name, args),
  )
  await checkbox(card, 2000).click()
  await checkbox(card, 1999).click()
  await card.getByRole('button', { name: '下一页' }).click()
  await checkbox(card, 1980).click()
  await checkbox(card, 1979).click()
  await card.getByRole('button', { name: '提交 4 条需求' }).click()

  await expect(card.getByText('2 张需调整')).toBeVisible()
  await expect(checkbox(card, 1980)).toBeChecked()
  await expect(checkbox(card, 1979)).toBeChecked()
  const here = draftItem(card, 1979)
  await expect(here.locator('button[aria-expanded]')).toHaveAttribute('aria-expanded', 'true')
  await expect(here.locator('button[aria-expanded]')).toContainText('请填写需求描述')
  await expect(pager(card)).toContainText('21–40')
  expect(await submitCalls(page)).toHaveLength(1)

  // 别页那张不在眼前，提示条上给「查看已选」
  const banner = card.getByText('2 张需调整').locator('..')
  await banner.getByRole('button', { name: '查看已选' }).click()
  await expect(card.getByRole('heading', { level: 1 })).toContainText('已选草稿')
  const there = draftItem(card, 1999)
  await expect(there.locator('button[aria-expanded]')).toHaveAttribute('aria-expanded', 'true')
  await expect(there.locator('button[aria-expanded]')).toContainText('期望交付日不能早于今天')
  await expect(draftItem(card, 1979)).toContainText('请填写需求描述')

  await there.getByRole('button', { name: '编辑' }).click()
  await expect(card.getByRole('button', { name: '提交 4 条需求' })).toBeDisabled()
  // 编辑中不能离开这一批，免得编辑区不在眼前而整卡仍被锁住
  await expect(card.getByRole('button', { name: '返回列表' })).toBeDisabled()
  await there.getByLabel('需求描述').fill('补上的需求描述')
  await there.getByRole('button', { name: '保存修改' }).click()
  await expect(there.getByRole('button', { name: '编辑' })).toBeVisible()
  await expect(there).not.toContainText('期望交付日不能早于今天')
  await expect(card.getByText('1 张需调整')).toBeVisible()
  await expect(card.getByRole('button', { name: '提交 4 条需求' })).toBeEnabled()
  expect(await submitCalls(page)).toHaveLength(1)
})

test('列表入口提交成功：已提交的离开列表，勾选清空，有结果说明；「查看本批」是只读行，可返回列表', async ({
  page,
}) => {
  const card = await openList(page, (store) => store.respond)
  await checkbox(card, 2000).click()
  await checkbox(card, 1999).click()
  await card.getByRole('button', { name: '提交 2 条需求' }).click()

  await expect(card.getByRole('status').filter({ hasText: '已提交 2 条需求' })).toBeVisible()
  await expect(draftItem(card, 2000)).toHaveCount(0)
  await expect(draftItem(card, 1999)).toHaveCount(0)
  await expect(pager(card)).toContainText('1–20')
  await expect(card.getByText('已选 0 / 20')).toBeVisible()
  expect((await hostLog(page)).contexts.at(-1)).toBe(
    ['用户在卡片上完成了以下操作：', submittedLine(2000), submittedLine(1999)].join('\n'),
  )

  await card.getByRole('button', { name: '查看本批' }).click()
  await expect(card.getByRole('heading', { level: 1 })).toContainText('本批需求')
  const row = draftItem(card, 2000)
  await expect(row).toHaveAccessibleName('需求单 #2000')
  await expect(row).toContainText('待认领')
  await expect(card.getByRole('checkbox')).toHaveCount(0)
  await card.getByRole('button', { name: '返回列表' }).click()
  await expect(pager(card)).toContainText('1–20')
  expect((await callsOf(page)).map((call) => call.arguments)).toEqual([
    { numbers: [2000, 1999] },
    {},
    { numbers: [2000, 1999] },
  ])
})

test('写入成功但重新读取失败：保留结果说明并给重新读取的入口，不重发提交', async ({ page }) => {
  let failing = false
  const card = await openList(page, (store) => (name, args) => {
    if (name === 'submit_video_task_drafts') failing = true
    if (name === 'app_get_video_task_drafts_view' && failing) {
      failing = false
      return errorResult('服务暂时不可用')
    }
    return store.respond(name, args)
  })
  await checkbox(card, 2000).click()
  await card.getByRole('button', { name: '提交 1 条需求' }).click()

  const alert = card.getByRole('alert').filter({ hasText: '已提交 1 条需求，列表暂时没有更新' })
  await expect(alert).toBeVisible()
  await alert.getByRole('button', { name: '重新读取' }).click()
  await expect(card.getByRole('status').filter({ hasText: '已提交 1 条需求' })).toBeVisible()
  await expect(draftItem(card, 2000)).toHaveCount(0)
  expect(await submitCalls(page)).toHaveLength(1)
})

test('提交调用本身出错：不重发，按编号读出这几张照实显示，已提交的同步给模型', async ({ page }) => {
  const card = await openList(page, (store) => (name, args) => {
    if (name !== 'submit_video_task_drafts') return store.respond(name, args)
    // 实际已经提交，但回复没有送到
    store.respond(name, args)
    throw new Error('宿主断开')
  })
  await checkbox(card, 2000).click()
  await checkbox(card, 1999).click()
  await card.getByRole('button', { name: '提交 2 条需求' }).click()

  await expect(card.getByText('没有收到提交结果，已按这几张的最新状态显示')).toBeVisible()
  await expect(card.getByRole('heading', { level: 1 })).toContainText('本批需求')
  await expect(draftItem(card, 2000)).toContainText('待认领')
  expect(await submitCalls(page)).toHaveLength(1)
  const calls = await callsOf(page)
  expect(calls[1]).toEqual({
    arguments: { numbers: [2000, 1999] },
    name: 'app_get_video_task_drafts_view',
  })
  expect((await hostLog(page)).contexts.at(-1)).toContain(submittedLine(1999))
  await card.getByRole('button', { name: '返回列表' }).click()
  await expect(draftItem(card, 2000)).toHaveCount(0)
})

test('新建入口勾选的草稿一次提交，成功后留在卡片上变为只读行并同步各单结果', async ({ page }) => {
  const card = await openCard(page, {
    card: 'drafts',
    respond: (name, args) =>
      name === 'app_get_video_task_drafts_view'
        ? draftsResult(samplesIn(args).map(submittedOf))
        : null,
  })
  await checkbox(card, 1204).click()
  await card.getByRole('button', { name: '提交 1 条需求' }).click()

  const row = draftItem(card, 1205)
  await expect(row).toHaveAccessibleName('需求单 #1205')
  await expect(row).toContainText('20261215_DREAM PAIRS_A1001_TikTok_1205_US')
  await expect(row).toContainText('待认领')
  await expect(draftItem(card, 1204)).toHaveAccessibleName('草稿 #1204')
  const log = await hostLog(page)
  expect(log.calls).toEqual([
    { arguments: { numbers: [1205] }, name: 'submit_video_task_drafts' },
    { arguments: { numbers: [1205] }, name: 'app_get_video_task_drafts_view' },
  ])
  expect(log.contexts).toEqual([
    '用户在卡片上完成了以下操作：\n#1205 已提交，标题 20261215_DREAM PAIRS_A1001_TikTok_1205_US，状态 待认领',
  ])
})

test('新建入口提交成功但没取到新视图时，按提交结果显示只读行并给重新读取的入口，不重发提交', async ({
  page,
}) => {
  let reads = 0
  const card = await openCard(page, {
    card: 'drafts',
    respond: (name, args) => {
      if (name !== 'app_get_video_task_drafts_view') return null
      reads += 1
      if (reads === 1) return errorResult('服务暂时不可用')
      return draftsResult(
        samplesIn(args).map((draft) => (draft.number === 1205 ? submittedOf(draft) : draft)),
      )
    },
  })
  await checkbox(card, 1204).click()
  await card.getByRole('button', { name: '提交 1 条需求' }).click()

  const alert = card.getByRole('alert').filter({ hasText: '已提交 1 条需求，暂时没有取到最新状态' })
  await expect(alert).toBeVisible()
  const row = draftItem(card, 1205)
  await expect(row).toContainText('20261215_DREAM PAIRS_A1001_TikTok_1205_US')
  await expect(row).toContainText('待认领')
  await expect(card.getByRole('button', { name: '提交需求' })).toBeDisabled()

  await alert.getByRole('button', { name: '重新读取' }).click()
  await expect(card.getByRole('status').filter({ hasText: '已提交 1 条需求' })).toBeVisible()
  await expect(card.getByRole('button', { name: '查看本批' })).toHaveCount(0)
  await expect(draftItem(card, 1205)).toHaveAccessibleName('需求单 #1205')
  await expect(draftItem(card, 1204)).toHaveAccessibleName('草稿 #1204')
  expect(await submitCalls(page)).toHaveLength(1)
})

test('整批被拒又没有逐张问题时，报错原样常驻并重新取视图，勾选保留；关闭后才消失', async ({
  page,
}) => {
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
