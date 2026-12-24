import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentPreviewConversation } from '@/routes/-agent-preview-conversation'
import { announceSignInResult, recallSignIn } from '@/shared/mcp-connections/sign-in-handoff'
import { Toaster, toast } from '@/shared/ui/toast'
import { loginAs, mockGovernor } from '@/testing/mocks/handlers'
import { mockMcpConnectionQueries, setMockMcpConnections } from '@/testing/mocks/mcp-connections'
import { server } from '@/testing/mocks/server'
import { stubWindowOpen } from '@/testing/popup-window'
import { renderWithProviders } from '@/testing/render'
import { AgentConfigPage } from './agent-config-page'

type Body = Record<string, unknown>
type User = ReturnType<typeof userEvent.setup>

const renderPage = async () => {
  loginAs(mockGovernor)
  function Harness() {
    const [agentId, setAgentId] = useState<string | undefined>(undefined)
    return (
      <>
        <Toaster />
        <AgentConfigPage
          agentId={agentId}
          onAgentChange={setAgentId}
          PreviewConversation={AgentPreviewConversation}
        />
      </>
    )
  }
  const view = await renderWithProviders(<Harness />)
  await screen.findByRole('button', { name: /^切换 Agent，当前：/ })
  return { ...view, user: userEvent.setup({ delay: null }) }
}

afterEach(() => toast.dismiss())

const fill = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const ed = () => screen.getByRole('region', { name: 'Agent 配置编辑器' })
const mcpSec = () => within(ed()).getByRole('region', { name: 'MCP 服务' })
const side = () => screen.getByRole('region', { name: '配置调整' })
const box = (el: HTMLElement, name: string) => within(el).getByRole('textbox', { name })
const btn = (el: HTMLElement, name: string) => within(el).getByRole('button', { name })
const fbtn = (el: HTMLElement, name: string) => within(el).findByRole('button', { name })
const sw = (el: HTMLElement, name: string) => within(el).getByRole('switch', { name })
const rad = (el: HTMLElement, name: string) => within(el).getByRole('radio', { name })
const st = (el: HTMLElement) => within(el).getByRole('status')
const mitem = (name: string) => screen.findByRole('menuitem', { name })
const toolRad = (el: HTMLElement, tool: string, state: '允许' | '要求审批' | '关闭') =>
  rad(within(el).getByRole('radiogroup', { name: tool }), state)

const recordPaths = (method: 'GET' | 'POST', path: RegExp) => {
  const paths: string[] = []
  server.events.on('response:mocked', ({ request }) => {
    const { pathname } = new URL(request.url)
    if (request.method === method && path.test(pathname)) paths.push(pathname)
  })
  return paths
}

const recordBodies = (method: 'PUT' | 'POST' | 'PATCH', path: RegExp) => {
  const bodies: Body[] = []
  server.events.on('request:start', async ({ request }) => {
    if (request.method === method && path.test(new URL(request.url).pathname))
      bodies.push((await request.clone().json()) as Body)
  })
  return bodies
}

const patchMock = (id: string, body: Body) =>
  fetch(`http://localhost/api/mcp-servers/${id}`, {
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
    method: 'PATCH',
  })

const openFromLib = async (user: User, name: string) => {
  await user.click(screen.getByRole('tab', { name: 'MCP 服务' }))
  await user.click(await fbtn(side(), `编辑 MCP 服务：${name}`))
  return side()
}
const openCard = async (user: User, name: string) => {
  await user.click(await fbtn(mcpSec(), `配置 MCP 服务：${name}`))
  return side()
}
const openAdd = async (user: User) => {
  await user.click(screen.getByRole('tab', { name: 'MCP 服务' }))
  await user.click(btn(side(), '添加服务'))
  return side()
}
const fillServer = (el: HTMLElement, name: string, id: string, url: string) => {
  fill(box(el, '服务名称'), name)
  fill(box(el, '标识'), id)
  fill(within(el).getByLabelText('服务地址'), url)
}
const testAndSave = async (user: User, el: HTMLElement) => {
  await user.click(btn(el, '测试连接'))
  await waitFor(() => expect(btn(el, '保存配置')).toBeEnabled())
  await user.click(btn(el, '保存配置'))
}

