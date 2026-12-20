import { expect, openCard, test } from './card-host'
import {
  DETAIL,
  type Delivery,
  V1,
  V2,
  acceptedView,
  changesRequestedView,
  detailView,
  openDetail,
  pickVersion,
  redeliveredView,
  taskName,
  versionButton,
} from './task-detail-views'

// 需求详情卡：版本切换、修改意见与上一轮要求
test.use({ timezoneId: 'Asia/Shanghai' })

const V1_FEEDBACK = '背景换成白色，结尾加上品牌标识。'

test('V2 待验收时显示来自 V1 的修改要求（意见时间）；点「来自 V1」切到 V1，再回到最新一版', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'task-review' })
  const requirement = card.getByRole('region', { name: 'V2 修改要求' })
  await expect(requirement).toContainText(V1_FEEDBACK)
  // V1 在 12/17 17:00 交付、20:00 被提意见，显示的是意见时间
  await expect(requirement).toContainText('12/17 20:00')
  await expect(requirement).not.toContainText('17:00')

  await requirement.getByRole('button', { name: '来自 V1' }).click()
  await expect(versionButton(card)).toHaveText('第 1 版')
  const own = card.getByRole('region', { name: '对 V1 的修改意见' })
  await expect(own).toContainText(V1_FEEDBACK)
  await expect(card.getByRole('region', { name: /修改要求$/ })).toHaveCount(0)
  await expect(card.getByRole('button', { name: '验收通过' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: '提修改意见' })).toHaveCount(0)

  await own.getByRole('button', { name: '查看 V2' }).click()
  await expect(versionButton(card)).toHaveText('第 2 版 · 最新')
  await expect(card.getByRole('button', { name: '验收通过' })).toBeVisible()
})

test('V2 又被提意见：先是 V2 自己的意见，再是来自 V1 的上一轮要求', async ({ page }) => {
  const card = await openDetail(page, changesRequestedView('片尾的多色同框再延长一秒。'))
  const notes = card.getByRole('region', { name: /的修改意见$|修改要求$/ })
  await expect(notes).toHaveCount(2)
  await expect(notes.first()).toHaveAccessibleName('对 V2 的修改意见')
  await expect(notes.first()).toContainText('片尾的多色同框再延长一秒。')
  await expect(notes.first()).toContainText('12/20 18:00')
  await expect(notes.first().getByRole('button')).toHaveCount(0)
  await expect(notes.last()).toHaveAccessibleName('上一轮修改要求')
  await expect(notes.last()).toContainText(V1_FEEDBACK)
  await expect(notes.last().getByRole('button', { name: '来自 V1' })).toBeVisible()
  await expect(card.getByText('有修改意见', { exact: true })).toBeVisible()
})

test('中间有撤回的版本：V3 的要求来自 V1；看已撤回的 V2 不显示继承的要求', async ({ page }) => {
  const card = await openDetail(page, redeliveredView())
  const requirement = card.getByRole('region', { name: 'V3 修改要求' })
  await expect(requirement).toContainText(V1_FEEDBACK)
  await expect(requirement.getByRole('button', { name: '来自 V1' })).toBeVisible()

  await pickVersion(card, 2)
  await expect(card.getByText('已撤回', { exact: true })).toBeVisible()
  await expect(card.getByRole('region', { name: /修改要求$/ })).toHaveCount(0)
  await expect(card.getByRole('button', { name: '验收通过' })).toHaveCount(0)
})

test('V2 验收后：操作区写验收时间；回看 V1 仍是有修改意见，没有操作入口', async ({ page }) => {
  const card = await openDetail(page, acceptedView())
  await expect(card.getByText('V2 已验收 · 12/20 18:00')).toBeVisible()
  await expect(card.getByText('已验收', { exact: true })).toBeVisible()

  await pickVersion(card, 1)
  await expect(card.getByText('有修改意见', { exact: true })).toBeVisible()
  await expect(card.getByRole('region', { name: '对 V1 的修改意见' })).toBeVisible()
  await expect(card.getByText(/已验收 ·/)).toHaveCount(0)
  await expect(card.getByRole('button', { name: '验收通过' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: '提修改意见' })).toHaveCount(0)
})

