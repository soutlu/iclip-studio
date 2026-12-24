/// <reference lib="dom" />

import { expect, test, type Page } from '@playwright/test'
import { login } from './login'

const noticeInPlace = async (page: Page, text: string) => {
  const notice = page
    .getByRole('region', { name: /^Notifications/ })
    .getByRole('listitem')
    .filter({ hasText: text })
  await expect(notice).toHaveAttribute('data-mounted', 'true')
  await notice.evaluate((item) =>
    Promise.all(item.getAnimations().map((animation) => animation.finished)),
  )
}

test.use({ viewport: { height: 900, width: 1440 } })

const openAgentConfig = async (page: Page) => {
  await page.goto('/')
  await login(page, 'governor')
  await page.getByRole('button', { name: 'Agent 配置' }).click()
  await expect(page).toHaveURL(/\/agents/)
  const main = page.getByRole('main', { name: 'Agent 配置' })
  return {
    editor: main.getByRole('region', { name: 'Agent 配置编辑器' }),
    main,
    side: main.getByRole('region', { name: '配置调整' }),
  }
}

// 假后端的数据只在这次打开的页面里；去首页再回来，读到的就是后端存下的内容
const leaveAndReturn = async (page: Page) => {
  await page.getByRole('button', { exact: true, name: '新建任务' }).click()
  await expect(page).not.toHaveURL(/\/agents/)
  await page.getByRole('button', { name: 'Agent 配置' }).click()
}

test('Agent 配置：从侧栏进入，改系统提示词、保存草稿、发布，版本菜单里出现新的当前版本', async ({
  page,
}) => {
  const { editor, main } = await openAgentConfig(page)
  await expect(editor.getByRole('button', { name: '切换 Agent，当前：AI 导演' })).toBeVisible()

  await editor.getByRole('button', { name: '编辑系统提示词' }).click()
  const prompt = main.getByRole('textbox', { name: '系统提示词' })
  await prompt.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('回复先给结论，再说理由。')
  await main.getByRole('region', { name: '配置调整' }).getByRole('button', { name: '完成' }).click()
  await expect(editor.getByRole('button', { name: '编辑系统提示词' }).locator('..')).toContainText(
    '回复先给结论，再说理由。',
  )

  const save = editor.getByRole('button', { name: '保存草稿' })
  await save.click()
  await expect(save).toBeDisabled()
  // 提示条滑到位后停留约 4 秒，这期间接着点也要点得到
  await noticeInPlace(page, '草稿已保存')

  const publish = editor.getByRole('button', { name: '发布' })
  await publish.click({ timeout: 3_000 })
  await expect(publish).toBeDisabled()
  await noticeInPlace(page, '已发布 v7')

  await editor.getByRole('button', { name: /^查看版本/ }).click({ timeout: 3_000 })
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitemradio', { name: /^v7，当前版本，治理者/ })).toBeVisible()
  await expect(menu.getByRole('menuitemradio', { name: /^v6，陈思远/ })).toBeVisible()
})

test('Agent 配置：在右栏试聊草稿，回复出现后切到运行过程看每一步与耗时', async ({ page }) => {
  const { main } = await openAgentConfig(page)
  const preview = main.getByRole('region', { name: 'Agent 预览' })
  const input = preview.getByRole('textbox', { name: '输入消息' })
  await input.click()
  await page.keyboard.type('为网面跑鞋做一条 15 秒竖版短片')
  await preview.getByRole('button', { name: '发送' }).click()

  await expect(preview.getByText('补充产品图后，就可以继续细化每个镜头。')).toBeVisible({
    timeout: 15_000,
  })

  await preview.getByRole('tab', { name: '运行过程' }).click()
  const turn = preview
    .getByRole('region', { name: '运行过程' })
    .getByRole('region', { name: '为网面跑鞋做一条 15 秒竖版短片' })
  const steps = turn.getByRole('listitem')
  await expect(steps).toHaveCount(3)
  await expect(steps.nth(0)).toContainText('读取参考素材')
  await expect(steps.nth(1)).toContainText('理解视频')
  await expect(steps.nth(2)).toContainText('回复')
  await expect(steps.nth(1)).toContainText(/\d+ 秒/)

  await steps
    .nth(1)
    .getByRole('button', { name: /理解视频/ })
    .click()
  await expect(steps.nth(1).getByText('识别镜头顺序、运镜与视觉风格')).toBeVisible()
})