const finishSignIn = async (popup: { location: { href: string } } | undefined, name: string) => {
  await waitFor(() => expect(popup?.location.href).toContain('/mcp/callback?state='))
  const state = new URL(popup?.location.href ?? '').searchParams.get('state') ?? ''
  const done = await fetch('http://localhost/api/mcp-connections/complete', {
    body: JSON.stringify({ code: 'mock-code', state }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  const { serverId } = (await done.json()) as { serverId: string }
  announceSignInResult({ name, ok: true, serverId, tabId: recallSignIn(state)?.tabId ?? null })
}

const saveMcpTools = async (user: User, puts: Body[], n: number) => {
  await user.click(btn(ed(), '保存草稿'))
  await waitFor(() => expect(puts).toHaveLength(n))
  return (puts[n - 1] as { config: { tools: Body[] } }).config.tools.filter(
    (t) => t['type'] === 'mcp',
  )
}

describe('MCP 服务 添加与配置', () => {
  it('共用请求头添加：必填与冲突校验，测通保存打码；保存后试连 502 按已保存走 PATCH', async () => {
    const { user } = await renderPage()
    const checks = recordBodies('POST', /\/api\/mcp-servers\/check$/)
    const creates = recordBodies('POST', /\/api\/mcp-servers$/)
    const patches = recordBodies('PATCH', /\/api\/mcp-servers\/asset-search$/)
    const p = await openAdd(user)
    await user.click(btn(p, '测试连接'))
    expect(box(p, '服务名称')).toHaveAccessibleDescription('请填写服务名称')
    expect(box(p, '标识')).toHaveAccessibleDescription('请填写标识')

    fillServer(p, '另一个飞书', 'feishu-docs', 'https://docs2.example/mcp')
    await testAndSave(user, p)
    await waitFor(() => expect(box(p, '标识')).toHaveAccessibleDescription(/已被占用/))

    fill(box(p, '标识'), 'feishu-docs-2')
    fill(within(p).getByLabelText('服务地址'), 'https://docs.example/mcp')
    await testAndSave(user, p)
    expect(await within(p).findByRole('alert')).toHaveTextContent('这个地址已经登记过：飞书文档')

    server.use(
      http.post('*/api/mcp-servers/:id/check', () =>
        HttpResponse.json({ detail: '运行时不可用' }, { status: 502 }),
      ),
    )
    fillServer(p, '素材检索', 'asset-search', 'https://assets.example/mcp')
    await user.click(rad(p, 'SSE'))
    await user.click(btn(p, '添加请求头'))
    fill(box(p, '请求头名称 1'), 'X-Api-Key')
    fill(within(p).getByLabelText('请求头的值 1'), 'secret-1234')
    fill(box(p, '对话 ID'), 'x-api-key')
    await user.click(btn(p, '测试连接'))
    expect(box(p, '对话 ID')).toHaveAccessibleDescription('请求头名称不可重复')
    fill(box(p, '对话 ID'), 'Conversation-Id')
    fill(box(p, '幂等键'), 'Idempotency-Key')
    await testAndSave(user, p)

    expect(await within(side()).findByRole('heading', { name: '配置 MCP' })).toBeVisible()
    expect(checks.at(-1)).toMatchObject({
      authMode: 'shared',
      contextHeaders: { conversation_id: 'Conversation-Id', idempotency_key: 'Idempotency-Key' },
      headers: [{ name: 'X-Api-Key', value: 'secret-1234' }],
      transport: 'sse',
    })
    expect(creates.at(-1)).toMatchObject({ id: 'asset-search', name: '素材检索', transport: 'sse' })
    expect(st(side())).toHaveTextContent('运行时不可用')
    expect(within(side()).getByText('••••1234')).toBeVisible()
    fill(box(side(), '幂等键'), '')
    await testAndSave(user, side())
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]?.['contextHeaders']).toEqual({ conversation_id: 'Conversation-Id' })
  })

  it('编辑失败服务、名称地址、自定义超时与请求头：未改不带值，改名须填值，编辑与移除按约定提交', async () => {
    await patchMock('feishu-docs', { timeoutSeconds: 45 })
    const { user } = await renderPage()
    const checks = recordBodies('POST', /\/api\/mcp-servers\/check$/)
    const patches = recordBodies('PATCH', /\/api\/mcp-servers\/feishu-docs$/)

    const broken = await openFromLib(user, '品牌资产库')
    expect(st(broken)).toHaveTextContent('域名解析失败')
    await user.click(btn(broken, '编辑服务名称与地址'))
    fill(within(broken).getByLabelText('服务地址'), 'https://brand-assets.example/mcp')
    await user.click(btn(broken, '测试连接'))
    await waitFor(() => expect(btn(broken, '保存配置')).toBeEnabled())

    const p = await openCard(user, '飞书文档')
    const timeout = within(p).getByRole('radiogroup', { name: '超时' })
    expect(rad(timeout, '45 秒')).toBeChecked()
    await user.click(rad(timeout, '120 秒'))
    expect(within(timeout).queryByRole('radio', { name: '45 秒' })).toBeNull()
    await testAndSave(user, p)
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(checks.at(-1)).toMatchObject({
      headers: [{ name: 'Authorization' }],
      timeoutSeconds: 120,
    })

    await user.click(btn(p, '编辑服务名称与地址'))
    expect(box(p, '标识')).toHaveAttribute('readonly')
    fill(box(p, '服务名称'), '飞书文档（团队）')
    await testAndSave(user, p)
    await waitFor(() => expect(patches[1]).toMatchObject({ name: '飞书文档（团队）' }))

    await user.click(btn(p, '编辑请求头 Authorization'))
    const val = within(p).getByLabelText('请求头的值 1')
    expect(val).toHaveAttribute('placeholder', '••••DEMO')
    fill(box(p, '请求头名称 1'), 'X-Token')
    await user.click(btn(p, '测试连接'))
    expect(val).toHaveAccessibleDescription('请填写请求头的值')

    fill(box(p, '请求头名称 1'), 'Authorization')
    fill(val, 'Bearer new-token')
    await testAndSave(user, p)
    await waitFor(() =>
      expect(patches[2]?.['headers']).toEqual([
        { name: 'Authorization', value: 'Bearer new-token' },
      ]),
    )
    expect(await within(p).findByText('••••oken')).toBeVisible()

    await user.click(btn(p, '编辑请求头 Authorization'))
    await user.click(btn(p, '移除请求头 1'))
    await testAndSave(user, p)
    await waitFor(() => expect(patches[3]?.['headers']).toEqual([]))
  })
})

describe('MCP 服务 等待生成完成', () => {
  it('从工具列表里选查询工具，保存后保留，移除后清空；服务不再提供的工具有提示', async () => {
    await patchMock('feishu-docs', { waitTools: ['gone'] })
    const { user } = await renderPage()
    const patches = recordBodies('PATCH', /\/api\/mcp-servers\/feishu-docs$/)
    const p = await openFromLib(user, '飞书文档')
    const wait = within(p).getByRole('region', { name: '等待生成完成' })
    expect(within(wait).getByRole('listitem', { name: 'gone' })).toHaveTextContent(
      '服务已不提供该工具',
    )
    await user.click(btn(wait, '移除查询工具 gone'))

    await user.click(btn(wait, '选择工具'))
    await user.click(await mitem('读取文档'))
    await testAndSave(user, p)
    await waitFor(() => expect(patches[0]?.['waitTools']).toEqual(['read']))
    expect(within(wait).getByRole('listitem', { name: '读取文档' })).toBeVisible()

    await user.click(btn(wait, '移除查询工具 读取文档'))
    await testAndSave(user, p)
    await waitFor(() => expect(patches[1]?.['waitTools']).toEqual([]))
  })
})

describe('MCP 服务 自有账户、权限与客户端', () => {
  it('自有账户新建免试连；改配置禁试连，缩减权限先确认，关闭开关按 shared 试连', async () => {
    const { open } = stubWindowOpen()
    const { user } = await renderPage()
    const creates = recordBodies('POST', /\/api\/mcp-servers$/)
    const patches = recordBodies('PATCH', /\/api\/mcp-servers\/pickfu$/)
    const checks = recordBodies('POST', /\/api\/mcp-servers\/check$/)

    const add = await openAdd(user)
    fillServer(add, '问卷平台', 'survey', 'https://survey.example/mcp')
    await user.click(sw(add, '使用自有账户'))
    expect(btn(add, '测试连接')).toHaveAttribute('aria-disabled', 'true')
    await user.click(btn(add, '保存配置'))
    expect(await within(side()).findByRole('heading', { name: '配置 MCP' })).toBeVisible()
    expect(creates[0]).toMatchObject({ authMode: 'per_user', id: 'survey' })
    await waitFor(() => expect(btn(side(), '测试连接')).toBeEnabled())
    await user.click(btn(side(), '测试连接'))
    expect(open).toHaveBeenCalledTimes(1)

    const p = await openFromLib(user, 'PickFu')
    await user.click(rad(p, '60 秒'))
    expect(btn(p, '测试连接')).toHaveAttribute('aria-disabled', 'true')
    await user.click(btn(p, '保存配置'))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]).not.toHaveProperty('oauthScopes')

    await waitFor(() => expect(btn(p, '测试连接')).not.toHaveAttribute('aria-disabled'))
    await user.click(btn(p, '测试连接'))
    const scopes = await within(p).findByRole('region', { name: '权限' })
    await user.click(sw(scopes, 'spend'))
    await user.click(btn(scopes, '添加权限'))
    const scopeIn = box(scopes, '新权限名称')
    fill(scopeIn, 'read')
    await user.keyboard('{Enter}')
    expect(scopeIn).toHaveAccessibleDescription()
    fill(scopeIn, 'admin')
    await user.keyboard('{Enter}')

    await user.click(btn(p, '保存配置'))
    const dlg = await screen.findByRole('dialog', { name: '保存确认' })
    expect(dlg).toHaveTextContent('3 人需要重新连接')
    await user.click(btn(dlg, '保存'))
    await waitFor(() =>
      expect(patches.at(-1)).toMatchObject({
        confirmReconnect: true,
        oauthScopes: ['read', 'write', 'admin'],
      }),
    )
    await waitFor(() => expect(btn(p, '重新连接')).toBeVisible())

    await user.click(sw(p, '使用自有账户'))
    await user.click(btn(p, '测试连接'))
    await waitFor(() => expect(checks[0]).toMatchObject({ authMode: 'shared', serverId: 'pickfu' }))
  })

  it('我的账户：取消登录不试连；失效重连中途关开关不自测与 409 重读连接', async () => {
    const { open, windows } = stubWindowOpen()
    const { unmount, user } = await renderPage()
    const checks = recordPaths('POST', /\/api\/mcp-servers\/pickfu\/check$/)
    const p = await openFromLib(user, 'PickFu')

    const acct = await within(p).findByRole('group', { name: '我的账户' })
    await user.click(btn(acct, '断开'))
    expect(await screen.findByText('PickFu 已断开')).toBeVisible()

    await user.click(btn(p, '测试连接'))
    expect(open).toHaveBeenCalledTimes(1)
    await user.click(await fbtn(p, '取消'))
    expect(windows[0]?.close).toHaveBeenCalledTimes(1)
    expect(checks).toHaveLength(0)
    unmount()

    setMockMcpConnections({
      users: { governor: { pickfu: { account: 'demo@example.com', state: 'invalid' } } },
    })
    const { user: u2 } = await renderPage()
    const p2 = await openFromLib(u2, 'PickFu')
    expect(await within(p2).findByRole('alert')).toHaveTextContent('连接已失效')
    await u2.click(btn(p2, '重新连接'))
    await u2.click(sw(p2, '使用自有账户'))
    await finishSignIn(windows[1], 'PickFu')
    await u2.click(sw(p2, '使用自有账户'))
    expect(checks).toHaveLength(0)

    server.use(
      http.post('*/api/mcp-servers/:id/check', () =>
        HttpResponse.json(
          { code: 'mcp_reconnect_required', detail: '连接已失效' },
          { status: 409 },
        ),
      ),
    )
    const before = mockMcpConnectionQueries().filter((q) => q === '').length
    await u2.click(btn(p2, '测试连接'))
    await waitFor(() => expect(st(p2)).toHaveTextContent('连接已失效'))
    await waitFor(() =>
      expect(mockMcpConnectionQueries().filter((q) => q === '')).toHaveLength(before + 1),
    )
  })

  it('需手动配客户端：登录前报错重读，复制回调保存后密钥留空沿用；无回调时隐藏', async () => {
    const { windows } = stubWindowOpen()
    const { queryClient, user } = await renderPage()
    const patches = recordBodies('PATCH', /\/api\/mcp-servers\/user-insights$/)
    const p = await openFromLib(user, '用户洞察')
    await waitFor(() => expect(btn(p, '测试连接')).toBeEnabled())
    const reads = recordPaths('GET', /\/api\/mcp-servers$/)

    await user.click(btn(p, '测试连接'))
    expect(await screen.findByText(/不支持自动注册客户端/)).toBeVisible()
    expect(windows[0]?.close).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(reads).toHaveLength(1))

    expect(await within(p).findByLabelText('回调地址')).toHaveValue(
      'https://iclip.example/mcp/callback',
    )
    await user.click(btn(p, '复制回调地址'))
    await expect(navigator.clipboard.readText()).resolves.toBe('https://iclip.example/mcp/callback')

    fill(box(p, '客户端 ID'), 'iclip-app')
    fill(within(p).getByLabelText('客户端密钥'), 'client-secret-9876')
    await user.click(btn(p, '保存配置'))
    await waitFor(() =>
      expect(patches[0]?.['oauthClient']).toEqual({
        clientId: 'iclip-app',
        clientSecret: 'client-secret-9876',
      }),
    )
    await waitFor(() =>
      expect(within(p).getByLabelText('客户端密钥')).toHaveAttribute('placeholder', '••••9876'),
    )

    fill(box(p, '客户端 ID'), 'iclip-app-2')
    await user.click(btn(p, '保存配置'))
    await waitFor(() => expect(patches[1]?.['oauthClient']).toEqual({ clientId: 'iclip-app-2' }))

    server.use(
      http.get(/\/api\/mcp-servers:callback-url$/, () => HttpResponse.json({ callbackUrl: null })),
    )
    await queryClient.invalidateQueries()
    await waitFor(() => expect(within(p).queryByLabelText('回调地址')).toBeNull())
  })
})