test('切换版本时名称、实际时长、制作人、交付时间一起变；只有交付链接的一版用正式标题', async ({
  page,
}) => {
  // V1 的视频实际 28 秒，和下单时期望的 30 秒不同
  const v1 = { ...V1, video: V1.video && { ...V1.video, duration_ms: 28_000 } }
  const card = await openDetail(
    page,
    detailView({ deliveries: [v1, { ...V2, producer: '王五', video: null }] }),
  )
  await expect(taskName(card)).toHaveText('20261215_DREAM PAIRS_A1001_TikTok_1101_US')
  await expect(card.getByText('#1101 · 12/18 17:00 交付 · 王五', { exact: true })).toBeVisible()
  await expect(card.getByRole('group', { name: /^播放器/ })).toHaveCount(0)
  await expect(
    card.getByRole('button', { name: 'https://drive.example.test/share/v2' }),
  ).toBeVisible()

  await pickVersion(card, 1)
  await expect(taskName(card)).toHaveText('20261215_DREAM PAIRS_A1001_TikTok_1101_US_V1')
  await expect(
    card.getByText('#1101 · 12/17 17:00 交付 · 李四 · 28 秒', { exact: true }),
  ).toBeVisible()
  await expect(card.getByRole('group', { name: /^播放器/ })).toBeVisible()
})

test('版本下拉的菜单完整落在卡片里', async ({ page }) => {
  // 最矮的情形：各版只有交付链接，商品没有图，没有参考视频
  const deliveries = Array.from({ length: 6 }, (_, at): Delivery => ({
    ...V2,
    delivery_url: `https://drive.example.test/share/v${at + 1}`,
    outcome: at < 5 ? 'withdrawn' : null,
    outcome_label: at < 5 ? '已撤回' : '待验收',
    version: at + 1,
    video: null,
  }))
  const card = await openDetail(
    page,
    detailView({
      deliveries,
      description: '',
      products: DETAIL.products.map((product) => ({ ...product, image_urls: [] })),
      references: [],
      version: 6,
    }),
  )
  await versionButton(card).click()
  const menu = card.getByRole('menu')
  await expect(menu.getByRole('menuitemradio')).toHaveCount(6)
  const frame = await page.locator('iframe').boundingBox()
  const box = await menu.boundingBox()
  if (frame === null || box === null) throw new Error('拿不到卡片或菜单的位置')
  expect(box.y).toBeGreaterThanOrEqual(frame.y)
  expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height)
  expect(box.x).toBeGreaterThanOrEqual(frame.x)
  expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width)
  await menu.getByRole('menuitemradio', { name: /^第 1 版/ }).click()
  await expect(versionButton(card)).toHaveText('第 1 版')
})

test('还没有交付：头部是正式标题与需求单的阶段，没有视频与版本选择，保留进度信息，最后是当前进度', async ({
  page,
}) => {
  const card = await openDetail(
    page,
    detailView({
      deliveries: [],
      stage: 'producing',
      stage_label: '进行中',
      status: 'producing',
      version: null,
    }),
  )
  await expect(taskName(card)).toHaveText('20261215_DREAM PAIRS_A1001_TikTok_1101_US')
  await expect(card.getByText('#1101 · DREAM PAIRS · EXC', { exact: true })).toBeVisible()
  await expect(card.locator('header').getByText('进行中', { exact: true })).toBeVisible()
  await expect(versionButton(card)).toHaveCount(0)
  await expect(card.getByRole('group', { name: /^播放器/ })).toHaveCount(0)
  const specs = card.getByRole('definition')
  await expect(specs).toContainText(['李四'])
  await expect(card.getByRole('button', { name: '验收通过' })).toHaveCount(0)
  const progress = card.getByRole('list', { name: '当前进度' })
  await expect(progress.locator('[aria-current="step"]')).toHaveText('进行中')
})

test('已撤回、还没有交付的单没有当前进度', async ({ page }) => {
  const card = await openDetail(
    page,
    detailView({
      deliveries: [],
      stage: 'withdrawn',
      stage_label: '已撤回',
      status: 'withdrawn',
      version: null,
    }),
  )
  await expect(card.locator('header').getByText('已撤回', { exact: true })).toBeVisible()
  await expect(card.getByRole('list', { name: '当前进度' })).toHaveCount(0)
})
