import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { McpServerOut } from '@/shared/api/generated/types.gen'
import { Toaster, toast } from '@/shared/ui/toast'
import { loginAs, mockGovernor } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { AgentPreviewConversation } from '@/routes/-agent-preview-conversation'
import { AgentConfigPage } from './agent-config-page'

type Body = Record<string, unknown>
type User = ReturnType<typeof userEvent.setup>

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

const renderPage = async () => {
  loginAs(mockGovernor)
  const user = userEvent.setup()
  await renderWithProviders(
    <>
      <Toaster />
      <Harness />
    </>,
  )
  await screen.findByRole('button', { name: /^切换 Agent，当前：/ })
  return user
}

afterEach(() => {
  toast.dismiss()
})

const recordBodies = (method: 'PUT' | 'POST' | 'PATCH', path: RegExp) => {
  const bodies: Body[] = []
  server.events.on('request:start', ({ request }) => {
    if (request.method !== method || !path.test(new URL(request.url).pathname)) return
    void request
      .clone()
      .json()
      .then((body: Body) => bodies.push(body))
  })
  return bodies
}

const editor = () => screen.getByRole('region', { name: 'Agent 配置编辑器' })
const mcpSection = () => within(editor()).getByRole('region', { name: 'MCP 服务' })
const sidePanel = () => screen.getByRole('region', { name: '配置调整' })
const button = (panel: HTMLElement, name: string) => within(panel).getByRole('button', { name })

const openLibrary = async (user: User) => {
  await user.click(screen.getByRole('tab', { name: 'MCP 服务' }))
  expect(within(sidePanel()).getByRole('heading', { name: 'MCP 服务' })).toBeVisible()
  return sidePanel()
}

const openFromLibrary = async (user: User, name: string) => {
  const library = await openLibrary(user)
  await user.click(await within(library).findByRole('button', { name: `编辑 MCP 服务：${name}` }))
  return sidePanel()
}

const openCard = async (user: User, name: string) => {
  await user.click(
    await within(mcpSection()).findByRole('button', { name: `配置 MCP 服务：${name}` }),
  )
  return sidePanel()
}

const toolState = (panel: HTMLElement, tool: string, state: '允许' | '要求审批' | '关闭') =>
  within(within(panel).getByRole('radiogroup', { name: tool })).getByRole('radio', {
    name: state,
  })

const savedTools = async (user: User, puts: Body[], count: number) => {
  await user.click(within(editor()).getByRole('button', { name: '保存草稿' }))
  await waitFor(() => expect(puts).toHaveLength(count))
  return (puts[count - 1] as { config: { tools: Body[] } }).config.tools.filter(
    (tool) => tool['type'] === 'mcp',
  )
}

