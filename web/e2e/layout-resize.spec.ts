import { expect, test, type Locator, type Page } from '@playwright/test'
import { openConversation } from './helpers'
import { login } from './login'

test.use({ viewport: { height: 900, width: 1600 } })

const bounds = async (locator: Locator) => {
  const box = await locator.boundingBox()
  if (!box) throw new Error('布局控件没有可测量的位置')
  return box
}

const widthIs = async (locator: Locator, width: number) => {
  await expect.poll(async () => (await bounds(locator)).width).toBeCloseTo(width, 0)
}

const dragBy = async (page: Page, handle: Locator, delta: number) => {
  const box = await bounds(handle)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + delta, y, { steps: 10 })
  await page.mouse.up()
}

const expectContainedFocus = async (control: Locator, pane: Locator) => {
  await expect(control).toBeFocused()
  await expect
    .poll(async () => {
      const target = await bounds(control)
      const container = await bounds(pane)
      return (
        target.x >= container.x &&
        target.x + target.width <= container.x + container.width &&
        target.y >= container.y &&
        target.y + target.height <= container.y + container.height
      )
    })
    .toBe(true)
}

test('侧栏与工作台拖宽、双击恢复、Esc 取消、键盘调宽及刷新保留', async ({ page }) => {
  const panel = await openConversation(page, '夜景延时素材生成')
  const sidebar = page.getByRole('complementary', { name: '侧边栏' })
  const sidebarHandle = page.getByRole('button', { name: '调整侧边栏宽度' })
  const initialSidebar = (await bounds(sidebar)).width

  // 拖动中按 Esc 取消；拖宽后双击恢复默认；键盘调宽
  const grip = await bounds(sidebarHandle)
  await page.mouse.move(grip.x + grip.width / 2, 400)
  await page.mouse.down()
  await page.mouse.move(grip.x + 100, 400, { steps: 6 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await widthIs(sidebar, initialSidebar)

  await dragBy(page, sidebarHandle, 60)
  await widthIs(sidebar, initialSidebar + 60)
  await sidebarHandle.dblclick()
  await widthIs(sidebar, initialSidebar)

  await sidebarHandle.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await bounds(sidebar)).width).toBeGreaterThan(initialSidebar)
  const keyboardSidebar = (await bounds(sidebar)).width

  // 工作台拖宽后经历窄屏再回到桌面宽度与刷新仍保留
  const resizedPanel = (await bounds(panel)).width - 80
  await dragBy(page, page.getByRole('button', { name: '调整工作台宽度' }), 80)
  await widthIs(panel, resizedPanel)
  await page.setViewportSize({ height: 900, width: 1100 })
  await expect(page.getByTestId('pane-chat')).toBeVisible()
  await page.setViewportSize({ height: 900, width: 1600 })
  await widthIs(panel, resizedPanel)

  await page.reload()
  await login(page)
  await page.getByRole('link', { name: '夜景延时素材生成', exact: true }).click()
  await widthIs(sidebar, keyboardSidebar)
  await widthIs(panel, resizedPanel)
})

test('折叠、栏头拖换位保留草稿与滚动，移动端切回桌面恢复偏好，离开对话清理工作台栏', async ({
  page,
}) => {
  const panel = await openConversation(page, '夜景延时素材生成')
  await expect(page.getByText('镜头表已经更新。')).toBeVisible({ timeout: 15_000 })
  const chat = page.getByTestId('pane-chat')
  const workbench = page.getByTestId('pane-workbench')
  const editor = page.getByLabel('输入消息')
  await editor.fill('这段草稿还没有发送，换位后继续编辑')
  const scroller = page.getByTestId('chat-scroller')
  const beforeScroll = await scroller.evaluate((el) => el.scrollTop)
  await scroller.hover()
  await page.mouse.wheel(0, -350)
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeLessThan(beforeScroll)
  const scrollTop = await scroller.evaluate((el) => el.scrollTop)

  // 拖动栏头换位并保留草稿与滚动位置
  const title = await bounds(page.getByRole('heading', { name: '夜景延时素材生成', exact: true }))
  const target = await bounds(workbench)
  await page.mouse.move(title.x + 10, title.y + title.height / 2)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width / 2, 26, { steps: 12 })
  await page.mouse.up()
  await expect.poll(async () => (await bounds(workbench)).x).toBeLessThan((await bounds(chat)).x)
  await expect(editor).toHaveText('这段草稿还没有发送，换位后继续编辑')
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeCloseTo(scrollTop, 0)

  // 折叠对话切窄屏再回宽屏，桌面换位与折叠偏好不变
  await page.getByRole('button', { name: '折叠对话', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '展开对话', exact: true }).click()
  await expect(editor).toHaveText('这段草稿还没有发送，换位后继续编辑')
  await page.setViewportSize({ width: 1600, height: 900 })
  await expect(page.getByRole('button', { name: '展开对话', exact: true })).toBeVisible()
  expect((await bounds(workbench)).x).toBeLessThan((await bounds(chat)).x)

  // 离开对话切到需求单：不残留工作台栏或拖柄
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks$/)
  await expect(panel).toHaveCount(0)
  await expect(page.getByRole('button', { name: '调整工作台宽度', exact: true })).toHaveCount(0)
})

test('Tab 与 Shift+Tab 进入被裁切的对话、工作台和侧边栏控件时自动展开可见宽度并保留焦点', async ({
  page,
}) => {
  await openConversation(page, '夜景延时素材生成')
  await expect(page.getByText('镜头表已经更新。')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('button', { name: '停止', exact: true })).toBeHidden()
  const chat = page.getByTestId('pane-chat')
  const workbench = page.getByTestId('pane-workbench')
  const sidebar = page.getByRole('complementary', { name: '侧边栏' })

  await dragBy(
    page,
    page.getByRole('button', { name: '调整工作台宽度' }),
    250 - (await bounds(chat)).width,
  )
  await widthIs(chat, 250)
  await page.getByRole('button', { name: '调整侧边栏宽度' }).focus()
  await page.keyboard.press('Tab')
  await expectContainedFocus(chat.getByRole('button', { name: '交换对话与工作台' }), chat)

  await dragBy(
    page,
    page.getByRole('button', { name: '调整工作台宽度' }),
    (await bounds(workbench)).width - 250,
  )
  await widthIs(workbench, 250)
  await workbench.getByRole('button', { name: '交换对话与工作台' }).focus()
  await page.keyboard.press('Shift+Tab')
  await expectContainedFocus(
    workbench.getByRole('button', { name: '新建', exact: true }),
    workbench,
  )

  const sidebarHandle = page.getByRole('button', { name: '调整侧边栏宽度' })
  await dragBy(page, sidebarHandle, 120 - (await bounds(sidebar)).width)
  await widthIs(sidebar, 120)
  await sidebarHandle.focus()
  await page.keyboard.press('Shift+Tab')
  await expectContainedFocus(sidebar.getByRole('button', { name: '用户菜单' }), sidebar)
})