test('Agent 配置：新建 Agent，没选模型时发布被拦下，配好后发布，改动后能恢复成已发布的版本', async ({
  page,
}) => {
  const { editor, main, side } = await openAgentConfig(page)
  await editor.getByRole('button', { name: '管理插件' }).click()
  await side.getByRole('switch', { name: '镜头组表' }).click()
  await side.getByRole('button', { name: '完成' }).click()
  await editor.getByRole('button', { name: '新建 Agent' }).click()
  const form = main.getByRole('region', { name: '新建 Agent' })
  await expect(form.getByRole('textbox', { name: '名称' })).toBeFocused()
  // 取消新建后，原来那个 Agent 没保存的修改还在
  await page.keyboard.press('Escape')
  await expect(editor.getByRole('button', { name: '切换 Agent，当前：AI 导演' })).toBeFocused()
  await expect(editor.getByRole('status')).toHaveText('有未保存的修改')

  await editor.getByRole('button', { name: '新建 Agent' }).click()
  await page.keyboard.type('海外选品助手')
  const slug = form.getByRole('textbox', { name: '标识' })
  await slug.fill('plugins')
  await form.getByRole('button', { name: '新分类' }).click()
  await page.keyboard.type('crm')
  await page.keyboard.press('Enter')
  await expect(form.getByRole('radio', { name: 'crm' })).toBeChecked()
  await form.getByRole('textbox', { name: '指令' }).fill('先给结论，再说理由')
  await form.getByRole('button', { name: '创建' }).click()
  await expect(slug).toHaveAccessibleDescription(/不可用/)
  await slug.fill('overseas-helper')
  await form.getByRole('button', { name: '创建' }).click()

  const current = editor.getByRole('button', { name: '切换 Agent，当前：海外选品助手' })
  await expect(current).toBeVisible()
  const prompt = editor.getByRole('region', { name: '指令' })
  await expect(prompt.getByText('先给结论，再说理由')).toBeVisible()
  const publish = editor.getByRole('button', { name: '发布' })
  await publish.click()
  await expect(prompt.getByRole('alert')).toHaveText(/请选择模型/)

  await prompt.getByRole('button', { name: '选择模型' }).click()
  await main
    .getByRole('region', { name: '模型设置' })
    .getByRole('radio', { name: /^qwen3\.8-flash/ })
    .click()
  await side.getByRole('button', { name: '完成' }).click()
  const skills = editor.getByRole('region', { name: '技能' })
  await skills.getByRole('button', { name: '添加技能' }).first().click()
  await side.getByRole('switch', { name: '分镜创作' }).click()
  await side.getByRole('button', { name: '完成' }).click()
  await publish.click()
  await expect(prompt.getByRole('alert')).toHaveCount(0)
  await expect(editor.getByRole('status')).toHaveText('已发布 v1')

  await skills.getByRole('button', { name: '添加技能' }).first().click()
  await side.getByRole('switch', { name: '分镜创作' }).click()
  await side.getByRole('button', { name: '完成' }).click()
  await editor.getByRole('button', { name: '保存草稿' }).click()
  await expect(skills.getByText('分镜创作')).toHaveCount(0)
  await editor.getByRole('button', { name: /^查看版本/ }).click()
  await page.getByRole('menuitemradio', { name: /^v1/ }).click()
  await expect(skills.getByText('分镜创作')).toBeVisible()
  await expect(skills.getByRole('button', { name: '添加技能' })).toHaveCount(0)
  await editor.getByRole('button', { name: '恢复到草稿' }).click()
  await expect(editor.getByRole('button', { name: '查看版本，当前：草稿' })).toBeVisible()
  await expect(skills.getByText('分镜创作')).toBeVisible()

  await leaveAndReturn(page)
  await editor.getByRole('button', { name: /^切换 Agent/ }).click()
  await page
    .getByRole('dialog', { name: '切换 Agent' })
    .getByRole('option', { name: /^海外选品助手/ })
    .click()
  await expect(current).toBeVisible()
  await expect(skills.getByText('分镜创作')).toBeVisible()
})

