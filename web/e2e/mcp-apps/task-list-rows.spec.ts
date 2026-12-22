import {
  type Card,
  callsOf,
  expect,
  horizontalOverflow,
  openCard,
  test,
  textResult,
} from './card-host'
import { versionOf } from './task-detail-views'
import {
  CLAIMED,
  DELIVERED,
  LIST,
  PRODUCING,
  SUBMITTED,
  checkbox,
  filterOf,
  rowButton,
  rowItem,
  undeliveredView,
} from './task-list-views'

// 需求查询卡：行的内容与行内展开
test.use({ timezoneId: 'Asia/Shanghai' })

const LOCKED = '已开始制作，不能撤回或删除'

/** 没交付过的单按行的状态给详情，交付过的用样例详情。 */
const detailRespond = (name: string, args: Record<string, unknown>) => {
  if (name !== 'app_get_video_task_view') return null
  const row = LIST.tasks.find((each) => each.number === args['number'])
  return row === undefined || row.latest_version !== null
    ? null
    : textResult({ ...undeliveredView(row) })
}

const expand = async (card: Card, number: number) => {
  await rowButton(card, number).click()
  const panel = rowItem(card, number).getByRole('region', { name: '需求内容' })
  await expect(panel).toBeVisible()
  return panel
}

test('一行写全名称、业务线、投放、状态与期望交付；交付过的在状态下写第几版', async ({ page }) => {
  const card = await openCard(page, { card: 'task-list' })
  const delivered = rowItem(card, DELIVERED.number)
  await expect(delivered.getByTitle('20261215_DREAM PAIRS_A1001_TikTok_1108_US')).toBeVisible()
  await expect(delivered.getByRole('img', { name: 'TikTok' })).toBeVisible()
  for (const text of ['MKT', '美国', '待验收', '第 1 版', '12/28']) {
    await expect(delivered.getByText(text, { exact: true })).toBeVisible()
  }
  const submitted = rowItem(card, SUBMITTED.number)
  await expect(submitted.getByText('待认领', { exact: true })).toBeVisible()
  await expect(submitted.getByText(/^第 \d+ 版$/)).toHaveCount(0)
})

test('待认领、已认领的可以勾选，已经开始制作的是一把锁，交付之后什么都没有', async ({ page }) => {
  const card = await openCard(page, { card: 'task-list' })
  await expect(checkbox(card, SUBMITTED.number)).toBeEnabled()
  await expect(checkbox(card, CLAIMED.number)).toBeEnabled()
  const producing = rowItem(card, PRODUCING.number)
  await expect(producing.getByRole('checkbox')).toHaveCount(0)
  await expect(producing.getByRole('img', { name: LOCKED })).toBeVisible()
  const delivered = rowItem(card, DELIVERED.number)
  await expect(delivered.getByRole('checkbox')).toHaveCount(0)
  await expect(delivered.getByRole('img', { name: LOCKED })).toHaveCount(0)
})

test('点开一行才取详情；同一时间只展开一行，再点收起', async ({ page }) => {
  const card = await openCard(page, { card: 'task-list', respond: detailRespond })
  expect(await callsOf(page)).toEqual([])
  await expand(card, DELIVERED.number)
  await expand(card, PRODUCING.number)
  await expect(card.getByRole('region', { name: '需求内容' })).toHaveCount(1)
  await expect(rowButton(card, DELIVERED.number)).toHaveAttribute('aria-expanded', 'false')

  await rowButton(card, PRODUCING.number).click()
  await expect(rowButton(card, PRODUCING.number)).toHaveAttribute('aria-expanded', 'false')
  await expect(card.getByRole('region', { name: '需求内容' })).toHaveCount(0)
  expect(await callsOf(page)).toEqual([
    { arguments: { number: DELIVERED.number }, name: 'app_get_video_task_view' },
    { arguments: { number: PRODUCING.number }, name: 'app_get_video_task_view' },
  ])
})

test('待验收的单展开：左边是最新一版交付视频，右边是提交人与部门、描述、各版修改意见与进度', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'task-list', respond: detailRespond })
  const panel = await expand(card, DELIVERED.number)
  await expect(panel.getByRole('region', { name: '交付视频' })).toBeVisible()
  await expect(versionOf(card, 2)).toBeChecked()
  await expect(panel.getByRole('button', { name: /^播放 .*_V2\.mp4$/ })).toBeVisible()
  await expect(panel).toContainText('张三')
  await expect(panel).toContainText('内容中心')
  await expect(panel).toContainText('三十秒的上身效果，突出鞋底的缓震。')
  await expect(panel.getByRole('note', { name: '第 1 版的修改意见' })).toContainText(
    '背景换成白色，结尾加上品牌标识。',
  )
  const steps = panel.getByRole('list', { name: '进度' })
  await expect(steps.locator('[aria-current="step"]')).toContainText('验收')
  await expect(steps).toContainText('12/18 17:00')
  await expect(panel.getByRole('button', { name: '撤回' })).toHaveCount(0)
})

test('处理记录在展开里原位列出，从旧到新，提修改意见的写出原文；复制的是完整名称', async ({
  context,
  page,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const card = await openCard(page, { card: 'task-list', respond: detailRespond })
  const panel = await expand(card, DELIVERED.number)
  await panel.getByRole('button', { name: '处理记录' }).click()
  const records = panel.getByRole('list', { name: '处理记录' }).getByRole('listitem')
  await expect(records).toHaveCount(5)
  await expect(records.first()).toContainText('12/15 11:00')
  await expect(records.nth(3)).toContainText('背景换成白色，结尾加上品牌标识。')

  await panel.getByRole('button', { name: '复制名称' }).click()
  await expect(panel.getByRole('button', { name: '已复制' })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    '20261215_DREAM PAIRS_A1001_TikTok_1101_US',
  )
})

test('未交付的单展开：没有交付视频，左边是产品图与参考视频，进度标出所在的一步', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'task-list', respond: detailRespond })
  for (const [row, step] of [
    [SUBMITTED, '认领'],
    [CLAIMED, '制作'],
    [PRODUCING, '交付'],
  ] as const) {
    const panel = await expand(card, row.number)
    await expect(panel.locator('[aria-current="step"]')).toContainText(step)
    await expect(panel.getByRole('region', { name: '交付视频' })).toHaveCount(0)
    await expect(panel.getByRole('group', { name: 'A1001 BLACK' })).toBeVisible()
    await expect(panel.getByRole('group', { name: '参考视频' })).toBeVisible()
  }
})

test('360 宽时没有横向溢出：筛选完整落在卡片里，展开待验收的单也一样', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 400 })
  const card = await openCard(page, { card: 'task-list', width: 360 })
  const surface = await card.getByRole('region', { name: '我的需求' }).boundingBox()
  const last = await filterOf(card, '已验收').boundingBox()
  if (surface === null || last === null) throw new Error('拿不到卡片或筛选项的位置')
  expect(last.x + last.width).toBeLessThanOrEqual(surface.x + surface.width)
  expect(await horizontalOverflow(page)).toBe(0)

  const panel = await expand(card, DELIVERED.number)
  expect(await horizontalOverflow(page)).toBe(0)
  const accept = await panel.getByRole('button', { name: '验收通过' }).boundingBox()
  if (accept === null) throw new Error('拿不到按钮的位置')
  expect(accept.x + accept.width).toBeLessThanOrEqual(surface.x + surface.width)
})
