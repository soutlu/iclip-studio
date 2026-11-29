import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { AgentPreviewConversation } from '@/routes/-agent-preview-conversation'
import { PERMISSION } from '@/shared/auth'
import { loginAs, mockGovernor } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { AgentConfigPage } from './agent-config-page'

type Body = Record<string, unknown>
type Sent = { method: string; path: string; body: Body | null }
type User = ReturnType<typeof userEvent.setup>

const renderPage = async (permissions = mockGovernor.permissions) => {
  loginAs(mockGovernor, { permissions })
  function Harness() {
    const [agentId, setAgentId] = useState<string | undefined>(undefined)
    return (
      <AgentConfigPage
        agentId={agentId}
        onAgentChange={setAgentId}
        PreviewConversation={AgentPreviewConversation}
      />
    )
  }
  const view = await renderWithProviders(<Harness />)
  await screen.findByRole('button', { name: /^切换 Agent，当前：/ })
  return { ...view, user: userEvent.setup({ delay: null }) }
}

const fill = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const p = () => screen.getByRole('region', { name: '模型与供应商' })
const btn = (el: HTMLElement, name: string | RegExp) => within(el).getByRole('button', { name })
const sw = (el: HTMLElement, name: string) => within(el).getByRole('switch', { name })
const rad = (el: HTMLElement, name: string) => within(el).getByRole('radio', { name })
const card = (label: string) => btn(p(), `供应商：${label}`)
const form = (name: string) => within(within(p()).getByRole('form', { name }))
const rowOf = (control: HTMLElement) => within(control.closest('li') as HTMLElement)
const mrad = (name: string | RegExp) => screen.findByRole('menuitemradio', { name })

const recordWrites = () => {
  const sent: Sent[] = []
  server.events.on('request:start', async ({ request }) => {
    const { pathname } = new URL(request.url)
    if (request.method === 'GET' || !/\/(model-providers|default-models)/.test(pathname)) return
    const text = await request.clone().text()
    sent.push({
      body: text === '' ? null : (JSON.parse(text) as Body),
      method: request.method,
      path: decodeURI(pathname),
    })
  })
  return sent
}

const openProviders = async (user: User) => {
  await user.click(screen.getByRole('tab', { name: '模型与供应商' }))
  await within(p()).findByRole('textbox', { name: '供应商显示名' })
}

const createProvider = async (user: User, decl: string, label: string, name: string) => {
  await user.click(btn(p(), '添加供应商'))
  const f = form('添加供应商')
  await user.click(rad(f.getByRole('radiogroup', { name: '接入方式' }), decl))
  fill(f.getByLabelText('显示名'), label)
  fill(f.getByLabelText('标识'), name)
  await user.click(f.getByRole('button', { name: '添加' }))
  return within(await within(p()).findByRole('form', { name: '添加密钥' }))
}

const pickGroup = async (user: User, current: string) => {
  await user.click(btn(p(), `配置组：${current}`))
  return screen.findByRole('menu')
}
const menuTexts = (m: HTMLElement) =>
  within(m)
    .getAllByRole('menuitemradio')
    .map((i) => i.textContent)

