import {
  type Card,
  callsOf,
  expect,
  horizontalOverflow,
  openCard,
  test,
  textResult,
} from './card-host'
import { versionButton } from './task-detail-views'
import {
  DELIVERED,
  LIST,
  MULTI,
  PRODUCING,
  SUBMITTED,
  WITHDRAWN,
  filterOf,
  rowItem,
  undeliveredView,
} from './task-list-views'

// 需求查询卡：行的内容与行内展开
test.use({ timezoneId: 'Asia/Shanghai' })

/** 没交付过的单按行的状态给详情，交付过的用样例详情。 */
const detailRespond = (name: string, args: Record<string, unknown>) => {
  if (name !== 'app_get_video_task_view') return null
  const row = LIST.tasks.find((each) => each.number === args['number'])
  return row === undefined || row.latest_delivery_file_name !== null
    ? null
    : textResult({ ...undeliveredView(row) })
}

const expand = async (card: Card, number: number) => {
  await rowItem(card, number).getByRole('button', { expanded: false }).click()
  return rowItem(card, number)
}

test('名称取最新一版交付文件名（去掉扩展名），没有交付时取正式标题；下一行是编号、品牌与 CT', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'task-list' })
  const delivered = rowItem(card, DELIVERED.number)
  await expect(delivered.getByTitle('20261215_DREAM PAIRS_A1001_TikTok_1108_US_V1')).toBeVisible()
  await expect(delivered).toContainText('#1108 · DREAM PAIRS · EXC')
  const submitted = rowItem(card, SUBMITTED.number)
  await expect(submitted.getByTitle('20261215_DREAM PAIRS_A1001_TikTok_1112_US')).toBeVisible()
})

test('多款的单：封面按款叠放最多三张，名称后写「N 款」', async ({ page }) => {
  const card = await openCard(page, { card: 'task-list' })
  const multi = rowItem(card, MULTI.number)
  const name = '20261215_DREAM PAIRS_A1001_TikTok_1104_US_V1'
  await expect(multi.getByRole('img', { name: `${name} 的封面` }).locator('img')).toHaveCount(3)
  await expect(multi.getByText('5 款', { exact: true })).toBeVisible()
  await expect(rowItem(card, DELIVERED.number).getByText(/款$/)).toHaveCount(0)
})

test('宽时一行写全交付内容、投放、制作人、状态与期望交付日；没有制作人时写「—」', async ({
  page,
}) => {
  await page.setViewportSize({ height: 900, width: 1200 })
  const card = await openCard(page, { card: 'task-list', width: 1100 })
  const producing = rowItem(card, PRODUCING.number).getByRole('button')
  for (const text of ['成片', 'AI', 'TikTok', '美国', '李四', '进行中', '12/28 周一']) {
    await expect(producing.getByText(text, { exact: true })).toBeVisible()
  }
  await expect(
    rowItem(card, SUBMITTED.number).getByRole('button').getByText('—', { exact: true }),
  ).toBeVisible()
})

test('点开一行才取详情；同一时间只展开一行，再点收起', async ({ page }) => {
  const card = await openCard(page, { card: 'task-list', respond: detailRespond })
  expect(await callsOf(page)).toEqual([])
  await expand(card, DELIVERED.number)
  await expect(versionButton(card)).toBeVisible()
  await expand(card, PRODUCING.number)
  await expect(card.getByRole('button', { expanded: true })).toHaveCount(1)
  await expect(
    rowItem(card, DELIVERED.number).getByRole('button', { expanded: false }),
  ).toBeVisible()

  await rowItem(card, PRODUCING.number).getByRole('button', { expanded: true }).click()
  await expect(card.getByRole('button', { expanded: true })).toHaveCount(0)
  await expect(card.getByRole('list', { name: '当前进度' })).toHaveCount(0)
  expect(await callsOf(page)).toEqual([
    { arguments: { number: DELIVERED.number }, name: 'app_get_video_task_view' },
    { arguments: { number: PRODUCING.number }, name: 'app_get_video_task_view' },
  ])
})

test('已交付的单展开：名称只在行上出现一次，顶上一行写交付概要、这一版的状态与版本下拉，下面是视频', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'task-list', respond: detailRespond })
  const row = await expand(card, DELIVERED.number)
  await expect(versionButton(card)).toHaveText('第 2 版 · 最新')
  await expect(row.getByText('交付视频 · 李四 · 12/18 17:00', { exact: true })).toBeVisible()
  // 行上是视图给的需求单状态，展开区头部是这一版的状态，两处都是「待验收」
  await expect(
    row.getByRole('button', { expanded: true }).getByText('待验收', { exact: true }),
  ).toBeVisible()
  await expect(row.getByText('待验收', { exact: true })).toHaveCount(2)
  await expect(row.getByRole('group', { name: /^播放器/ })).toBeVisible()
  await expect(row.getByTitle(/^20261215_DREAM PAIRS_A1001_TikTok_\d+_US/)).toHaveCount(1)
  await expect(row.getByRole('img', { name: /的封面$/ })).toHaveCount(1)
  await expect(row.getByRole('heading', { level: 2 })).toHaveCount(0)
  await expect(row.getByRole('list', { name: '当前进度' })).toHaveCount(0)
})

test('未交付的单展开：没有头部、视频与版本下拉，最后是当前进度并标出所在的一步', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'task-list', respond: detailRespond })
  for (const [row, step] of [
    [SUBMITTED, '待认领'],
    [PRODUCING, '进行中'],
  ] as const) {
    const item = await expand(card, row.number)
    const progress = item.getByRole('list', { name: '当前进度' })
    await expect(progress.getByRole('listitem')).toHaveText([
      '待认领',
      '进行中',
      '待验收',
      '已验收',
    ])
    await expect(progress.locator('[aria-current="step"]')).toHaveText(step)
    await expect(item.getByTitle(row.title ?? '')).toHaveCount(1)
    await expect(item.getByRole('group', { name: /^播放器/ })).toHaveCount(0)
    await expect(versionButton(card)).toHaveCount(0)
    await expect(item.getByRole('heading', { level: 2 })).toHaveCount(0)
    await expect(item.getByRole('definition').first()).toBeVisible()
  }
})

test('已撤回的单展开没有当前进度', async ({ page }) => {
  const card = await openCard(page, { card: 'task-list', respond: detailRespond })
  await filterOf(card, '已撤回').click()
  const item = await expand(card, WITHDRAWN.number)
  await expect(item.getByRole('definition').first()).toBeVisible()
  await expect(item.getByRole('list', { name: '当前进度' })).toHaveCount(0)
})

test('360 宽时没有横向溢出：筛选完整落在卡片里，展开已交付的单也一样', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 400 })
  const card = await openCard(page, { card: 'task-list', width: 360 })
  const surface = await card.getByRole('region', { name: '我的需求' }).boundingBox()
  const last = await filterOf(card, '已撤回').boundingBox()
  if (surface === null || last === null) throw new Error('拿不到卡片或筛选项的位置')
  expect(last.x + last.width).toBeLessThanOrEqual(surface.x + surface.width)
  expect(await horizontalOverflow(page)).toBe(0)

  await expand(card, DELIVERED.number)
  await expect(versionButton(card)).toBeVisible()
  expect(await horizontalOverflow(page)).toBe(0)
  const picker = await versionButton(card).boundingBox()
  if (picker === null) throw new Error('拿不到版本下拉的位置')
  expect(picker.x + picker.width).toBeLessThanOrEqual(surface.x + surface.width)
})