describe('MCP 服务 Agent 绑定、工具权限、发布与删除', () => {
  it('未挂载只读，已停用不可挂；工具三档与键盘/批量写入草稿，挂载摘下、移除、发布与删除', async () => {
    await patchMock('crm-notes', { enabled: false })
    const { queryClient, user } = await renderPage()
    const puts = recordBodies('PUT', /\/agents\/director\/draft$/)

    const ro = await openFromLib(user, '图库检索')
    expect(within(ro).queryByRole('button', { name: '从当前 Agent 移除' })).toBeNull()
    expect(toolRad(ro, 'search_images', '允许')).toBeDisabled()

    const fp = await openCard(user, '飞书文档')
    toolRad(fp, '搜索文档', '允许').focus()
    await user.keyboard('{ArrowRight}')
    await user.keyboard(' ')
    expect(toolRad(fp, '搜索文档', '要求审批')).toBeChecked()
    await user.click(toolRad(fp, '读取文档', '关闭'))
    expect(await saveMcpTools(user, puts, 1)).toEqual([
      { approval_tools: ['search'], server: 'feishu-docs', tools: ['search'], type: 'mcp' },
    ])

    await user.click(btn(fp, '全部设为'))
    await user.click(await mitem('要求审批'))
    const all = ['search', 'read', 'folders', 'comments', 'create', 'update']
    expect(await saveMcpTools(user, puts, 2)).toEqual([
      { approval_tools: all, server: 'feishu-docs', tools: all, type: 'mcp' },
    ])

    await user.click(btn(mcpSec(), '管理 MCP 服务'))
    expect(await within(side()).findByRole('switch', { name: '客户笔记' })).toBeDisabled()
    await user.click(sw(side(), '图库检索'))
    await user.click(sw(side(), '飞书文档'))
    await user.click(btn(side(), '完成'))
    expect(await saveMcpTools(user, puts, 3)).toEqual([
      { approval_tools: [], server: 'image-search', tools: [], type: 'mcp' },
    ])

    await user.click(btn(await openCard(user, '图库检索'), '从当前 Agent 移除'))
    expect(within(side()).getByRole('heading', { name: '管理 MCP 服务' })).toBeVisible()

    await patchMock('crm-notes', { enabled: true })
    await queryClient.invalidateQueries()
    await user.click(btn(mcpSec(), '添加 MCP 服务'))
    await waitFor(() => expect(sw(side(), '客户笔记')).toBeEnabled())
    await user.click(sw(side(), '客户笔记'))
    await user.click(btn(side(), '完成'))
    await user.click(btn(ed(), '发布'))
    expect(await within(mcpSec()).findByRole('alert')).toHaveTextContent('客户笔记 还没有连通过')
    expect(
      within(within(ed()).getByRole('region', { name: '插件' })).queryByRole('alert'),
    ).toBeNull()

    const delServer = async (name: string) => {
      const p = await openFromLib(user, name)
      await user.click(btn(p, '更多操作'))
      await user.click(await mitem('删除服务'))
      await user.click(btn(p, '删除'))
      return p
    }
    const used = await delServer('飞书文档')
    expect(await within(used).findByRole('alert')).toHaveTextContent('还在被这些 agent 使用')
    await user.click(btn(used, '返回'))
    await delServer('图库检索')
    await waitFor(() =>
      expect(within(side()).queryByRole('button', { name: '编辑 MCP 服务：图库检索' })).toBeNull(),
    )
  })
})
