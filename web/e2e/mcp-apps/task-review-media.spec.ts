import { type Card, expect, horizontalOverflow, hostLog, openCard, test } from './card-host'
import { DETAIL, detailView, openDetail, taskName } from './task-detail-views'

// 需求详情卡：产品图、参考视频与交付视频的查看，链接，窄屏

const SIXTEEN = Array.from(
  { length: 16 },
  (_, at) => `https://cdn.example.test/iclip/agent/uploads/a1001-${at + 1}.png`,
)

/** 第一款 A1001 有 16 张图。 */
const manyImagesView = () =>
  detailView({
    products: DETAIL.products.map((product, at) =>
      at === 0 ? { ...product, image_urls: SIXTEEN } : product,
    ),
  })

const tilesOf = (card: Card) => card.getByRole('button', { name: /^查看第 1 款商品的产品图/ })

test('一款 16 张图一次全部摆开，不用滚动', async ({ page }) => {
  const card = await openDetail(page, manyImagesView(), { width: 720 })
  await expect(tilesOf(card)).toHaveCount(16)
  await expect(tilesOf(card).last()).toBeVisible()
  expect(await horizontalOverflow(page)).toBe(0)
})

test('宿主不支持全屏时在面板里原位浏览这一款的全部图片，方向键走到最后一张，可收起；视频也原位播放', async ({
  page,
}) => {
  const card = await openDetail(page, manyImagesView(), { fullscreen: false, width: 720 })
  await tilesOf(card).nth(3).click()
  const browser = card.getByRole('group', { name: 'A1001 的图片' })
  await expect(browser).toContainText('A1001 · 4 / 16')
  await expect(browser).toBeFocused()
  for (let step = 0; step < 12; step += 1) await page.keyboard.press('ArrowRight')
  await expect(browser).toContainText('A1001 · 16 / 16')
  await expect(browser.getByRole('img', { name: 'A1001 的产品图 16' })).toBeVisible()
  expect((await hostLog(page)).displayModes).toEqual([])
  await expect(card.getByRole('dialog')).toHaveCount(0)
  await browser.getByRole('button', { name: '收起' }).click()
  await expect(browser).toBeHidden()

  await card.getByRole('button', { name: '播放参考视频 1' }).click()
  const player = card.getByRole('group', { name: '播放器：参考视频 1' })
  await expect(player).toBeVisible()
  await card.getByRole('button', { name: '收起' }).click()
  await expect(player).toBeHidden()
})

test('宿主支持全屏时先切到全屏，再在放大层里浏览这一款的全部图片；关闭后切回内嵌，宿主退出全屏也同步关闭', async ({
  page,
}) => {
  const card = await openDetail(page, manyImagesView())
  await tilesOf(card).first().click()
  const dialog = card.getByRole('dialog', { name: 'A1001' })
  await expect(dialog).toContainText('A1001 · 1 / 16')
  expect((await hostLog(page)).displayModes).toEqual(['fullscreen'])
  for (let step = 0; step < 15; step += 1) await page.keyboard.press('ArrowRight')
  await expect(dialog).toContainText('A1001 · 16 / 16')
  await expect(dialog.getByRole('img', { name: 'A1001 的产品图 16' })).toBeVisible()

  await dialog.getByRole('button', { exact: true, name: '关闭' }).click()
  await expect(dialog).toBeHidden()
  await expect
    .poll(async () => (await hostLog(page)).displayModes)
    .toEqual(['fullscreen', 'inline'])

  await tilesOf(card).first().click()
  await expect(dialog).toBeVisible()
  await page.evaluate(() => window.hostControl?.exitFullscreen())
  await expect(dialog).toBeHidden()
})

test('交付视频点了放大播放', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review' })
  await card.getByRole('button', { name: /^播放 .*_V2\.mp4$/ }).click()
  await expect(card.getByRole('dialog').getByRole('group', { name: /^播放器：/ })).toBeVisible()
  expect((await hostLog(page)).displayModes).toEqual(['fullscreen'])
})

test('360 宽时卡片没有横向溢出，名称完整显示', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 400 })
  const card = await openDetail(page, manyImagesView(), { width: 360 })
  await expect(taskName(card)).toHaveAttribute('title', '20261215_DREAM PAIRS_A1001_TikTok_1101_US')
  const surface = await card.getByRole('region', { name: '需求详情' }).boundingBox()
  const box = await taskName(card).boundingBox()
  if (surface === null || box === null) throw new Error('拿不到卡片或名称的位置')
  expect(box.x + box.width).toBeLessThanOrEqual(surface.x + surface.width)
  expect(await horizontalOverflow(page)).toBe(0)
})

test('参考视频：已转存的可以播放，正在转存有标记，转存失败悬停写明原因，点了由宿主打开原链接', async ({
  page,
}) => {
  const reference = { duration_ms: null, error: null }
  const card = await openDetail(
    page,
    detailView({
      references: [
        ...DETAIL.references,
        {
          ...reference,
          source_url: 'https://video.example.test/@shop/video/3',
          status: 'pending',
          url: 'https://cdn.example.test/references/pending.mp4',
        },
        {
          ...reference,
          error: '视频已删除或设为私密，无法转存',
          source_url: 'https://video.example.test/@shop/video/4',
          status: 'failed',
          url: 'https://cdn.example.test/references/failed.mp4',
        },
      ],
    }),
  )
  const references = card.getByRole('group', { name: '参考视频' })
  await expect(references.getByRole('button', { name: /^播放/ })).toHaveCount(1)
  await expect(references.getByRole('img', { name: '转存中' })).toBeVisible()

  await references.getByRole('button', { name: '打开参考视频 2的原链接' }).click()
  const failed = references.getByRole('button', { name: '打开参考视频 4的原链接' })
  await failed.hover()
  await expect(card.getByRole('tooltip')).toHaveText('视频已删除或设为私密，无法转存')
  await failed.click()
  await expect
    .poll(async () => (await hostLog(page)).links)
    .toEqual(['https://brief.example.test/brief.pdf', 'https://video.example.test/@shop/video/4'])
})

test('交付链接由宿主打开', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review' })
  await card.getByRole('button', { name: '打开交付链接' }).click()
  await expect
    .poll(async () => (await hostLog(page)).links)
    .toEqual(['https://drive.example.test/share/v2'])
})

test('宿主不能打开链接时，交付与参考视频的地址写成文字', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review', openLinks: false })
  await expect(card.getByText('https://drive.example.test/share/v2')).toBeVisible()
  await expect(card.getByRole('button', { name: /链接$/ })).toHaveCount(0)
  await expect(card.getByRole('list', { name: '参考视频的链接' }).getByRole('listitem')).toHaveText(
    ['https://video.example.test/@shop/video/1002', 'https://brief.example.test/brief.pdf'],
  )
})