test('Agent 配置：添加 MCP 服务、挂到 Agent 上设工具权限；自有账户断开后在弹窗里重新登录', async ({
  context,
  page,
}) => {
  const { editor, main, side } = await openAgentConfig(page)
  const servicesTab = main.getByRole('tab', { name: 'MCP 服务' })
  const check = side.getByRole('button', { name: '测试连接' })
  const save = side.getByRole('button', { name: '保存配置' })

  await servicesTab.click()
  await side.getByRole('button', { name: '添加服务' }).click()
  await side.getByRole('textbox', { name: '服务名称' }).fill('素材检索')
  await side.getByRole('textbox', { name: '标识' }).fill('asset-search')
  await side.getByRole('textbox', { name: '服务地址' }).fill('https://assets.example/mcp')
  await side.getByRole('button', { name: '添加请求头' }).click()
  await side.getByRole('textbox', { name: '请求头名称 1' }).fill('X-Api-Key')
  await side.getByLabel('请求头的值 1').fill('secret-1234')
  await side.getByRole('textbox', { name: '对话 ID' }).fill('Conversation-Id')
  await expect(save).toBeDisabled()
  await check.click()
  await expect(save).toBeEnabled()
  await save.click()
  await expect(side.getByRole('heading', { name: '配置 MCP' })).toBeVisible()
  await expect(side.getByText('••••1234')).toBeVisible()
  await expect(side.getByRole('textbox', { name: '对话 ID' })).toHaveValue('Conversation-Id')
  const wait = side.getByRole('region', { name: '等待生成完成' })
  await wait.getByRole('button', { name: '选择工具' }).click()
  await page.getByRole('menuitem', { name: 'read' }).click()
  await check.click()
  await expect(save).toBeEnabled()
  await save.click()
  await expect(save).toBeDisabled()

  const attached = editor.getByRole('region', { name: 'MCP 服务' })
  await attached.getByRole('button', { name: '管理 MCP 服务' }).click()
  await side.getByRole('switch', { name: '素材检索' }).click()
  await side.getByRole('button', { name: '完成' }).click()
  await attached.getByRole('button', { name: '配置 MCP 服务：素材检索' }).click()
  await side.getByRole('button', { name: '全部设为' }).click()
  await page.getByRole('menuitem', { name: '要求审批' }).click()
  const approvals = side.getByRole('radio', { name: '要求审批' })
  await expect(approvals.first()).toBeChecked()
  await editor.getByRole('button', { name: '保存草稿' }).click()
  await expect(editor.getByRole('button', { name: '保存草稿' })).toBeDisabled()
  await leaveAndReturn(page)
  await attached.getByRole('button', { name: '配置 MCP 服务：素材检索' }).click()
  await expect(approvals.first()).toBeChecked()
  await expect(wait.getByRole('listitem', { name: 'read' })).toBeVisible()

  await servicesTab.click()
  await side.getByRole('button', { name: '编辑 MCP 服务：PickFu' }).click()
  const account = side.getByRole('group', { name: '我的账户' })
  await account.getByRole('button', { name: '断开' }).click()
  await expect(account).toHaveCount(0)
  const opening = context.waitForEvent('page')
  await check.click()
  const popup = await opening
  const closed = popup.waitForEvent('close')
  await expect(popup.getByRole('heading', { name: 'PickFu 已连接' })).toBeVisible()
  await closed
  await expect(account).toContainText('已连接')
  await expect(side.getByRole('radiogroup', { name: '保存调研' })).toBeVisible()
})

