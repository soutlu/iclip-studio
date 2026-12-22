/// <reference lib="dom" />

import { expect, test } from '@playwright/test'
import { canvasPng, openConversation, openStoryboardShot } from './helpers'

test.use({ viewport: { height: 900, width: 1600 } })

test('素材片在舞台播放：单击暂停、快捷键只在播放器里生效，点文案回到当前帧', async ({ page }) => {
  await page.setViewportSize({ width: 1335, height: 934 })
  const panel = await openConversation(page, '夜景延时素材生成')
  await openStoryboardShot(panel, 2)
  const group = panel.getByRole('region', { name: '镜头组 2' })
  await group.getByRole('button', { name: '镜头 2', exact: true }).click()
  await expect(group.getByRole('textbox', { name: '镜头 2 的描述' })).toContainText(
    '台词并成一句',
    { timeout: 20_000 },
  )
  const takes = group.getByRole('region', { name: '本组素材片', exact: true })
  const card = takes.getByRole('button', { name: /的素材片$/ })
  await card.click()
  const player = group.getByRole('group', { name: '播放器：生成的视频', exact: true })
  await expect(player).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const video = player.locator('video')
  await expect(video).toHaveAttribute('src', /\/sample-video(-[^/?]*)?\.mp4(\?.*)?$/)
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true)
  await player.getByRole('button', { name: '播放', exact: true }).click()
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeGreaterThan(0)
  await video.click()
  await expect(player.getByRole('button', { name: '播放', exact: true })).toBeVisible()

  await page.keyboard.press('End')
  const end = await video.evaluate((el: HTMLVideoElement) => el.duration)
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeCloseTo(end)
  await page.keyboard.press('ArrowLeft')
  const back = Math.max(end - 5, 0)
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeCloseTo(back)

  await page.keyboard.press('m')
  await expect(player.getByRole('button', { name: '开启声音' })).toBeVisible()

  await page.getByLabel('输入消息').click()
  await page.keyboard.press('Home')
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeGreaterThan(0)

  await group.getByRole('button', { name: '镜头 2', exact: true }).click()
  await expect(video).toHaveCount(0)
  await expect(group.getByRole('img', { name: '镜头组 2 第 2 帧' })).toBeVisible()
})

test('拖图到舞台替换当前帧，正文敲 @ 在光标行下弹层并按键盘插入引用', async ({ page }) => {
  const panel = await openConversation(page, '夜景延时素材生成')
  await openStoryboardShot(panel, 2)
  const shot2 = panel.getByRole('region', { name: '镜头组 2' })
  await shot2
    .getByRole('group', { name: '镜头 2', exact: true })
    .getByRole('button', { name: '查看第 2 帧' })
    .click()
  await expect(page).toHaveURL(/frame=2/)
  const preview = shot2.getByRole('img', { name: '镜头组 2 第 2 帧' })
  const imageArea = shot2.getByRole('group', { name: '当前帧图片' })
  const editor = shot2.getByRole('textbox', { name: '镜头 2 的描述' })
  await expect(editor).toContainText('台词并成一句', { timeout: 20_000 })

  const png = await canvasPng(page, { fill: '#dfe8dd', label: 'Local frame' })
  await page.context().route('http://localhost/mock-oss/**', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ body: png, contentType: 'image/png' })
    } else {
      await route.continue()
    }
  })
  const dataTransfer = await page.evaluateHandle((bytes) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([new Uint8Array(bytes)], '拖入帧.png', { type: 'image/png' }))
    return transfer
  }, Array.from(png))
  await imageArea.dispatchEvent('dragenter', { dataTransfer })
  await expect(shot2.getByText('松开可替换当前图片', { exact: true })).toBeVisible()
  await expect(page.getByTestId('composer-drop-overlay')).toBeHidden()
  await imageArea.dispatchEvent('drop', { dataTransfer })
  await expect(preview).toHaveAttribute('src', /\/mock-oss\//)
  await expect(preview).toHaveJSProperty('naturalWidth', 600)
  await expect(panel.getByText('已保存')).toBeVisible({ timeout: 5_000 })
  await dataTransfer.dispose()

  const chips = editor.getByRole('button', { name: '查看第 2 帧' })
  const before = await chips.count()
  await editor.click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
  await page.keyboard.type(' 与双肩包 @')
  const menu = page.getByRole('listbox', { name: '插入参考图' })
  await expect(menu).toBeVisible()
  const [caret, menuBox] = await Promise.all([
    editor.evaluate(() => {
      const range = document.getSelection()?.getRangeAt(0)
      if (!range) throw new Error('编辑器没有光标')
      return { bottom: range.getBoundingClientRect().bottom }
    }),
    menu.boundingBox(),
  ])
  if (menuBox === null) throw new Error('弹层必须有可见布局')
  expect(menuBox.y).toBeGreaterThanOrEqual(caret.bottom - 1)

  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(menu).toBeHidden()
  await expect(chips).toHaveCount(before + 1)
  await page.keyboard.type('接着写')
  await expect(editor).toContainText('与双肩包 @2接着写')
})
