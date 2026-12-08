/// <reference lib="dom" />

import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  canvasPng,
  openConversation,
  openStoryboardShot,
  pauseMockResponses,
  releaseMockResponses,
} from './helpers'

const STEP_TIMEOUT = 15_000

const openEditor = async (page: Page, group = 2, useHappyWan = true) => {
  const panel = await openConversation(page, '夜景延时素材生成')
  await openStoryboardShot(panel, group)
  await panel
    .getByRole('region', { name: '本组素材片', exact: true })
    .getByRole('button', { name: /的素材片$/ })
    .first()
    .click()
  await panel.getByRole('button', { name: '编辑视频', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: /^编辑视频/ })
  await expect(dialog).toBeVisible()
  await expect(page).toHaveURL(/[?&]video=/)
  if (useHappyWan) {
    await expect(shots(dialog).first()).toBeVisible({ timeout: STEP_TIMEOUT })
    await shot(dialog, 1).click()
    await card(dialog).getByRole('button', { name: '编辑模型', exact: true }).click()
    await page.getByRole('menuitemradio', { name: 'happywan', exact: true }).click()
  }
  return dialog
}

const timelineOf = (dialog: Locator) =>
  dialog.getByRole('region', { name: '视频编辑时间线', exact: true })
const shots = (dialog: Locator) =>
  timelineOf(dialog)
    .getByRole('group', { name: '原片', exact: true })
    .getByRole('button', { name: /^镜头 \d+ ·/ })
const shot = (dialog: Locator, no: number) =>
  timelineOf(dialog)
    .getByRole('group', { name: '原片', exact: true })
    .getByRole('button', { name: new RegExp(`^镜头 ${no} ·`) })
const lane = (dialog: Locator) =>
  timelineOf(dialog).getByRole('group', { name: '编辑片段', exact: true })
const controls = (dialog: Locator) => dialog.getByRole('group', { name: '播放控件' })
const versions = (dialog: Locator) => dialog.getByRole('group', { name: '视频版本' })
const view = (dialog: Locator, name: '版本' | '剪辑') =>
  dialog.getByRole('group', { name: '查看方式' }).getByRole('button', { name, exact: true })
const card = (dialog: Locator) => dialog.getByRole('region', { name: 'AI 改段' })
const draft = (dialog: Locator) =>
  timelineOf(dialog).getByRole('group', { name: '草稿', exact: true })
const partEye = (dialog: Locator, name: string) =>
  lane(dialog)
    .getByRole('group', { name, exact: true })
    .getByRole('button', { name: /选用该片段$/ })
const requestBox = (dialog: Locator) =>
  card(dialog).getByRole('textbox', { name: '修改要求', exact: true })
const generateButton = (dialog: Locator) =>
  card(dialog).getByRole('button', { name: '生成视频', exact: true })
const composeButton = (dialog: Locator) =>
  controls(dialog).getByRole('button', { name: /合成新版本|正在合成/ })

const waitForShots = async (dialog: Locator, count = 6) => {
  await expect(shots(dialog)).toHaveCount(count, { timeout: STEP_TIMEOUT })
}