describe('MCP 服务 挂到 Agent', () => {
  it('管理里点一行挂上，工具全部关闭；再点摘下；保存草稿写进 tools', async () => {
    const user = await renderPage()
    const puts = recordBodies('PUT', /\/agents\/director\/draft$/)
    await user.click(within(mcpSection()).getByRole('button', { name: '管理 MCP 服务' }))
    const panel = sidePanel()
    expect(within(panel).getByRole('heading', { name: '管理 MCP 服务' })).toBeVisible()
    expect(await within(panel).findByRole('switch', { name: '飞书文档' })).toBeChecked()
    const gallery = within(panel).getByRole('switch', { name: '图库检索' })
    expect(gallery).not.toBeChecked()
    await user.click(gallery)
    expect(gallery).toBeChecked()
    await user.click(within(panel).getByRole('switch', { name: '飞书文档' }))
    await user.click(within(panel).getByRole('button', { name: '完成' }))

    const card = within(mcpSection()).getByRole('button', { name: '配置 MCP 服务：图库检索' })
    expect(card).toHaveTextContent('0/3')
    expect(within(card).getByRole('img', { name: '已连接' })).toBeInTheDocument()
    expect(
      within(mcpSection()).queryByRole('button', { name: '配置 MCP 服务：飞书文档' }),
    ).toBeNull()

    expect(await savedTools(user, puts, 1)).toEqual([
      { approval_tools: [], server: 'image-search', tools: [], type: 'mcp' },
    ])
    const tools = await openCard(user, '图库检索')
    expect(toolState(tools, 'search_images', '关闭')).toBeChecked()
  })

  it('已停用且没挂上的服务开关不可用', async () => {
    const stopped: McpServerOut = {
      authMode: 'shared',
      createdAt: '2026-11-01T00:00:00Z',
      createdBy: mockGovernor.id,
      description: '查询客户跟进记录',
      enabled: false,
      headers: [],
      id: 'crm-notes',
      lastCheck: null,
      name: '客户笔记',
      oauth: {
        client: 'unknown',
        connectedUsers: 0,
        presetClient: null,
        publishedScopes: null,
        requestedScopes: null,
        scopes: null,
        signInScopes: null,
      },
      timeoutSeconds: 30,
      tools: null,
      transport: 'streamable_http',
      updatedAt: '2026-11-01T00:00:00Z',
      updatedBy: mockGovernor.id,
      url: 'https://crm.example/mcp',
      usedBy: [],
    }
    server.use(http.get('*/api/mcp-servers', () => HttpResponse.json({ items: [stopped] })))
    const user = await renderPage()
    await user.click(within(mcpSection()).getByRole('button', { name: '管理 MCP 服务' }))
    const toggle = await within(sidePanel()).findByRole('switch', { name: '客户笔记' })
    expect(toggle).toBeDisabled()
    expect(toggle).not.toBeChecked()
  })

  it('从当前 Agent 移除：卡片收起，回到管理列表', async () => {
    const user = await renderPage()
    const panel = await openCard(user, '飞书文档')
    await user.click(button(panel, '从当前 Agent 移除'))
    expect(within(sidePanel()).getByRole('heading', { name: '管理 MCP 服务' })).toBeVisible()
    expect(within(mcpSection()).getByRole('button', { name: '添加 MCP 服务' })).toBeVisible()
    expect(screen.getByRole('tab', { name: 'MCP 服务' })).toHaveAttribute('aria-selected', 'true')
    await openLibrary(user)
  })
})

describe('MCP 服务 工具', () => {
  it('允许、要求审批、关闭写成草稿里的 tools 与 approval_tools；计数跟着变；全部设为一次改完', async () => {
    const user = await renderPage()
    const puts = recordBodies('PUT', /\/agents\/director\/draft$/)
    const card = () => within(mcpSection()).getByRole('button', { name: '配置 MCP 服务：飞书文档' })
    expect(
      await within(mcpSection()).findByRole('button', { name: '配置 MCP 服务：飞书文档' }),
    ).toHaveTextContent('2/6')
    const panel = await openCard(user, '飞书文档')
    expect(within(panel).getByRole('img', { name: '已放给 Agent 2 / 6 个工具' })).toBeVisible()
    expect(toolState(panel, '搜索文档', '允许')).toBeChecked()
    expect(toolState(panel, 'folders', '关闭')).toBeChecked()

    await user.click(toolState(panel, 'folders', '要求审批'))
    await user.click(toolState(panel, '读取文档', '关闭'))
    expect(toolState(panel, 'folders', '要求审批')).toBeChecked()
    expect(card()).toHaveTextContent('2/6')
    await user.click(toolState(panel, '搜索文档', '关闭'))
    expect(card()).toHaveTextContent('1/6')
    expect(await savedTools(user, puts, 1)).toEqual([
      { approval_tools: ['folders'], server: 'feishu-docs', tools: ['folders'], type: 'mcp' },
    ])

    await user.click(button(panel, '全部设为'))
    await user.click(await screen.findByRole('menuitem', { name: '要求审批' }))
    expect(card()).toHaveTextContent('6/6')
    const all = ['search', 'read', 'folders', 'comments', 'create', 'update']
    expect(await savedTools(user, puts, 2)).toEqual([
      { approval_tools: all, server: 'feishu-docs', tools: all, type: 'mcp' },
    ])

    await user.click(button(panel, '全部设为'))
    await user.click(await screen.findByRole('menuitem', { name: '关闭' }))
    expect(card()).toHaveTextContent('0/6')
    expect(await savedTools(user, puts, 3)).toEqual([
      { approval_tools: [], server: 'feishu-docs', tools: [], type: 'mcp' },
    ])
  })

  it('三档可用键盘操作：方向键移到下一档，空格选中', async () => {
    const user = await renderPage()
    const panel = await openCard(user, '飞书文档')
    toolState(panel, '搜索文档', '允许').focus()
    await user.keyboard('{ArrowRight}')
    expect(toolState(panel, '搜索文档', '要求审批')).toHaveFocus()
    await user.keyboard(' ')
    expect(toolState(panel, '搜索文档', '要求审批')).toBeChecked()
  })

  it('没挂到当前 Agent 的服务：工具只能看，说明写着先添加', async () => {
    const user = await renderPage()
    const panel = await openFromLibrary(user, '图库检索')
    expect(within(panel).queryByRole('button', { name: '从当前 Agent 移除' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '全部设为' })).toBeNull()
    expect(toolState(panel, 'search_images', '关闭')).toBeChecked()
    expect(toolState(panel, 'search_images', '允许')).toBeDisabled()
  })
})

