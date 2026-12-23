import { expect, horizontalOverflow, openCard, test } from './card-host'
import {
  DETAIL,
  type Delivery,
  V1,
  V2,
  acceptedView,
  changesRequestedView,
  detailView,
  openDetail,
  redeliveredView,
  taskName,
  versionOf,
  versions,
} from './task-detail-views'

// 需求详情卡：版本切换、各版修改意见与进度
test.use({ timezoneId: 'Asia/Shanghai' })

const V1_FEEDBACK = '背景换成白色，结尾加上品牌标识。'

test('默认看最新一版；切到 V1 换成那一版的视频，不能验收，切回来又可以；修改意见一直都在', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'task-review' })
  const feedback = card.getByRole('note', { name: '第 1 版的修改意见' })
  await expect(versionOf(card, 2)).toBeChecked()
  await expect(card.getByRole('button', { name: /^播放 .*_V2\.mp4$/ })).toBeVisible()
  await expect(feedback).toContainText(V1_FEEDBACK)

  await versionOf(card, 1).click()
  await expect(card.getByRole('button', { name: /^播放 .*_V1\.mp4$/ })).toBeVisible()
  await expect(feedback).toBeVisible()
  await expect(card.getByRole('button', { name: '验收通过' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: '提修改意见' })).toHaveCount(0)

  await versionOf(card, 2).click()
  await expect(card.getByRole('button', { name: '验收通过' })).toBeVisible()
})

test('V2 又被提意见：各版的意见新的在前，状态下写要再交的第几版', async ({ page }) => {
  const card = await openDetail(page, changesRequestedView('片尾的多色同框再延长一秒。'))
  const notes = card.getByRole('note', { name: /的修改意见$/ })
  await expect(notes).toHaveCount(2)
  await expect(notes.first()).toHaveAccessibleName('第 2 版的修改意见')
  await expect(notes.first()).toContainText('片尾的多色同框再延长一秒。')
  await expect(notes.last()).toContainText(V1_FEEDBACK)
  await expect(card.getByText('待修改', { exact: true })).toBeVisible()
  await expect(card.getByText('第 3 版', { exact: true })).toBeVisible()
  await expect(card.getByRole('button', { name: '验收通过' })).toHaveCount(0)
})

test('中间有撤回的版本：各版连着列出，默认看 V3 可以验收，已撤回的 V2 只能看', async ({ page }) => {
  const card = await openDetail(page, redeliveredView())
  const history = card.getByRole('list', { name: '各版交付' }).getByRole('listitem')
  await expect(history).toHaveText([
    '第 3 版待验收12/19 17:00 交付',
    '第 2 版李四撤回了这次交付12/18 17:00 交付18:20 撤回',
    `第 1 版${V1_FEEDBACK}12/17 17:00 交付20:00 提出意见`,
  ])
  // 版本号在内容左边：组件没列进 card.css 的 @source 时样式缺失，会各占一行
  const label = await history.last().getByText('第 1 版', { exact: true }).boundingBox()
  const feedback = await history.last().getByRole('note').boundingBox()
  if (label === null || feedback === null) throw new Error('拿不到版本号或意见的位置')
  expect(label.x + label.width).toBeLessThan(feedback.x)
  await expect(versionOf(card, 3)).toBeChecked()
  await expect(card.getByRole('button', { name: '验收通过' })).toBeVisible()
  await versionOf(card, 2).click()
  await expect(card.getByRole('button', { name: '验收通过' })).toHaveCount(0)
})

test('V2 验收后：进度写验收时间，没有操作入口', async ({ page }) => {
  const card = await openDetail(page, acceptedView())
  await expect(card.getByText('已验收', { exact: true })).toBeVisible()
  await expect(card.getByRole('list', { name: '进度' })).toContainText('验收12/20 18:00')
  await versionOf(card, 1).click()
  await expect(card.getByRole('button', { name: '验收通过' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: '提修改意见' })).toHaveCount(0)
})

test('只有交付链接的一版写出链接，没有播放', async ({ page }) => {
  const card = await openDetail(page, detailView({ deliveries: [V1, { ...V2, video: null }] }))
  const delivered = card.getByRole('region', { name: '交付视频' })
  await expect(delivered.getByRole('button', { name: '打开交付链接' })).toHaveText(
    'drive.example.test/share/v2',
  )
  await expect(delivered.getByRole('button', { name: /^播放/ })).toHaveCount(0)

  await versionOf(card, 1).click()
  await expect(delivered.getByRole('button', { name: /^播放/ })).toBeVisible()
})

test('360 宽、六版：版本切换完整落在卡片里', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 400 })
  const deliveries = Array.from({ length: 6 }, (_, at): Delivery => ({
    ...V2,
    outcome: at < 5 ? 'withdrawn' : null,
    outcome_label: at < 5 ? '已撤回' : '待验收',
    version: at + 1,
  }))
  const card = await openDetail(page, detailView({ deliveries, version: 6 }), { width: 360 })
  await expect(versions(card).getByRole('radio')).toHaveCount(6)
  expect(await horizontalOverflow(page)).toBe(0)
  await versionOf(card, 1).click()
  await expect(versionOf(card, 1)).toBeChecked()
  expect(await horizontalOverflow(page)).toBe(0)
})

test('还没有交付：左边是素材，没有视频与版本，进度标出所在的一步', async ({ page }) => {
  const card = await openDetail(
    page,
    detailView({
      deliveries: [],
      stage: 'producing',
      stage_label: '制作中',
      status: 'producing',
      version: null,
    }),
  )
  await expect(taskName(card)).toBeVisible()
  await expect(card.getByText('制作中', { exact: true })).toBeVisible()
  await expect(card.getByRole('region', { name: '交付视频' })).toHaveCount(0)
  await expect(card.getByRole('group', { name: 'A1001 BLACK' }).getByRole('button')).toHaveCount(
    DETAIL.products[0]?.image_urls.length ?? 0,
  )
  await expect(card.locator('[aria-current="step"]')).toContainText('交付')
  await expect(card.getByRole('button', { name: '验收通过' })).toHaveCount(0)
})