test('Agent 配置：添加供应商、密钥和模型，新模型马上能给 Agent 选用', async ({ page }) => {
  const { editor, main, side } = await openAgentConfig(page)
  await main.getByRole('tab', { name: '模型与供应商' }).click()
  await side.getByRole('button', { name: '添加供应商' }).click()
  const provider = side.getByRole('form', { name: '添加供应商' })
  await provider.getByRole('textbox', { name: '显示名' }).fill('海外模型服务')
  await provider.getByRole('textbox', { name: '标识' }).fill('overseas')
  await provider.getByRole('button', { name: '添加' }).click()

  const key = side.getByRole('form', { name: '添加密钥' })
  await expect(key.getByRole('textbox', { name: '名称' })).toBeFocused()
  await page.keyboard.type('海外账号')
  await key.getByRole('textbox', { name: 'API Key' }).fill('sk-overseas-1234')
  await key.getByRole('button', { name: '保存' }).click()
  await expect(key).toHaveCount(0)
  await expect(side.getByText('••••1234')).toBeVisible()

  await side.getByRole('button', { name: '添加模型' }).click()
  const model = side.getByRole('form', { name: '添加模型' })
  await model.getByRole('textbox', { name: '模型名' }).fill('qwen3.8-turbo')
  await model.getByRole('textbox', { name: '上下文长度' }).fill('128K')
  await model.getByRole('button', { name: '保存' }).click()
  await expect(side.getByRole('switch', { name: '启用模型 qwen3.8-turbo' })).toBeChecked()
  await side.getByRole('button', { name: '测试模型 qwen3.8-turbo' }).click()
  await expect(side.getByText(/^\d+ ms$/)).toBeVisible()

  await editor.getByRole('button', { name: /^模型设置/ }).click()
  await main
    .getByRole('region', { name: '模型设置' })
    .getByRole('radio', { name: /^qwen3\.8-turbo/ })
    .click()
  await side.getByRole('button', { name: '完成' }).click()
  await editor.getByRole('button', { name: '保存草稿' }).click()
  await expect(editor.getByRole('button', { name: '保存草稿' })).toBeDisabled()
  await leaveAndReturn(page)
  await expect(editor.getByRole('button', { name: /^模型设置：qwen3\.8-turbo/ })).toBeVisible()
})

test('Agent 配置：新建技能，写正文和参考文件，发布后绑到 Agent 上', async ({ page }) => {
  const { editor, main, side } = await openAgentConfig(page)
  await main.getByRole('tab', { name: '技能库' }).click()
  await side.getByRole('button', { name: '新建技能' }).click()
  await side.getByRole('textbox', { name: '名称' }).fill('新品视频策划')
  await side.getByRole('textbox', { name: '标识' }).fill('Bad Name')
  await side.getByRole('textbox', { name: '简短说明' }).fill('从卖点到分镜。')
  await side.getByRole('button', { name: '创建技能' }).click()
  await expect(side.getByRole('textbox', { name: '标识' })).toHaveAttribute('aria-invalid', 'true')
  await side.getByRole('textbox', { name: '标识' }).fill('product-video-planning')
  await side.getByRole('button', { name: '创建技能' }).click()

  const content = side.getByRole('textbox', { name: '文件内容' })
  const files = side.getByRole('tablist', { name: '技能文件' })
  await expect(files.getByRole('tab', { name: 'SKILL.md' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await content.click()
  await page.keyboard.type('先列卖点，再排镜头。')
  await side.getByRole('button', { name: '添加参考文件' }).click()
  await side.getByRole('textbox', { name: '参考文件名' }).fill('notes.md')
  await page.keyboard.press('Enter')
  await expect(files.getByRole('tab', { name: 'notes.md' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await content.click()
  await page.keyboard.type('卖点按鞋面、鞋底、场景分。')

  await side.getByRole('button', { name: 'notes.md 的操作' }).click()
  await page.getByRole('menuitem', { name: '重命名' }).click()
  await side.getByRole('textbox', { name: '新文件名' }).fill('guides/points.md')
  await page.keyboard.press('Enter')
  await expect(files.getByRole('tab', { name: 'guides/points.md' })).toBeVisible()
  await expect(content).toContainText('卖点按鞋面、鞋底、场景分。')
  await files.getByRole('tab', { name: 'SKILL.md' }).click()
  await expect(content).toContainText('先列卖点，再排镜头。')
  await side.getByRole('button', { name: '发布技能' }).click()
  await expect(side.getByRole('img', { name: '已发布 v1' })).toBeVisible()

  const skills = editor.getByRole('region', { name: '技能' })
  await skills.getByRole('button', { name: '添加技能' }).click()
  await side.getByRole('switch', { name: '新品视频策划' }).click()
  await side.getByRole('button', { name: '完成' }).click()
  await editor.getByRole('button', { name: '保存草稿' }).click()
  await expect(editor.getByRole('button', { name: '保存草稿' })).toBeDisabled()
  await leaveAndReturn(page)
  await skills.getByRole('button', { name: '编辑技能：新品视频策划' }).click()
  await files.getByRole('tab', { name: 'guides/points.md' }).click()
  await expect(content).toContainText('卖点按鞋面、鞋底、场景分。')
})
