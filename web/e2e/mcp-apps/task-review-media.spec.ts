import { type Card, expect, horizontalOverflow, hostLog, openCard, test } from './card-host'
import { DETAIL, detailView, openDetail, taskName } from './task-detail-views'

// 需求详情卡：商品图预览与浏览、参考视频、链接、窄屏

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

const tilesOf = (card: Card) => card.getByRole('button', { name: /^查看 A1001 的商品图/ })

test('一款 16 张图：预览只排一行，最后一张上写还有几张', async ({ page }) => {
  const card = await openDetail(page, manyImagesView(), { width: 720 })
  const tiles = tilesOf(card)
  await expect(tiles).toHaveCount(4)
  const shown = await tiles.count()
  await expect(tiles.last()).toContainText(`+${16 - shown}`)
  await expect(tiles.last()).toHaveAccessibleName(
    `查看 A1001 的商品图 ${shown}，另有 ${16 - shown} 张`,
  )
  const tops = await Promise.all(
    (await tiles.all()).map(async (tile) => (await tile.boundingBox())?.y),
  )
  expect(new Set(tops).size).toBe(1)
})

test('宿主不支持全屏时播放器没有放大，在图片行下原位浏览这一款的全部图片，方向键走到最后一张，可收起', async ({
  page,
}) => {
  const card = await openDetail(page, manyImagesView(), { fullscreen: false, width: 720 })
  await expect(card.getByRole('group', { name: /^播放器/ }).first()).toBeVisible()
  await expect(card.getByRole('button', { name: '放大' })).toHaveCount(0)
  await tilesOf(card).last().click()
  const browser = card.getByRole('group', { name: 'A1001 的图片' })
  await expect(browser).toContainText('A1001 · 4 / 16')
  await expect(browser).toBeFocused()
  for (let step = 0; step < 12; step += 1) await page.keyboard.press('ArrowRight')
  await expect(browser).toContainText('A1001 · 16 / 16')
  await expect(browser.getByRole('img', { name: 'A1001 的商品图 16' })).toBeVisible()
  await expect(browser.getByRole('button', { name: '第 16 张' })).toHaveAttribute(
    'aria-current',
    'true',
  )
  expect((await hostLog(page)).displayModes).toEqual([])
  await expect(card.getByRole('dialog')).toHaveCount(0)

  await browser.getByRole('button', { name: '收起' }).click()
  await expect(browser).toBeHidden()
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
  await expect(dialog.getByRole('img', { name: 'A1001 的商品图 16' })).toBeVisible()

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

test('360 宽时卡片没有横向溢出，名称截在中间，结尾的版本号始终看得见', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 400 })
  const card = await openDetail(page, manyImagesView(), { width: 360 })
  const name = taskName(card)
  await expect(name).toHaveAttribute('title', '20261215_DREAM PAIRS_A1001_TikTok_1101_US_V2')
  const tail = name.getByText('_1101_US_V2', { exact: true })
  await expect(tail).toBeVisible()
  const surface = await card.getByRole('region', { name: '需求详情' }).boundingBox()
  const box = await tail.boundingBox()
  if (surface === null || box === null) throw new Error('拿不到卡片或名称的位置')
  expect(box.x + box.width).toBeLessThanOrEqual(surface.x + surface.width)
  expect(await horizontalOverflow(page)).toBe(0)
})

test('参考视频：已转存的带时长、点了原位播放；正在转存与转存失败照实写明', async ({ page }) => {
  const card = await openDetail(
    page,
    detailView({
      references: [
        ...DETAIL.references,
        {
          duration_ms: null,
          error: null,
          source_url: 'https://video.example.test/@shop/video/3',
          status: 'pending',
          url: 'https://cdn.example.test/references/pending.mp4',
        },
        {
          duration_ms: null,
          error: '视频已删除或设为私密，无法转存',
          source_url: 'https://video.example.test/@shop/video/4',
          status: 'failed',
          url: 'https://cdn.example.test/references/failed.mp4',
        },
      ],
    }),
  )
  const references = card.getByRole('region', { name: '参考视频' })
  const ready = references.getByRole('button', { name: '播放 参考视频 1' })
  await expect(ready).toContainText('0:15')
  await expect(references.getByText('转存中')).toBeVisible()
  await expect(references.getByText('转存失败')).toBeVisible()
  await expect(references.getByText('视频已删除或设为私密，无法转存')).toBeVisible()
  await expect(
    references.getByRole('button', { name: 'https://video.example.test/@shop/video/4' }),
  ).toBeVisible()
  await expect(
    references.getByRole('button', { name: 'https://brief.example.test/brief.pdf' }),
  ).toBeVisible()

  await ready.click()
  await expect(references.getByRole('group', { name: '播放器：参考视频 1' })).toBeVisible()
})

test('宿主能打开链接时由宿主打开', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review' })
  await card.getByRole('button', { name: 'https://drive.example.test/share/v2' }).click()
  await expect
    .poll(async () => (await hostLog(page)).links)
    .toEqual(['https://drive.example.test/share/v2'])
})

test('宿主不能打开链接时，交付链接是纯文本', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review', openLinks: false })
  await expect(card.getByText('https://drive.example.test/share/v2')).toBeVisible()
  await expect(
    card.getByRole('button', { name: 'https://drive.example.test/share/v2' }),
  ).toHaveCount(0)
})