describe('模型与供应商管理', () => {
  it('权限隐藏入口；删闲置供应商与换默认模型；添加供应商列出全部接入方式并直开添加密钥', async () => {
    const { unmount } = await renderPage(
      mockGovernor.permissions.filter((i) => i !== PERMISSION.modelManage),
    )
    expect(screen.queryByRole('tab', { name: '模型与供应商' })).toBeNull()
    unmount()

    const { user } = await renderPage()
    await openProviders(user)
    const sent = recordWrites()
    expect(btn(p(), '删除供应商')).toHaveAttribute('aria-disabled', 'true')

    await user.click(btn(p(), '对话默认模型：阿里云百炼 qwen3.8-flash'))
    await user.click(await mrad(/^qwen3\.8-plus/))
    await waitFor(() =>
      expect(sent[0]).toMatchObject({ method: 'PUT', path: '/api/default-models/llm' }),
    )

    await user.click(card('团队模型服务'))
    await waitFor(() =>
      expect(within(p()).getByRole('textbox', { name: '供应商显示名' })).toHaveValue(
        '团队模型服务',
      ),
    )
    await user.click(btn(p(), '删除供应商'))
    await waitFor(() =>
      expect(within(p()).queryByRole('button', { name: '供应商：团队模型服务' })).toBeNull(),
    )

    await user.click(btn(p(), '添加供应商'))
    const af = form('添加供应商')
    expect(
      within(af.getByRole('radiogroup', { name: '接入方式' }))
        .getAllByRole('radio')
        .map((n) => n.textContent),
    ).toEqual(['阿里云百炼', 'Google Gemini', 'OpenAI 兼容', 'OpenRouter', '火山方舟'])
    fill(af.getByLabelText('显示名'), '海外模型服务')
    fill(af.getByLabelText('标识'), 'overseas')
    await user.click(af.getByRole('button', { name: '添加' }))
    const kf = within(await within(p()).findByRole('form', { name: '添加密钥' }))
    expect(kf.getByLabelText('名称')).toHaveFocus()
    fill(kf.getByLabelText('名称'), '海外账号')
    fill(kf.getByLabelText('API Key'), 'sk-overseas-1234')
    await user.click(kf.getByRole('button', { name: '测试连接' }))
    expect(await kf.findByText('先添加一个模型再试连')).toBeVisible()
    await user.click(kf.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(within(p()).queryByRole('form')).toBeNull())
    const row = rowOf(within(p()).getByText('海外账号'))
    expect(row.getByText('••••1234')).toBeVisible()
    expect(row.getByText('默认')).toBeVisible()
  })

  it('密钥测试/编辑/设默认与配置组：留空不覆写机密，切默认解锁删除，组选与空组回落', async () => {
    const { queryClient, user } = await renderPage()
    await openProviders(user)
    const sent = recordWrites()

    await user.click(btn(p(), '添加密钥'))
    const add = form('添加密钥')
    const menu = await pickGroup(user, '默认')
    expect(menuTexts(menu)).toEqual(['默认', 'mkt', 'ecom'])
    await user.click(within(menu).getByRole('menuitemradio', { name: 'ecom' }))
    fill(add.getByLabelText('名称'), '备用账号')
    fill(add.getByLabelText('API Key'), 'sk-invalid-0000')
    await user.click(add.getByRole('button', { name: '测试连接' }))
    expect(await add.findByText('接口返回 401，API Key 无效')).toBeVisible()
    fill(add.getByLabelText('API Key'), 'sk-backup-0001')
    await user.click(add.getByRole('button', { name: '测试连接' }))
    expect(await add.findByText('236 ms')).toBeVisible()
    await user.click(add.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(sent.at(-1)?.body).toMatchObject({ modelGroup: 'ecom', name: '备用账号' }),
    )

    await user.click(btn(p(), '编辑密钥 创作团队'))
    expect(form('编辑密钥').getByLabelText('API Key')).toHaveValue('')
    await user.click(
      within(await pickGroup(user, 'mkt')).getByRole('menuitemradio', { name: '默认' }),
    )
    await user.click(form('编辑密钥').getByRole('button', { name: '保存' }))
    await waitFor(() => expect(sent.at(-1)?.body).toEqual({ modelGroup: null }))

    expect(btn(p(), '删除密钥 主账号')).toHaveAttribute('aria-disabled', 'true')
    await user.click(btn(p(), '将 创作团队 设为默认密钥'))
    await waitFor(() => expect(btn(p(), '删除密钥 主账号')).not.toHaveAttribute('aria-disabled'))

    server.use(http.get('*/api/model-providers/groups', () => HttpResponse.json({ groups: [] })))
    await queryClient.invalidateQueries()
    await user.click(btn(p(), '添加密钥'))
    expect(menuTexts(await pickGroup(user, '默认'))).toEqual(['默认'])
  })

  it('接入方式接口差异与添加模型：Gemini/OpenAI 兼容、类型与原生工具联动同步 Agent', async () => {
    const { user } = await renderPage()
    await openProviders(user)
    const sent = recordWrites()

    await user.click(btn(p(), '添加模型'))
    const f = form('添加模型')
    const apis = () => f.getByRole('radiogroup', { name: '模型接口' })
    const tool = (name: string) => sw(f.getByRole('group', { name: '原生工具' }), name)
    expect(rad(apis(), 'responses')).toBeChecked()
    expect(tool('读取网页')).toBeDisabled()
    await user.click(tool('联网搜索'))
    await user.click(tool('读取网页'))
    await user.click(rad(apis(), 'chat'))
    expect(f.queryByRole('group', { name: '原生工具' })).toBeNull()
    await user.click(rad(apis(), 'responses'))
    expect(tool('联网搜索')).not.toBeChecked()

    await user.click(tool('联网搜索'))
    await user.click(tool('读取网页'))
    fill(f.getByLabelText('模型名'), 'qwen3.8-turbo')
    fill(f.getByLabelText('上下文长度'), '128K')
    await user.click(f.getByRole('button', { name: '中' }))
    await user.click(f.getByRole('button', { name: '保存' }))
    expect(await within(p()).findByRole('switch', { name: '启用模型 qwen3.8-turbo' })).toBeChecked()
    expect(sent[0]?.body).toEqual({
      api: 'responses',
      contextSize: 131_072,
      name: 'qwen3.8-turbo',
      nativeTools: ['web_search', 'web_extractor'],
      thinking: ['medium'],
      type: 'llm',
    })

    const gk = await createProvider(user, 'Google Gemini', '谷歌', 'google-main')
    await user.click(gk.getByRole('button', { name: '取消' }))
    await user.click(btn(p(), '添加模型'))
    expect(form('添加模型').queryByRole('radiogroup', { name: '模型接口' })).toBeNull()
    fill(form('添加模型').getByLabelText('模型名'), 'gemini-3.8-flash')
    await user.click(form('添加模型').getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(sent.at(-1)?.body).toMatchObject({ api: 'gemini', name: 'gemini-3.8-flash' }),
    )

    const ok = await createProvider(user, 'OpenAI 兼容', '自建网关', 'gateway')
    fill(ok.getByLabelText('名称'), '主账号')
    fill(ok.getByLabelText('API Key'), 'sk-gateway-0001')
    await user.click(ok.getByRole('button', { name: '保存' }))
    expect(await ok.findByText('请填写接口地址')).toBeVisible()
    await user.click(ok.getByRole('button', { name: '取消' }))
    await user.click(btn(p(), '添加模型'))
    expect(
      rad(form('添加模型').getByRole('radiogroup', { name: '模型接口' }), 'chat'),
    ).toBeChecked()

    await user.click(screen.getByRole('tab', { name: 'Agent' }))
    await user.click(screen.getByRole('button', { name: /^模型设置：/ }))
    expect(
      await within(screen.getByRole('region', { name: '模型设置' })).findByRole('radio', {
        name: /qwen3.8-turbo/,
      }),
    ).toBeVisible()
  })

  it('测试、编辑、停用与删除模型：带斜杠路径、在用拦下与 409 报错', async () => {
    const { user } = await renderPage()
    await openProviders(user)
    const sent = recordWrites()

    await user.click(btn(p(), '测试模型 qwen3.8-flash'))
    expect(await rowOf(sw(p(), '启用模型 qwen3.8-flash')).findByText('236 ms')).toBeVisible()
    expect(within(p()).queryByRole('button', { name: '测试模型 text-embedding-v4' })).toBeNull()
    expect(btn(p(), '删除模型 qwen3.8-flash')).toHaveAttribute('aria-disabled', 'true')
    expect(sw(p(), '启用模型 qwen3.8-plus')).toHaveAttribute('aria-disabled', 'true')

    await user.click(btn(p(), '编辑模型 qwen3.8-plus'))
    await user.click(sw(form('编辑模型').getByRole('group', { name: '原生工具' }), '以图搜图'))
    await user.click(form('编辑模型').getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(sent.at(-1)).toMatchObject({
        body: { nativeTools: ['image_search'] },
        method: 'PATCH',
      }),
    )

    const glm = sw(p(), '启用模型 ZHIPU/GLM-5.3-Flash')
    await user.click(glm)
    await waitFor(() => expect(glm).not.toBeChecked())
    await user.click(btn(p(), '删除模型 ZHIPU/GLM-5.3-Flash'))
    await waitFor(() =>
      expect(
        within(p()).queryByRole('switch', { name: '启用模型 ZHIPU/GLM-5.3-Flash' }),
      ).toBeNull(),
    )
    expect(sent.at(-1)?.path).toMatch(/\/models\/llm\/ZHIPU\/GLM-5\.3-Flash$/)

    server.use(
      http.patch('*/api/model-providers/:id/models/*', () =>
        HttpResponse.json({ detail: '分镜助手正在使用' }, { status: 409 }),
      ),
    )
    const max = sw(p(), '启用模型 qwen3.8-max')
    await user.click(max)
    expect(await rowOf(max).findByRole('alert')).toHaveTextContent('分镜助手正在使用')
    expect(max).toBeChecked()
  })
})
