import { expect, test } from '@playwright/test'
import { openConversation, pasteInto, pngTransfer } from './helpers'
import { login } from './login'

const LONG_CONVERSATION = '/c/0199aaaa-0000-7000-8000-0000000000aa'

test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })

test('对话主流程：历史展开、流式回复、运行中排队/立即发送与停止', async ({ page }) => {
  await openConversation(page, '夜景延时素材生成')

  await expect(page).toHaveURL(/\/c\//)
  await expect(page.getByRole('heading', { name: '夜景延时素材生成' })).toBeVisible()
  await expect(page.getByText('第 1 个问题')).toBeVisible()
  await expect(page.getByText('这是第 2 轮的回复。')).toBeVisible()

  // 运行中发新消息排队，点立即发送合并到当前轮
  await page.getByRole('button', { name: '停止' }).waitFor()
  await page.getByLabel('输入消息').fill('顺便配个音')
  await page.getByLabel('输入消息').press('Enter')
  await expect(page.getByText('1 条消息等待发送')).toBeVisible()
  await page.getByRole('button', { name: '立即发送' }).click()
  await expect(page.getByText('1 条消息等待发送')).toBeHidden()
  await expect(page.getByText('收到，一起做。')).toBeVisible({ timeout: 15_000 })

  // 切到另一段运行中对话点停止：切回发送按钮
  await page.getByRole('link', { name: '亚麻衬衫二剪', exact: true }).click()
  await page.getByRole('button', { name: '停止' }).click()
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  await expect(page.getByRole('button', { name: '停止' })).toBeHidden()
})

test('点派活卡的「查看」：右侧打开子代理的过程，地址记住这张卡', async ({ page }) => {
  const panel = await openConversation(page, '夜景延时素材生成')
  await expect(page.getByText('第 1 个问题')).toBeVisible()

  await page.getByRole('button', { name: '查看子代理过程' }).first().click()

  await expect(
    panel.getByRole('tab', { name: '委派任务 · shot-writer', selected: true }),
  ).toBeVisible()
  await expect(panel.getByText('写第 3 组的三个镜头')).toBeVisible()
  await expect(page).toHaveURL(/artifact=frame(%3A|:)call_t2_delegate/)
})

test('长对话首屏只铺最近 20 轮，点「加载更早」接上前面几轮，眼前那一轮不跳', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1440 })
  await page.goto('/')
  await login(page)
  await page.evaluate((path) => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, LONG_CONVERSATION)

  await expect(page.getByText('长对话第 24 轮的回复。')).toBeVisible()
  await expect(page.getByText('长对话第 4 轮的回复。')).toHaveCount(0)

  const scroller = page.getByTestId('chat-scroller')
  await scroller.hover()
  await page.mouse.wheel(0, -10_000)
  const loadEarlier = page.getByRole('button', { name: '加载更早的消息' })
  await expect(loadEarlier).toBeInViewport()
  const anchor = page.getByText('长对话第 5 轮的回复。')
  const before = await anchor.boundingBox()
  if (!before) throw new Error('第 5 轮没有可测量的位置')

  await loadEarlier.click()
  await expect(page.getByText('长对话第 1 轮的回复。')).toBeAttached()
  await expect(loadEarlier).toHaveCount(0)
  const after = await anchor.boundingBox()
  expect(Math.abs((after?.y ?? 0) - before.y)).toBeLessThan(60)
})

test('反馈贴图：展开后光标在输入框里，直接粘贴截图，可放大、移除，只有图片也能提交', async ({
  page,
}) => {
  await page.goto('/')
  await login(page)
  await page.evaluate((path) => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, LONG_CONVERSATION)

  await page.getByRole('button', { name: '反馈', exact: true }).click()
  const tray = page.getByRole('group', { name: '反馈' })
  const comment = tray.getByRole('textbox', { name: '补充说明' })
  const submit = tray.getByRole('button', { name: '一键提交' })
  await expect(comment).toBeFocused()
  await expect(submit).toBeDisabled()
  await expect(tray.getByRole('button', { name: '添加图片' })).toBeHidden()

  await pasteInto(comment, await pngTransfer(page, '一行报错.png', { height: 60, width: 800 }))
  const tag = tray.getByRole('button', { name: '提建议' })
  await tag.click()
  await tag.click()
  await pasteInto(tag, await pngTransfer(page, '整页.png'))
  await expect(comment).toBeFocused()
  await expect(tray.getByRole('listitem')).toHaveCount(2)
  await expect(submit).toBeEnabled()
  await expect(submit).toBeInViewport({ ratio: 1 })

  await tray
    .getByLabel('上传图片')
    .setInputFiles({ buffer: Buffer.from('GIF89a'), mimeType: 'image/gif', name: '动图.gif' })
  await expect(tray.getByRole('alert')).toContainText('动图.gif：文件格式不受支持')
  await expect(tray.getByRole('listitem')).toHaveCount(2)
  await expect(submit).toBeEnabled()

  await tray.getByRole('button', { name: '查看图片 1' }).click()
  const viewer = page.getByRole('dialog', { name: '图片 1' })
  await expect(viewer).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer).toBeHidden()
  await expect(tray).toBeVisible()

  await tray.getByRole('listitem').first().hover()
  await expect(tray.getByRole('button', { name: '移除图片 1' })).toHaveCSS('opacity', '1')
  await expect(tray.getByRole('button', { name: '移除图片 2' })).toHaveCSS('opacity', '0')
  await tray.getByRole('button', { name: '移除图片 1' }).click()
  await expect(tray.getByRole('listitem')).toHaveCount(1)

  const sent = page.waitForRequest(
    (request) => request.method() === 'PUT' && request.url().includes('/feedback/'),
  )
  await submit.click()
  const body = (await sent).postDataJSON() as { imageUploadIds: string[]; tags: string[] }
  expect(body.tags).toEqual([])
  expect(body.imageUploadIds).toHaveLength(1)
  await expect(page.getByRole('button', { name: '已反馈' })).toBeVisible()
})
