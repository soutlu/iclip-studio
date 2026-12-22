import { expect, test } from '@playwright/test'
import { login } from './login'

test('从侧栏进资料库，按画幅与关键词筛，筛选留在地址里，退回还原', async ({ page }) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '资料库' }).click()

  const main = page.getByRole('main', { name: '资料库' })
  await expect(main.getByRole('article', { name: '跑鞋手持展示' })).toBeVisible()
  await expect(main.getByText('共 6 条')).toBeVisible()

  await main.getByRole('radio', { name: '横版' }).click()
  await expect(main.getByText('找到 2 条')).toBeVisible()
  await expect(page).toHaveURL(/orientation=landscape/)

  await main.getByRole('radio', { name: '全部' }).click()
  await main.getByRole('textbox', { name: '搜索脚本' }).fill('滑板')
  await expect(main.getByRole('article')).toHaveCount(1)
  await expect(page).toHaveURL(/q=/)

  await page.getByRole('button', { name: '需求单' }).click()
  await expect(page).toHaveURL('/tasks')
  await page.goBack()
  await expect(main.getByRole('textbox', { name: '搜索脚本' })).toHaveValue('滑板')
  await expect(main.getByRole('article', { name: '滑板女孩 · 厚底靴街拍' })).toBeVisible()
})

test('点卡片看详情，详情在地址里；双击视频接着放大看，Esc 与浏览器返回都关掉详情、留在列表', async ({
  page,
}) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '资料库' }).click()

  const main = page.getByRole('main', { name: '资料库' })
  const title = '滑板女孩 · 厚底靴街拍'
  const open = main.getByRole('button', { name: `查看详情：${title}` })
  const viewer = page.getByRole('dialog', { name: title })

  await open.click()
  await expect(
    viewer.getByRole('group', { name: '该镜头组的版本' }).getByRole('button'),
  ).toHaveCount(6)
  await expect(page).toHaveURL(/video=/)

  // 放大层与详情同名，打开后按名字会找到放大层，所以详情里的视频按先后取
  const video = page.locator('video').first()
  const at = (target: typeof video) => target.evaluate((el: HTMLVideoElement) => el.currentTime)
  const paused = (target: typeof video) => target.evaluate((el: HTMLVideoElement) => el.paused)
  await expect.poll(() => at(video)).toBeGreaterThan(0.5)
  await video.dblclick()
  const large = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('button', { name: '关闭预览' }) })
  await expect.poll(() => at(large.locator('video'))).toBeGreaterThan(0.5)
  expect(await paused(video)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(large).toHaveCount(0)
  await expect(viewer).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(viewer).toBeHidden()
  await expect(page).toHaveURL('/library')
  await expect(open).toBeFocused()

  await open.click()
  await expect(viewer).toBeVisible()
  await page.goBack()
  await expect(viewer).toBeHidden()
  await expect(page).toHaveURL('/library')
})

test('资料库切到灵感库，页签与标签筛选都在地址里，跳走退回还原', async ({ page }) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '资料库' }).click()

  const videosTab = page.getByRole('tab', { name: '成片素材' })
  await videosTab.focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tab', { name: '灵感库' })).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(/tab=references/)

  const main = page.getByRole('main', { name: '资料库' })
  await main.getByRole('button', { name: '内容结构：内容结构' }).click()
  await page
    .getByRole('dialog', { name: '选择内容结构' })
    .getByRole('option', { name: /开箱测评型/ })
    .click()
  await expect(main.getByText('找到 2 条')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/tags=/)

  await page.getByRole('button', { name: '需求单' }).click()
  await expect(page).toHaveURL('/tasks')
  await page.goBack()
  await expect(page.getByRole('tab', { name: '灵感库' })).toHaveAttribute('aria-selected', 'true')
  await expect(main.getByRole('button', { name: '内容结构：开箱测评型' })).toBeVisible()
  await expect(main.getByText('找到 2 条')).toBeVisible()
})

test('灵感库做同款跳回首页并带入视频附件，用户确认前不创建任务，取消后保留草稿文字', async ({
  page,
}) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '资料库' }).click()
  await page.getByRole('tab', { name: '灵感库' }).click()
  const name = 'TikTok · 短靴 · 卫衣 · 裤子 · 户外/公园散步 · 动态上身展示'
  await page
    .getByRole('article', { name })
    .getByRole('button', { name: /查看详情/ })
    .click()
  const dialog = page.getByRole('dialog', { name })
  const source = await dialog.locator('video').first().getAttribute('src')
  if (source === null) throw new Error('参考视频缺少播放地址')
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST') writes.push(request.url())
  })
  await dialog.getByRole('button', { name: '做同款' }).click()
  await expect(page).toHaveURL('/')
  await expect(page.getByRole('heading', { name: '做同款' })).toBeAttached()
  const editor = page.getByRole('textbox', { name: '输入消息' })
  await expect(editor.getByText('参考视频', { exact: true })).toHaveCount(1)
  await expect(editor).not.toContainText(source)
  await expect(editor).toBeFocused()
  await page.getByRole('button', { name: '换产品' }).click()
  await page.keyboard.type('黑色跑鞋')
  await expect(editor).toContainText('把产品换成黑色跑鞋')
  expect(writes).toEqual([])
  await page.getByRole('button', { name: '不做同款' }).click()
  await expect(page.getByRole('heading', { name: 'iClip' })).toBeAttached()
  await expect(editor.getByText('参考视频', { exact: true })).toHaveCount(0)
  await expect(editor).toContainText('把产品换成黑色跑鞋')
})
