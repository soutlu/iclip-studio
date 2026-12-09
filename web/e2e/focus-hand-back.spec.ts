import { expect, test, type Locator, type Page } from '@playwright/test'
import { login } from './login'

// 焦点环只在真实浏览器里看得出：jsdom 不实现 :focus-visible
const ringOn = (locator: Locator) =>
  locator.evaluate((element) => element.matches(':focus-visible'))
const focusedHasRing = (page: Page) =>
  page.evaluate(() => document.activeElement?.matches(':focus-visible') ?? false)

/** 焦点交还到 `locator` 上，且不画焦点环。 */
const expectHandedBack = async (locator: Locator) => {
  await expect(locator).toBeFocused()
  expect(await ringOn(locator)).toBe(false)
}

test('代码把焦点交还发起的按钮时不画焦点环，之后按 Tab 照常画环', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const expandSidebar = page.getByRole('button', { name: '展开侧边栏' })
  const loginTrigger = page.getByRole('button', { name: '登录', exact: true })
  await expect(expandSidebar.or(loginTrigger).first()).toBeVisible()
  if (await expandSidebar.isVisible()) await expandSidebar.click()

  // 对话框：鼠标点开，按 Esc 关掉
  await loginTrigger.click()
  const loginDialog = page.getByRole('dialog', { name: '登录 iClip' })
  await expect(loginDialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(loginDialog).toBeHidden()
  await expectHandedBack(loginTrigger)

  await login(page, 'governor')
  await page.getByRole('button', { name: 'Agent 配置' }).click()
  const editor = page
    .getByRole('main', { name: 'Agent 配置' })
    .getByRole('region', { name: 'Agent 配置编辑器' })

  // 下拉菜单：鼠标点开，按 Esc 关掉；接着按 Tab，走到的下一个控件照常画环
  const version = editor.getByRole('button', { name: /^查看版本/ })
  await version.click()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toBeHidden()
  await expectHandedBack(version)
  await page.keyboard.press('Tab')
  await expect(version).not.toBeFocused()
  expect(await focusedHasRing(page)).toBe(true)

  // 带搜索框的弹层：打字后按 Esc 关掉，或用方向键和回车选中
  const switcher = editor.getByRole('button', { name: /^切换 Agent/ })
  const switcherList = page.getByRole('dialog', { name: '切换 Agent' })
  const search = switcherList.getByRole('combobox', { name: '搜索 Agent' })
  await switcher.click()
  await search.pressSequentially('AI')
  await page.keyboard.press('Escape')
  await expect(switcherList).toBeHidden()
  await expectHandedBack(switcher)

  await switcher.click()
  await search.pressSequentially('AI 导演')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(switcherList).toBeHidden()
  await expectHandedBack(switcher)

  // 「新分类」：打字后按回车确认，焦点回到「新分类」
  const addCategory = editor.getByRole('button', { name: '新分类' })
  await addCategory.click()
  await editor.getByRole('textbox', { name: '新分类' }).pressSequentially('crm')
  await page.keyboard.press('Enter')
  await expect(page.getByText('分类已更新')).toBeVisible()
  await expectHandedBack(addCategory)
})
