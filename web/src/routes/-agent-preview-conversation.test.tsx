import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { AgentConfigPage } from '@/features/agent-config'
import { Toaster } from '@/shared/ui/toast'
import { pasteTextIntoComposer } from '@/testing/editor'
import { loginAs, mockGovernor } from '@/testing/mocks/handlers'
import { mockMcpConnectionQueries, setMockMcpConnections } from '@/testing/mocks/mcp-connections'
import { server } from '@/testing/mocks/server'
import { putMockWorkspaceFile } from '@/testing/mocks/workspace'
import { renderWithProviders } from '@/testing/render'
import { FakeTranscriptServer } from '@/testing/transcript-server'
import { AgentPreviewConversation } from './-agent-preview-conversation'

type PromptBody = { prompt_id: string; content: { type: string; text?: string }[] }
type User = ReturnType<typeof userEvent.setup>

const T0 = '2026-11-01T08:00:00.000Z'
const T1 = '2026-11-01T08:00:05.000Z'
const REPLY = '可以，先拍网面细节。'

const setup = () => {
  const fake = new FakeTranscriptServer()
  const opened: { agentId: string; body: unknown; id: string }[] = []
  const prompts: { conversationId: string; body: PromptBody }[] = []
  const aborts: string[] = []
  const state: {
    reply: 'finish' | 'hold' | 'unavailable'
    write?: { path: string; content: string }
  } = { reply: 'finish' }

  const pushTurn = (id: string, body: PromptBody, finish: boolean) => {
    const turn = {
      content: body.content,
      kind: 'turn',
      ordinal: 1,
      origin: { kind: 'user' },
      startedAt: T0,
      state: 'running',
      triggerPromptId: body.prompt_id,
      turnId: 't1',
    }
    const prompt = { createdAt: T0, promptId: body.prompt_id, status: 'running' }
    const step = {
      endedAt: T1,
      kind: 'step',
      ordinal: 1,
      startedAt: T0,
      state: 'completed',
      stepId: 't1.1',
      turnId: 't1',
    }
    const frame = { frameId: 't1.1.f1', kind: 'text', role: 'assistant', text: REPLY }
    const ops: unknown[] = [
      { op: 'prompt.upsert', prompt },
      { op: 'turn.upsert', turn },
      { meta: { activity: 'turn' }, op: 'meta.merge' },
    ]
    if (finish) {
      ops.push({ op: 'step.upsert', step, turnId: 't1' })
      if (state.write !== undefined) {
        const { content, path } = state.write
        putMockWorkspaceFile(id, path, content)
        const write = {
          display: { content, kind: 'file_io', operation: 'write', path },
          frameId: 't1.1.f0',
          kind: 'tool',
          name: 'write_file',
          state: 'done',
          toolCallId: 'call_write',
        }
        ops.push({ frame: write, op: 'frame.upsert', stepId: 't1.1', turnId: 't1' })
      }
      ops.push(
        { frame, op: 'frame.upsert', stepId: 't1.1', turnId: 't1' },
        { op: 'turn.upsert', turn: { ...turn, endedAt: T1, state: 'completed' } },
        { op: 'prompt.upsert', prompt: { ...prompt, finishedAt: T1, status: 'completed' } },
        { meta: { activity: 'idle' }, op: 'meta.merge' },
      )
    }
    fake.push(id, 'main', ops as never)
  }

  server.use(
    ...fake.handlers(),
    http.post('*/api/agents/:agentId/previews', async ({ params, request }) => {
      const raw = await request.text()
      const id = `0199bbbb-0000-7000-8000-00000000000${opened.length + 1}`
      const agentId = String(params['agentId'])
      const body: unknown = raw === '' ? null : JSON.parse(raw)
      opened.push({ agentId, body, id })
      fake.seed(id, 'main', { items: [], title: '测试预览' })
      const versionId = (body as { versionId?: string } | null)?.versionId ?? null
      return HttpResponse.json({ agentId, createdAt: T0, id, versionId }, { status: 201 })
    }),
    http.post('*/api/conversations/:id/prompts', async ({ params, request }) => {
      const conversationId = String(params['id'])
      const body = (await request.json()) as PromptBody
      prompts.push({ body, conversationId })
      if (state.reply === 'unavailable')
        return HttpResponse.json(
          { code: 'agent_unavailable', detail: '草稿还没有选模型，无法试用' },
          { status: 409 },
        )
      pushTurn(conversationId, body, state.reply === 'finish')
      return HttpResponse.json({ createdAt: T0, promptId: body.prompt_id, status: 'running' })
    }),
    http.post('*/api/conversations/:id/prompts/*', ({ request }) => {
      aborts.push(new URL(request.url).pathname)
      return new HttpResponse(null, { status: 204 })
    }),
  )
  return { aborts, fake, opened, prompts, state }
}