const centerOf = async (locator: Locator) => {
  await locator.scrollIntoViewIfNeeded()
  const box = await locator.boundingBox()
  if (box === null) throw new Error('元素尚未布局')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

const submitEdit = async (page: Page, dialog: Locator) => {
  const request = page.waitForRequest(
    (sent) => sent.url().endsWith('/api/generations/video-edits') && sent.method() === 'POST',
  )
  await generateButton(dialog).click()
  const sent = await request
  const accepted = (await (await sent.response())?.json()) as { generation: { id: string } }
  return { body: sent.postDataJSON() as Record<string, unknown>, editId: accepted.generation.id }
}

test('从分镜进编辑：生成编辑段、选用合成自动切到版本视图，关闭后地址清除 video 参数', async ({
  page,
}) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 1335, height: 880 })
  const dialog = await openEditor(page)
  await waitForShots(dialog)
  await expect(timelineOf(dialog).getByTestId('timeline-wave').first()).toBeVisible({
    timeout: STEP_TIMEOUT,
  })
  await expect(composeButton(dialog)).toBeDisabled()

  await shot(dialog, 2).click()
  await shot(dialog, 3).click({ modifiers: ['Shift'] })
  await requestBox(dialog).fill('换成黄昏的暖光，色调参考')
  const fileChooser = page.waitForEvent('filechooser')
  await card(dialog).getByRole('button', { name: '添加附件', exact: true }).click()
  await (
    await fileChooser
  ).setFiles({
    name: '黄昏.png',
    mimeType: 'image/png',
    buffer: await canvasPng(page, { fill: '#be6838', label: 'Dusk' }),
  })
  await expect(generateButton(dialog)).toBeEnabled({ timeout: STEP_TIMEOUT })

  const { body, editId } = await submitEdit(page, dialog)
  const baseJobId = new URL(page.url()).searchParams.get('video')
  expect(body).toMatchObject({
    mode: 'edit',
    source_job_id: baseJobId,
    range_start_ms: 1000,
    range_end_ms: 3000,
    model: 'happywan',
    reference_image_urls: [expect.stringMatching(/\/mock-oss\//)],
  })

  const partName = (seg: number) => `镜头 2–3 的编辑片段 · 第 ${seg} 段 · 1.0 秒`
  await expect(
    lane(dialog).getByRole('button', { name: /^镜头 2–3 的编辑片段 · 第 \d 段 · 1\.0 秒$/ }),
  ).toHaveCount(3, { timeout: STEP_TIMEOUT })
  for (const seg of [1, 2, 3]) await partEye(dialog, partName(seg)).click()

  const request = page.waitForRequest(
    (sent) => sent.url().endsWith('/api/generations/video-composites') && sent.method() === 'POST',
  )
  await composeButton(dialog).click()
  expect((await request).postDataJSON()).toEqual({
    conversationId: expect.any(String),
    taskId: null,
    baseJobId,
    segments: [
      { sourceJobId: baseJobId, start: 0, end: 1 },
      { sourceJobId: editId, start: 0, end: 3 },
      { sourceJobId: baseJobId, start: 3, end: 6 },
    ],
  })
  await expect(view(dialog, '版本')).toHaveAttribute('aria-pressed', 'true', {
    timeout: STEP_TIMEOUT,
  })
  await expect(versions(dialog).getByRole('button', { pressed: true })).toHaveAccessibleName(
    /^V\d+$/,
  )

  await dialog.getByRole('button', { name: '关闭视频编辑', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page).not.toHaveURL(/[?&]video=/)
})

test('草稿拖拽排序、Escape 取消及横向滚动边缘自动滚动，合成按新顺序提交', async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  const dialog = await openEditor(page)
  await waitForShots(dialog)
  const block = (no: number) =>
    draft(dialog).getByRole('button', { name: new RegExp(`^镜头 ${no} ·`) })
  const order = () =>
    draft(dialog)
      .getByRole('button')
      .evaluateAll((nodes) =>
        nodes.map((node) => /^镜头 (\d+)/.exec(node.getAttribute('aria-label') ?? '')?.[1]),
      )

  const dragFiveBeforeTwo = async () => {
    const from = await centerOf(block(5))
    const target = await centerOf(block(2))
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(target.x - 10, target.y, { steps: 8 })
  }
  await dragFiveBeforeTwo()
  await expect(dialog.getByRole('status').filter({ hasText: '移到 1.0 秒' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect.poll(order).toEqual(['1', '2', '3', '4', '5', '6'])

  await dragFiveBeforeTwo()
  await page.mouse.up()
  await expect.poll(order).toEqual(['1', '5', '2', '3', '4', '6'])

  // 加上 3 段编辑片段撑宽草稿，把第一段拖到右边缘触发自动滚动排到最后
  await shot(dialog, 1).click()
  await shot(dialog, 2).click({ modifiers: ['Shift'] })
  await requestBox(dialog).fill('换成黄昏的暖光')
  await submitEdit(page, dialog)
  const partName = (seg: number) => `镜头 1–2 的编辑片段 · 第 ${seg} 段 · 1.0 秒`
  await expect(partEye(dialog, partName(3))).toBeVisible({ timeout: STEP_TIMEOUT })
  for (const seg of [1, 2, 3]) await partEye(dialog, partName(seg)).click()
  await page.keyboard.press('Escape')

  const viewport = timelineOf(dialog).getByRole('region', { name: '时间线轨道，可横向滚动' })
  await viewport.evaluate((el) => {
    el.scrollLeft = 0
  })
  const box = await viewport.boundingBox()
  if (box === null) throw new Error('时间线尚未布局')
  const first = draft(dialog).getByRole('button', { name: `${partName(1)} · 已选用` })
  const from = await centerOf(first)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 10, from.y, { steps: 8 })
  const scrollLeft = () => viewport.evaluate((el) => el.scrollLeft)
  await expect.poll(scrollLeft).toBeGreaterThan(40)
  let last = -1
  await expect
    .poll(
      async () => {
        const now = await scrollLeft()
        const settled = now === last
        last = now
        return settled
      },
      { intervals: [250] },
    )
    .toBe(true)
  await page.mouse.up()
  await expect
    .poll(() =>
      draft(dialog)
        .getByRole('button')
        .evaluateAll((nodes) => nodes.at(-1)?.getAttribute('aria-label')),
    )
    .toBe(`${partName(1)} · 已选用`)
})

test('提交尚未受理时刷新会出现浏览器原生离开提示', async ({ page }) => {
  const dialog = await openEditor(page)
  await waitForShots(dialog)
  await shot(dialog, 2).click()
  await shot(dialog, 3).click({ modifiers: ['Shift'] })
  await requestBox(dialog).fill('等待受理期间刷新')
  await pauseMockResponses(page, '/api/generations/video-edits')
  await generateButton(dialog).click()
  await expect(card(dialog).getByRole('button', { name: '正在提交', exact: true })).toBeVisible()
  const leave = page.waitForEvent('dialog')
  const reload = page.reload()
  const warning = await leave
  expect(warning.type()).toBe('beforeunload')
  await warning.accept()
  await reload
  await releaseMockResponses(page, '/api/generations/video-edits').catch(() => {})
})