describe('MCP 服务 发布', () => {
  it('发布检查指到 MCP 项的问题写在「MCP 服务」一节', async () => {
    const user = await renderPage()
    server.use(
      http.post('*/api/agents/director/versions', () =>
        HttpResponse.json(
          {
            detail: '工具 archive 不在飞书文档最后一次发现的工具里',
            problems: [
              {
                message: '工具 archive 不在飞书文档最后一次发现的工具里',
                path: 'tools[5].tools[0]',
              },
            ],
          },
          { status: 422 },
        ),
      ),
    )
    await user.click(within(editor()).getByRole('button', { name: '发布' }))

    expect(await within(mcpSection()).findByRole('alert')).toHaveTextContent('工具 archive')
    expect(
      within(within(editor()).getByRole('region', { name: '插件' })).queryByRole('alert'),
    ).toBeNull()
  })

  it('挂上还没连通过的服务：发布被拦下，原因写在「MCP 服务」一节', async () => {
    const user = await renderPage()
    const posts = recordBodies('POST', /\/agents\/director\/versions$/)
    await user.click(within(mcpSection()).getByRole('button', { name: '管理 MCP 服务' }))
    const notes = await within(sidePanel()).findByRole('switch', { name: '客户笔记' })
    const card = notes.closest('li') as HTMLElement
    expect(within(card).getByRole('img', { name: '未测试连接' })).toBeInTheDocument()
    await user.click(notes)
    await user.click(within(sidePanel()).getByRole('button', { name: '完成' }))

    await user.click(within(editor()).getByRole('button', { name: '发布' }))

    expect(await within(mcpSection()).findByRole('alert')).toHaveTextContent(
      'MCP 服务 客户笔记 还没有连通过，先测试连接再发布',
    )
    expect(
      within(within(editor()).getByRole('region', { name: '插件' })).queryByRole('alert'),
    ).toBeNull()
    expect(posts).toHaveLength(1)
  })
})

describe('MCP 服务 删除', () => {
  it('在用的服务删不掉，原因写在面板里；没人用的删掉后回到库', async () => {
    const user = await renderPage()
    let panel = await openFromLibrary(user, '飞书文档')
    await user.click(button(panel, '更多操作'))
    await user.click(await screen.findByRole('menuitem', { name: '删除服务' }))
    await user.click(button(panel, '删除'))
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      'MCP 服务 飞书文档 还在被这些 agent 使用：AI 导演（director，草稿与当前版本）',
    )

    await user.click(button(panel, '返回'))
    panel = await openFromLibrary(user, '图库检索')
    await user.click(button(panel, '更多操作'))
    await user.click(await screen.findByRole('menuitem', { name: '删除服务' }))
    await user.click(button(panel, '删除'))

    expect(await within(sidePanel()).findByRole('heading', { name: 'MCP 服务' })).toBeVisible()
    await waitFor(() =>
      expect(
        within(sidePanel()).queryByRole('button', { name: '编辑 MCP 服务：图库检索' }),
      ).toBeNull(),
    )
    expect(button(sidePanel(), '编辑 MCP 服务：飞书文档')).toBeVisible()
  })
})
