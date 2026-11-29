import { expect, test } from '@playwright/test'
import { openConversation } from './helpers'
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

test('长对话首屏只铺最近 10 轮，点「加载更早」接上前面几轮，眼前那一轮不跳', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1440 })
  await page.goto('/')
  await login(page)
  await page.evaluate((path) => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, LONG_CONVERSATION)

  await expect(page.getByText('长对话第 14 轮的回复。')).toBeVisible()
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
