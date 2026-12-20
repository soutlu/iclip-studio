import { expect, horizontalOverflow, hostLog, openCard, test, textResult } from './card-host'

for (const name of ['drafts', 'task-list', 'task-review'] as const) {
  test(`${name}：360 宽时没有横向滚动`, async ({ page }) => {
    await page.setViewportSize({ height: 900, width: 400 })
    await openCard(page, { card: name, width: 360 })
    expect(await horizontalOverflow(page)).toBe(0)
  })
}

test('主题跟随宿主的浅色 / 深色', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review', theme: 'dark' })
  const surface = card.getByRole('region', { name: '需求详情' })
  const background = () => surface.evaluate((node) => getComputedStyle(node).backgroundColor)
  const dark = await background()
  await page.evaluate(() => window.hostControl?.setTheme('light'))
  await expect.poll(background).not.toBe(dark)
  const light = await background()
  await page.evaluate(() => window.hostControl?.setTheme('dark'))
  await expect.poll(background).toBe(dark)
  expect(light).not.toBe(dark)
})

test('宿主不支持全屏时不请求全屏：播放器没有放大，视频在卡片里播放，图片在卡片里原位浏览', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'task-review', fullscreen: false })
  await expect(card.getByRole('group', { name: /^播放器/ }).first()).toBeVisible()
  await expect(card.getByRole('button', { name: '放大' })).toHaveCount(0)
  await card.getByRole('button', { name: /^查看 A1001 的商品图 1/ }).click()
  await expect(card.getByRole('group', { name: 'A1001 的图片' })).toBeVisible()
  await expect(card.getByRole('dialog')).toHaveCount(0)
  expect((await hostLog(page)).displayModes).toEqual([])
})

test('宿主支持全屏时先切到全屏再开放大层；关闭后切回内嵌，宿主退出全屏也同步关闭', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'task-review' })
  await card.getByRole('button', { name: /^查看 A1001 的商品图 1/ }).click()
  const lightbox = card.getByRole('dialog')
  await expect(lightbox).toBeVisible()
  expect((await hostLog(page)).displayModes).toEqual(['fullscreen'])

  await lightbox.getByRole('button', { exact: true, name: '关闭' }).click()
  await expect(lightbox).toBeHidden()
  await expect
    .poll(async () => (await hostLog(page)).displayModes)
    .toEqual(['fullscreen', 'inline'])

  await card.getByRole('button', { name: /^查看 A1001 的商品图 1/ }).click()
  await expect(lightbox).toBeVisible()
  await page.evaluate(() => window.hostControl?.exitFullscreen())
  await expect(lightbox).toBeHidden()
})

test.describe(() => {
  test.use({ expectRejections: true })

  test('成功应答不合工具的输出 schema 时，宿主记下工具与不符的位置', async ({ page }) => {
    const card = await openCard(page, {
      card: 'drafts',
      respond: (name) =>
        name === 'submit_video_task_drafts'
          ? textResult({
              tasks: [
                { number: 1205, stage: 'submitted', stage_label: '待认领', status: 'submitted' },
              ],
            })
          : null,
    })
    await card.getByRole('button', { name: '提交 2 条需求' }).click()

    await expect
      .poll(async () => (await hostLog(page)).rejected)
      .toEqual([
        { name: 'submit_video_task_drafts', reason: expect.stringContaining('tasks[0].title') },
      ])
  })
})