const renderPage = async (fake: FakeTranscriptServer) => {
  loginAs(mockGovernor)
  function Harness() {
    const [agentId, setAgentId] = useState<string | undefined>('director')
    return (
      <>
        <AgentConfigPage
          agentId={agentId}
          onAgentChange={setAgentId}
          PreviewConversation={AgentPreviewConversation}
        />
        <Toaster />
      </>
    )
  }
  await renderWithProviders(<Harness />, { createSocket: fake.createSocket })
  await screen.findByRole('button', { name: /^切换 Agent，当前：/ })
  return userEvent.setup({ delay: null })
}

const pv = () => screen.getByRole('region', { name: 'Agent 预览' })
const ed = () => screen.getByRole('region', { name: 'Agent 配置编辑器' })
const input = () => within(pv()).getByRole('textbox', { name: '输入消息' })
const btn = (el: HTMLElement, name: string | RegExp) => within(el).getByRole('button', { name })
const mrad = (name: RegExp) => screen.findByRole('menuitemradio', { name })
const shown = (text: string) =>
  within(pv())
    .queryAllByText(text)
    .filter((n) => n.closest('[aria-hidden="true"]') === null)
const send = async (user: User, text: string) => {
  pasteTextIntoComposer(input(), text)
  await user.click(btn(pv(), '发送'))
}

const switchAgent = async (user: User, label: string) => {
  await user.click(btn(ed(), /^切换 Agent，当前：/))
  const list = await screen.findByRole('dialog', { name: '切换 Agent' })
  await user.click(within(list).getByRole('option', { name: new RegExp(`^${label}`) }))
  await screen.findByRole('button', { name: `切换 Agent，当前：${label}` })
}

describe('Agent 配置页的测试预览', () => {
  it('懒创建、连接器上下文、多 Agent 隔离、版本切换与重置对话', async () => {
    setMockMcpConnections({ drafts: { director: ['pickfu'] }, users: {} })
    const b = setup()
    const user = await renderPage(b.fake)
    const verRes = (await (
      await fetch('http://localhost/api/agents/director/versions')
    ).json()) as { items: { id: string; version: number }[] }
    const v5 = verRes.items.find((i) => i.version === 5)

    expect(b.opened).toHaveLength(0)
    expect(btn(pv(), '新建测试对话')).toHaveAttribute('aria-disabled', 'true')
    await user.click(await within(pv()).findByRole('button', { name: '连接器' }))
    expect(
      within(await screen.findByRole('menu')).getByRole('menuitem', { name: '连接 PickFu' }),
    ).toBeInTheDocument()
    expect(mockMcpConnectionQueries()).toEqual(['?agentId=director&draft=true'])
    await user.keyboard('{Escape}')

    await send(user, '导演草稿试一条')
    await waitFor(() => expect(shown(REPLY)).toHaveLength(1))
    expect(await within(pv()).findByRole('button', { name: '复制' })).toBeInTheDocument()
    expect(within(pv()).queryByRole('button', { name: '反馈' })).toBeNull()
    expect(b.opened).toEqual([{ agentId: 'director', body: {}, id: b.opened[0]?.id }])
    await waitFor(() =>
      expect(mockMcpConnectionQueries().at(-1)).toBe(`?conversationId=${b.opened[0]?.id ?? ''}`),
    )

    await switchAgent(user, '分镜助手')
    expect(shown('导演草稿试一条')).toHaveLength(0)
    await switchAgent(user, 'AI 导演')
    expect(shown('导演草稿试一条')).toHaveLength(1)

    await user.click(btn(pv(), '新建测试对话'))
    await waitFor(() => expect(shown(REPLY)).toHaveLength(0))
    expect(b.opened).toHaveLength(1)

    await user.click(btn(ed(), /^查看版本，当前：/))
    await user.click(await mrad(/^v5，/))
    await send(user, '试一下 v5')
    await waitFor(() => expect(shown(REPLY)).toHaveLength(1))
    expect(b.opened.map((i) => i.body)).toEqual([{}, { versionId: v5?.id }])
  })

  it('草稿先存再开再发；保存 500 与 409 装配失败保留输入；多轮复用与中止', async () => {
    const b = setup()
    const order: string[] = []
    server.events.on('request:start', ({ request }) => {
      const p = new URL(request.url).pathname
      if (request.method === 'PUT' && p.endsWith('/agents/director/draft')) order.push('save')
      if (request.method === 'POST' && p.endsWith('/previews')) order.push('open')
      if (request.method === 'POST' && p.endsWith('/prompts')) order.push('prompt')
    })
    const err500 = () => HttpResponse.json({ detail: '出错' }, { status: 500 })
    server.use(http.put('*/api/agents/director/draft', err500, { once: true }))
    const user = await renderPage(b.fake)
    await user.click(btn(ed(), '管理插件'))
    const side = screen.getByRole('region', { name: '配置调整' })
    await user.click(within(side).getByRole('switch', { name: '镜头组表' }))
    await user.click(btn(side, '完成'))

    await send(user, '试一下')
    expect(await within(pv()).findByRole('alert')).toHaveTextContent('草稿保存失败')
    expect(input()).toHaveTextContent('试一下')
    expect(b.opened).toHaveLength(0)

    order.length = 0
    b.state.reply = 'unavailable'
    await user.click(btn(pv(), '发送'))
    expect(await within(pv()).findByRole('alert')).toHaveTextContent('草稿还没有选模型，无法试用')
    expect(order).toEqual(['save', 'open', 'prompt'])

    b.state.reply = 'hold'
    await user.click(btn(pv(), '发送'))
    await user.click(await within(pv()).findByRole('button', { name: '停止' }))
    const abortUrl = `/api/conversations/${b.opened[0]?.id}/prompts/${b.prompts[1]?.body.prompt_id}:abort`
    await waitFor(() => expect(b.aborts).toEqual([abortUrl]))
    expect(b.opened).toHaveLength(1)
  })
})

