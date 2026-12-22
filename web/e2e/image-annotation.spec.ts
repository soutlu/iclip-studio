/// <reference lib="dom" />

import { expect, test, type Page } from '@playwright/test'
import { boxOf } from './final-cut'
import { openConversation, openStoryboardShot } from './helpers'

test.use({ viewport: { height: 900, width: 1440 } })

const drag = async (page: Page, from: [number, number], to: [number, number]) => {
  await page.mouse.move(...from)
  await page.mouse.down()
  await page.mouse.move(...to, { steps: 6 })
  await page.mouse.up()
}

test('图片标注：落点、画框、移动与拉大、引用、删除和清空，每一步都能撤销', async ({ page }) => {
  const panel = await openConversation(page, '夜景延时素材生成')
  await openStoryboardShot(panel, 2)
  await panel.getByRole('button', { name: '编辑图片', exact: true }).click()
  const editor = page.getByRole('dialog', { name: /^编辑图片/ })
  const canvas = editor.getByRole('group', { name: '图片标注画布' })
  await expect(canvas).toBeVisible()
  const area = await boxOf(canvas)
  const at = (x: number, y: number): [number, number] => [
    area.x + area.width * x,
    area.y + area.height * y,
  ]
  const mark = (number: number) =>
    canvas.getByRole('button', { name: `标注 ${number}`, exact: true })
  const tools = editor.getByRole('toolbar', { name: '标注工具' })
  const tool = (name: string) => tools.getByRole('button', { name, exact: true })

  // 选中着一个标注时，点空白处只取消选中；再点才落下一个
  await page.mouse.click(...at(0.3, 0.3))
  await expect(mark(1)).toBeVisible()
  await mark(1).click()
  await expect(mark(1)).toHaveAttribute('aria-pressed', 'true')
  await page.mouse.click(...at(0.7, 0.2))
  await expect(mark(1)).toHaveAttribute('aria-pressed', 'false')
  await expect(mark(2)).toHaveCount(0)

  await tool('矩形标注').click()
  await drag(page, at(0.3, 0.5), at(0.6, 0.7))
  await expect(mark(2)).toBeVisible()
  const shape = mark(2).locator('[data-annotation-outline] rect')
  const drawn = await boxOf(shape)

  // 抓边框移动，再抓右下角拉大
  await drag(page, at(0.3, 0.6), at(0.35, 0.65))
  await expect(mark(2)).toHaveAttribute('aria-pressed', 'true')
  const moved = await boxOf(shape)
  expect(moved.x).toBeGreaterThan(drawn.x + 5)
  expect(moved.width).toBeCloseTo(drawn.width, 0)
  await drag(page, at(0.65, 0.75), at(0.75, 0.85))
  await expect.poll(async () => (await boxOf(shape)).width).toBeGreaterThan(moved.width + 5)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => (await boxOf(shape)).width).toBeCloseTo(moved.width, 0)

  const actions = editor.getByRole('toolbar', { name: '标注 2 操作' })
  await actions.getByRole('button', { name: '引用选中标注' }).click()
  await expect(
    editor.getByRole('textbox', { name: '修改要求' }).getByRole('button', { name: '标注 2' }),
  ).toBeVisible()
  await actions.getByRole('button', { name: '删除此标注' }).click()
  await expect(mark(2)).toHaveCount(0)
  await tool('撤销标注').click()
  await expect(mark(2)).toBeVisible()
  await tool('清空标注').click()
  await expect(canvas.getByRole('button')).toHaveCount(0)
  await tool('撤销标注').click()
  await expect(canvas.getByRole('button')).toHaveCount(2)
  await tool('重做标注').click()
  await expect(canvas.getByRole('button')).toHaveCount(0)
})
