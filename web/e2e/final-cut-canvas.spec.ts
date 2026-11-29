import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  addShot,
  boxOf,
  CAPTIONS_FILE,
  createFinalCut,
  htmlOf,
  mainSavedWith,
  previewCaption,
  previewPlayer,
  readyPlayer,
  savedFileOf,
  savesWithin,
  type PreviewPlayer,
} from './final-cut'
import { openConversation } from './helpers'

const CARD = '#film > .component'
const TEXT = `${CARD} #ff-text`
const CARD_FILE = 'compositions/fixtures/fixture-fields.html'

const clipButton = (editor: Locator, row: number, name: string) =>
  editor
    .getByRole('group', { name: `画面 ${row}`, exact: true })
    .getByRole('button', { name: new RegExp(`^选中：${name}，`) })

const savedItem = (html: string, title: string) => {
  const tag = [...html.matchAll(/<div [^>]*data-composition-src="[^"]*"[^>]*>/g)]
    .map(([found]) => found)
    .find((found) => found.includes(` data-label="${title}"`))
  if (tag === undefined) return null
  const attr = (name: string) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1]
  return {
    id: attr('id'),
    values: JSON.parse((attr('data-variable-values') ?? '{}').replaceAll('&quot;', '"')) as Record<
      string,
      unknown
    >,
  }
}

const savedElement = (content: string, id: string): Record<string, string> | null => {
  const tag = new RegExp(`<[a-z]+ [^>]*\\bid="${id}"[^>]*>`).exec(content)?.[0]
  if (tag === undefined) return null
  return Object.fromEntries(
    [...tag.matchAll(/ ([a-z-]+)(?:="([^"]*)")?/g)].map(([, name = '', value = '']) => [
      name,
      value,
    ]),
  )
}

const styleOf = (attributes: Record<string, string> | null): Record<string, string> =>
  Object.fromEntries(
    (attributes?.['style'] ?? '').split(';').flatMap((declaration) => {
      const at = declaration.indexOf(':')
      return at < 0 ? [] : [[declaration.slice(0, at).trim(), declaration.slice(at + 1).trim()]]
    }),
  )

const savedCard = (html: string) => savedElement(html, savedItem(html, '测试可填项')?.id ?? '')

const cardOffset = (attributes: Record<string, string> | null) => {
  const axisOf = (axis: string | undefined) => {
    if (axis === '-50%') return 0
    const calc = /^calc\(-50% ([+-]) ([\d.]+)px\)$/.exec(axis ?? '')
    return calc === null ? Number.NaN : (calc[1] === '-' ? -1 : 1) * Number(calc[2])
  }
  const [x, y] =
    /^(calc\([^)]*\)|\S+) (calc\([^)]*\)|\S+)$/
      .exec(styleOf(attributes)['translate'] ?? '')
      ?.slice(1) ?? []
  return { x: axisOf(x), y: axisOf(y) }
}

const previewRect = (player: Locator, selector: string) =>
  player.evaluate((element: PreviewPlayer, query) => {
    const page = element.iframeElement.contentDocument
    const root = page?.getElementById('film')?.getBoundingClientRect()
    const target = page?.querySelector(query)?.getBoundingClientRect()
    if (root === undefined || target === undefined) throw new Error(`预览里没有 ${query}`)
    return {
      x: (target.left - root.left) / root.width,
      y: (target.top - root.top) / root.height,
      width: target.width / root.width,
      height: target.height / root.height,
    }
  }, selector)

const canvasSpot = async (layer: Locator, player: Locator, selector: string) => {
  const canvas = await boxOf(layer)
  const rect = await previewRect(player, selector)
  return {
    x: canvas.x + (rect.x + rect.width / 2) * canvas.width,
    y: canvas.y + (rect.y + rect.height / 2) * canvas.height,
  }
}

const shownOnPage = async (layer: Locator, player: Locator, selector: string) => {
  const canvas = await boxOf(layer)
  const rect = await previewRect(player, selector)
  const left = Math.max(0, rect.x)
  const top = Math.max(0, rect.y)
  return {
    x: canvas.x + left * canvas.width,
    y: canvas.y + top * canvas.height,
    width: (Math.min(1, rect.x + rect.width) - left) * canvas.width,
    height: (Math.min(1, rect.y + rect.height) - top) * canvas.height,
  }
}

const alignsWith = (
  drawn: { x: number; y: number; width: number; height: number },
  shown: { x: number; y: number; width: number; height: number },
) => {
  expect(Math.abs(drawn.x - shown.x)).toBeLessThan(1.5)
  expect(Math.abs(drawn.y - shown.y)).toBeLessThan(1.5)
  expect(Math.abs(drawn.width - shown.width)).toBeLessThan(1.5)
  expect(Math.abs(drawn.height - shown.height)).toBeLessThan(1.5)
}