describe('测试预览的「文件」页签', () => {
  const DIR = '竞品调研'
  const NAME = '猫咪印花网面一脚蹬_亚马逊竞品调研.md'
  const report = { content: '## 竞品概览\n\n主打网面透气与猫咪印花', path: `${DIR}/${NAME}` }
  const tab = (name: string) => within(pv()).getByRole('tab', { name })

  it('还没有测试对话时是空态，有了对话后列出这段对话写的文件，点开能看到内容，文件变化时跟着刷新', async () => {
    const b = setup()
    b.state.write = report
    const user = await renderPage(b.fake)

    await user.click(tab('文件'))
    expect(tab('文件')).toHaveAttribute('aria-selected', 'true')
    expect(await within(pv()).findByText('暂无文件')).toBeVisible()

    await user.click(tab('测试预览'))
    await send(user, '整理竞品调研')
    await waitFor(() => expect(shown(REPLY)).toHaveLength(1))
    await user.click(tab('文件'))
    await user.click(await within(pv()).findByRole('treeitem', { name: NAME }))
    expect(await within(pv()).findByRole('heading', { name: report.path })).toBeVisible()
    expect(await within(pv()).findByText('主打网面透气与猫咪印花')).toBeVisible()

    const id = b.opened[0]?.id ?? ''
    const added = `${DIR}/差评汇总.md`
    putMockWorkspaceFile(id, report.path, '## 竞品概览\n\n补充了价格带')
    putMockWorkspaceFile(id, added, '尺码偏小')
    b.fake.broadcast({
      payload: {
        changes: [
          { change: 'modified', path: report.path },
          { change: 'created', path: added },
        ],
      },
      session_id: id,
      timestamp: T1,
      type: 'event.fs.changed',
    })
    expect(await within(pv()).findByText('补充了价格带')).toBeVisible()
    await user.click(btn(pv(), '返回文件列表'))
    expect(await within(pv()).findByRole('treeitem', { name: '差评汇总.md' })).toBeVisible()
  })

  it('点对话里工具行的文件名，切到「文件」并打开那份文件', async () => {
    const b = setup()
    b.state.write = report
    const user = await renderPage(b.fake)

    await send(user, '整理竞品调研')
    await waitFor(() => expect(shown(REPLY)).toHaveLength(1))
    const results = within(pv()).getByRole('list', { name: '本轮结果' })
    const toolName = within(pv())
      .getAllByRole('button', { name: NAME })
      .find((button) => !results.contains(button))
    await user.click(toolName as HTMLElement)

    expect(tab('文件')).toHaveAttribute('aria-selected', 'true')
    expect(await within(pv()).findByRole('heading', { name: report.path })).toBeVisible()
    expect(await within(pv()).findByText('主打网面透气与猫咪印花')).toBeVisible()
  })
})
