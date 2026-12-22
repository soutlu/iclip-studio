import { expect, hostLog, openCard, test, textResult } from './card-host'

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