const canvasZoom = async (layer: Locator, player: Locator) => {
  const width = await player.evaluate((element: PreviewPlayer) =>
    Number(element.iframeElement.contentDocument?.getElementById('film')?.dataset['width']),
  )
  return (await boxOf(layer)).width / width
}

const settles = (check: () => Promise<void>) => expect(check).toPass({ timeout: 10_000 })

const openWithCard = async (page: Page) => {
  test.setTimeout(60_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  const editor = await createFinalCut(await openConversation(page, '夜景延时素材生成'))
  await addShot(page, editor, 1, 1)
  const side = editor.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
  await side.getByRole('tab', { name: '元素' }).click()
  await side.getByRole('searchbox', { name: '搜索元素' }).fill('可填项')
  const card = side.getByRole('group', { name: '测试可填项，5 秒' })
  const added = mainSavedWith(page, (html) => savedItem(html, '测试可填项') !== null)
  await card.hover()
  await card.getByRole('button', { name: '加到播放头' }).click()
  const html = htmlOf(await added)
  await readyPlayer(editor)
  await clipButton(editor, 2, '测试可填项').click()
  for (let step = 1; step <= 5; step += 1) {
    await page.keyboard.press('ArrowRight')
    await expect(editor.getByRole('group', { name: '播放控制' })).toContainText(`00:00.${step}0 /`)
  }
  await page.keyboard.press('Escape')
  const player = await readyPlayer(editor)
  return {
    editor,
    layer: editor.getByRole('group', { name: '预览画面', exact: true }),
    player,
    html,
  }
}

test('画布叠层：跨源命中与透明穿透、连点换层，拖移/缩放/Shift旋转写入宿主且不改组件文件', async ({
  page,
}) => {
  const { editor, layer, player, html } = await openWithCard(page)
  const original = styleOf(savedCard(html))
  const card = clipButton(editor, 2, '测试可填项')
  const video = clipButton(editor, 1, 'A · 镜头 1')
  const spot = await canvasSpot(layer, player, TEXT)

  await page.mouse.click(spot.x, spot.y)
  await expect(card).toHaveAttribute('aria-pressed', 'true')
  const frame = layer.getByRole('img', { name: '选中：测试可填项' })
  alignsWith(await boxOf(frame), await shownOnPage(layer, player, CARD))
  await expect(frame.locator('[data-handle="resize"]')).toHaveCount(4)

  // 透明区点到下方视频；取消选中后同点连点在元素与视频间循环
  await page.keyboard.press('Escape')
  const band = await shownOnPage(layer, player, CARD)
  await page.mouse.click(band.x + band.width * 0.8, band.y + band.height * 0.2)
  await expect(video).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(video).toHaveAttribute('aria-pressed', 'false')
  await page.waitForTimeout(700)
  await page.mouse.click(spot.x, spot.y)
  await expect(card).toHaveAttribute('aria-pressed', 'true')
  await page.mouse.click(spot.x, spot.y)
  await expect(video).toHaveAttribute('aria-pressed', 'true')
  await page.mouse.click(spot.x, spot.y)
  await expect(card).toHaveAttribute('aria-pressed', 'true')

  let cardSaves = 0
  page.on('request', (request) => {
    if (savedFileOf(request, CARD_FILE) !== null) cardSaves += 1
  })
  const zoom = await canvasZoom(layer, player)
  const before = await previewRect(player, CARD)
  const moved = mainSavedWith(
    page,
    (saved) =>
      !Number.isNaN(cardOffset(savedCard(saved)).x) && cardOffset(savedCard(saved)).x !== 0,
  )
  await page.mouse.move(spot.x, spot.y)
  await page.mouse.down()
  await page.mouse.move(spot.x + 40, spot.y + 20, { steps: 6 })
  const canvas = await boxOf(layer)
  await settles(async () =>
    expect(((await previewRect(player, CARD)).x - before.x) * canvas.width).toBeCloseTo(40, 0),
  )
  await page.mouse.up()
  const offset = cardOffset(savedCard(htmlOf(await moved)))
  expect(Math.abs(offset.x - 40 / zoom)).toBeLessThan(0.5)
  expect(Math.abs(offset.y - 20 / zoom)).toBeLessThan(0.5)

  // 缩放与 Shift+旋转（15° 吸附）
  const box = await boxOf(frame)
  const corner = { x: box.x + box.width, y: box.y + box.height }
  const resized = mainSavedWith(
    page,
    (saved) => styleOf(savedCard(saved))['scale'] !== original['scale'],
  )
  await page.mouse.move(corner.x, corner.y)
  await page.mouse.down()
  await page.mouse.move(corner.x + 30, corner.y + 20, { steps: 6 })
  await page.mouse.up()
  expect(Number(styleOf(savedCard(htmlOf(await resized)))['scale'])).toBeGreaterThan(
    Number(original['scale']),
  )

  const afterBox = await boxOf(frame)
  const center = { x: afterBox.x + afterBox.width / 2, y: afterBox.y + afterBox.height / 2 }
  const rotHandle = await boxOf(layer.getByRole('button', { name: '旋转' }))
  const rotated = mainSavedWith(page, (saved) => styleOf(savedCard(saved))['rotate'] !== undefined)
  await page.mouse.move(rotHandle.x + rotHandle.width / 2, rotHandle.y + rotHandle.height / 2)
  await page.mouse.down()
  await page.keyboard.down('Shift')
  await page.mouse.move(center.x - 100, center.y + 14, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  const rotate = styleOf(savedCard(htmlOf(await rotated)))['rotate'] ?? ''
  expect(rotate).toMatch(/^\d+deg$/)
  expect(Number.parseInt(rotate, 10)).toBeGreaterThan(0)
  expect(Number.parseInt(rotate, 10) % 15).toBe(0)
  expect(cardSaves).toBe(0)
})

test('画布原地改字与字幕交互：双击元素文字回车写值/Esc 放弃；字幕覆盖视频可点选拖动和原地改字', async ({
  page,
}) => {
  const { editor, layer, player } = await openWithCard(page)
  const textSpot = await canvasSpot(layer, player, `${CARD} [data-var-text="text"]`)
  await page.mouse.dblclick(textSpot.x, textSpot.y)
  const itemInput = layer.getByRole('textbox', { name: '文字' })
  await expect(itemInput).toBeFocused()
  const renamed = mainSavedWith(
    page,
    (html) => savedItem(html, '测试可填项')?.values['text'] === '画面上改的字',
  )
  await itemInput.fill('画面上改的字')
  await page.keyboard.press('Enter')
  await renamed
  await expect(itemInput).toHaveCount(0)

  const freshText = await canvasSpot(layer, previewPlayer(editor), `${CARD} [data-var-text="text"]`)
  await page.mouse.dblclick(freshText.x, freshText.y)
  await itemInput.fill('不要的字')
  await page.keyboard.press('Escape')
  await expect(itemInput).toHaveCount(0)
  expect(await savesWithin(page, 600)).toBe(0)

  // 添加字幕后：字幕宿主不挡元素点选，点字幕自身可拖动写 data-y 且双击可原地改字
  await page.keyboard.press('Escape')
  const side = editor.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
  await side.getByRole('tab', { name: '字幕' }).click()
  const added = page.waitForRequest(
    (request) => savedFileOf(request, CAPTIONS_FILE)?.includes('>新字幕</div>') === true,
  )
  await side
    .getByRole('tabpanel', { name: '字幕' })
    .getByRole('button', { name: '在播放头处添加字幕' })
    .click()
  const captionId =
    /<div [^>]*id="(cap-[^"]+)"[^>]*>新字幕<\/div>/.exec(
      savedFileOf(await added, CAPTIONS_FILE) ?? '',
    )?.[1] ?? ''
  await expect(layer.getByRole('img', { name: '选中：新字幕' })).toBeVisible()
  const capPlayer = await readyPlayer(editor)
  const elemSpot = await canvasSpot(layer, capPlayer, TEXT)
  await page.mouse.click(elemSpot.x, elemSpot.y)
  await expect(clipButton(editor, 2, '测试可填项')).toHaveAttribute('aria-pressed', 'true')

  const capSelector = `[data-hf-id="${captionId}"]`
  const capSpot = await canvasSpot(layer, capPlayer, capSelector)
  await page.mouse.click(capSpot.x, capSpot.y)
  const capFrame = layer.getByRole('img', { name: '选中：新字幕' })
  await expect(capFrame.locator('[data-handle="resize"]')).toHaveCount(4)
  const moved = page.waitForRequest((request) => {
    const saved = savedFileOf(request, CAPTIONS_FILE)
    return saved !== null && savedElement(saved, captionId)?.['data-y'] !== undefined
  })
  await page.mouse.move(capSpot.x, capSpot.y)
  await page.mouse.down()
  await page.mouse.move(capSpot.x, capSpot.y - 60, { steps: 6 })
  await page.mouse.up()
  await moved

  const movedSpot = await canvasSpot(layer, previewPlayer(editor), capSelector)
  await page.mouse.dblclick(movedSpot.x, movedSpot.y)
  const capInput = layer.getByRole('textbox', { name: '字幕' })
  await expect(capInput).toBeFocused()
  const capRenamed = page.waitForRequest((request) =>
    new RegExp(`id="${captionId}"[^>]*>改后的字幕</div>`).test(
      savedFileOf(request, CAPTIONS_FILE) ?? '',
    ),
  )
  await capInput.fill('改后的字幕')
  await page.keyboard.press('Enter')
  await capRenamed
  await expect.poll(async () => (await previewCaption(editor))?.text).toBe('改后的字幕')
})
