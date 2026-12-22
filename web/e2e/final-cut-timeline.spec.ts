/// <reference lib="dom" />

import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  boxOf,
  createFinalCut,
  htmlOf,
  mainSavedWith,
  readyPlayer,
  savedVideoTimings,
} from './final-cut'
import { openConversation, pauseMockResponses, releaseMockResponses } from './helpers'

test.use({ viewport: { width: 1440, height: 900 } })

const openEditor = async (page: Page) =>
  createFinalCut(await openConversation(page, '夜景延时素材生成'))

const shotOf = (editor: Locator, shot: number) =>
  editor
    .getByRole('region', { name: '视频素材区' })
    .getByRole('group', { name: '镜头组 2' })
    .getByRole('button', { name: new RegExp(`^出片 A 镜头 ${shot}，`) })

const clipsOf = (editor: Locator) =>
  editor
    .getByRole('group', { name: '画面 1', exact: true })
    .getByRole('button', { name: /^选中：/ })

/** 做一次改动，等主文件存成 `count` 段视频，返回各段的时间。 */
const savedAfter = async (page: Page, count: number, act: () => Promise<void>) => {
  const saved = mainSavedWith(page, (html) => savedVideoTimings(html).length === count)
  await act()
  return savedVideoTimings(htmlOf(await saved)).sort((a, b) => a.start - b.start)
}

/** 选两个不相邻的镜头（相邻的会并成一段），先选后面那个，按「加入轨道」。 */
const addTwoShots = async (page: Page, editor: Locator) => {
  await shotOf(editor, 3).click()
  await shotOf(editor, 1).click()
  return savedAfter(page, 2, () =>
    editor
      .getByRole('group', { name: /^已选 2 段/ })
      .getByRole('button', { name: '加入轨道' })
      .click(),
  )
}

test('时间线剪辑：多选加入、撤销重做、播放头压着把手也能裁剪、波纹开关决定删除后前补', async ({
  page,
}) => {
  test.setTimeout(60_000)
  const editor = await openEditor(page)
  const toolbar = editor.getByRole('toolbar', { name: '剪辑工具' })
  const tool = (name: string) => toolbar.getByRole('button', { name, exact: true })
  const clips = clipsOf(editor)

  const [first, second] = await addTwoShots(page, editor)
  expect(first?.start).toBe(0)
  expect(second?.start).toBeCloseTo(first?.duration ?? 0, 2)
  expect(first?.mediaStart).toBeLessThan(second?.mediaStart ?? 0)
  await expect(editor.getByRole('group', { name: /^已选/ })).toHaveCount(0)

  await savedAfter(page, 0, () => tool('撤销').click())
  await savedAfter(page, 2, () => tool('重做').click())
  await expect(clips).toHaveCount(2)

  // 播放头在 0 秒，竖线正好压在第一段的开头把手上
  await clips.first().click()
  await tool('缩放到选中的片段').click()
  const width = (await boxOf(clips.first())).width
  const handle = await boxOf(
    editor
      .getByRole('group', { name: '画面 1', exact: true })
      .getByRole('slider', { name: '裁剪开头' }),
  )
  const [trimmed] = await savedAfter(page, 2, async () => {
    const x = handle.x + handle.width / 2
    const y = handle.y + handle.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + width / 4, y, { steps: 6 })
    await page.mouse.up()
  })
  expect(trimmed?.duration).toBeCloseTo((first?.duration ?? 0) * 0.75, 1)
  await expect(
    editor.getByRole('group', { name: '播放控制' }).getByRole('slider', { name: '播放进度' }),
  ).toHaveAttribute('aria-valuetext', /^00:00\.00 \//)

  const removeFirst = async () => {
    await clips.first().click()
    await page.keyboard.press('Delete')
  }
  await tool('波纹编辑').click()
  await pauseMockResponses(page, '/workspace/file')
  const [kept] = await savedAfter(page, 1, removeFirst)
  expect(kept?.start).toBe(second?.start)
  // 删除的保存还没返回就撤销：返回后要接着存上撤销后的样子
  await page.keyboard.press('ControlOrMeta+z')
  await expect(clips).toHaveCount(2)
  await savedAfter(page, 2, () => releaseMockResponses(page, '/workspace/file'))
  await tool('波纹编辑').click()
  const [pulled] = await savedAfter(page, 1, removeFirst)
  expect(pulled?.start).toBeCloseTo((second?.start ?? 0) - (trimmed?.duration ?? 0), 2)
})

test('F 全屏承载预览、播放条和弹出菜单，菜单里的按键不触发快捷键，Esc 退出全屏', async ({
  page,
}) => {
  const editor = await openEditor(page)
  await addTwoShots(page, editor)
  await readyPlayer(editor)
  const transport = editor.getByRole('group', { name: '播放控制' })
  await clipsOf(editor).first().click()

  await page.keyboard.press('f')
  const stage = page.locator(':fullscreen')
  await expect(stage.getByRole('region', { name: '预览' })).toBeVisible()
  await stage.getByRole('button', { name: '播放速度 1×' }).click()
  await expect(stage.getByRole('menu')).toBeVisible()
  await page.keyboard.press('m')
  await stage.getByRole('menuitemradio', { name: '2×', exact: true }).click()
  await expect(stage.getByRole('button', { name: '播放速度 2×' })).toBeVisible()
  await expect(stage.getByRole('button', { name: '静音', exact: true })).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(stage).toHaveCount(0)
  await expect(transport.getByRole('button', { name: '全屏', exact: true })).toBeVisible()
})
