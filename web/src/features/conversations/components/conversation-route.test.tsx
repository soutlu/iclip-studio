import type { Turn } from '@soutlu/cue-sdk'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { UserFacingError } from '@/shared/api/client'
import { Toaster } from '@/shared/ui/toast'
import { say, textContent, turnOf, withItems } from '@/testing/chat-turns'
import { pasteTextIntoComposer } from '@/testing/editor'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import {
  markMockAwaitingApproval,
  MOCK_LONG_CONVERSATION_ID,
  mockChats,
} from '@/testing/mocks/chats'
import {
  addMockCollection,
  addMockConversation,
  type MockConversation,
} from '@/testing/mocks/conversations'
import { addMockUser, loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { mockMcpConnectionQueries, setMockMcpConnections } from '@/testing/mocks/mcp-connections'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { sessionEnvelope } from '@/testing/ws'
import { conversationsQueryKeys, type SidebarTopology } from '../conversations.api'
import { ConversationRoute } from './conversation-route'
import { ConversationTimeline } from './conversation-timeline'

const TAIL = '这是第 2 轮的回复。'
const CID = 'c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1'
const ROW_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const TS = '2026-08-31T03:00:00Z'
const btn = (name: string | RegExp, s?: HTMLElement) =>
  (s ? within(s) : screen).getByRole('button', { name })
const qBtn = (name: string | RegExp, s?: HTMLElement) =>
  (s ? within(s) : screen).queryByRole('button', { name })

const appendToTail = () =>
  mockChats.updateTurn(CID, 't2', (turn) => withItems(turn, say('t2.1.f3', `${TAIL}再补一句。`)))

const failLatestTurn = () =>
  mockChats.updateTurn(CID, 't2', (turn) => ({
    ...turn,
    error: '模型调用超时',
    outcome: 'failed',
  }))

const addPrompt = (promptId: string, status: 'queued' | 'running', text: string) =>
  mockChats.update(CID, ({ prompts }) => ({
    prompts: [
      ...prompts,
      { content: textContent(text), created_at: TS, prompt_id: promptId, status },
    ],
  }))

const approveCover = (turn: Turn): Turn => ({
  ...turn,
  items: turn.items.map((item) =>
    item.type === 'tool_call' && item.approval !== undefined
      ? {
          ...item,
          approval: { ...item.approval, state: 'approved' },
          outcome: 'completed',
          output: 'ok',
          status: 'ended',
        }
      : item,
  ),
})

let conversation: MockConversation
beforeEach(() => {
  conversation = addMockConversation('对话', undefined, undefined, CID)
})

describe('ConversationRoute', () => {
  it('连接器查询、无上传隐藏附件与加载更早 503 重试', async () => {
    loginAs(mockAuthUser, {
      permissions: mockAuthUser.permissions.filter((p) => p !== 'uploads:write'),
    })
    const conv = addMockConversation('首帧调研')
    conv.agentId = 'replica'
    setMockMcpConnections({ agents: { replica: ['pickfu'] } })
    const user = userEvent.setup()
    const v1 = await renderWithProviders(<ConversationRoute conversationId={conv.id} />)
    await user.click(await screen.findByRole('button', { name: '连接器' }))
    expect(
      within(await screen.findByRole('menu')).getByRole('menuitem', { name: '连接 PickFu' }),
    ).toBeInTheDocument()
    expect(qBtn('添加附件')).toBeNull()
    expect(mockMcpConnectionQueries()).toEqual([`?conversationId=${conv.id}`])
    v1.unmount()

    server.use(
      http.get(
        `*/api/conversations/${MOCK_LONG_CONVERSATION_ID}/turns`,
        () => HttpResponse.json({ detail: '不可用' }, { status: 503 }),
        { once: true },
      ),
    )
    await renderWithProviders(<ConversationRoute conversationId={MOCK_LONG_CONVERSATION_ID} />)
    await screen.findByText('长对话第 24 轮的回复。')
    await user.click(btn('加载更早的消息'))
    await user.click(await screen.findByRole('button', { name: '加载失败，请点击重试' }))
    expect(await screen.findByText('长对话第 1 轮的回复。')).toBeInTheDocument()
  })

  it('流式保选区、乐观发送按 promptId 认领与失败还回输入框', async () => {
    const user = userEvent.setup()
    let fail = false
    server.use(
      http.post(`*/api/conversations/${CID}/prompts`, async ({ request }) => {
        const { prompt_id } = (await request.json()) as { prompt_id: string }
        if (fail) return HttpResponse.json({ detail: '不是你的' }, { status: 403 })
        addPrompt(prompt_id, 'running', '再拆一段')
        return HttpResponse.json({ createdAt: TS, promptId: prompt_id, status: 'running' })
      }),
    )
    await renderWithProviders(<ConversationRoute conversationId={CID} />)
    const earlier = await screen.findByText('这是第 1 轮的回复。')
    const sel = window.getSelection()
    const range = document.createRange()
    range.selectNodeContents(earlier)
    sel?.removeAllRanges()
    sel?.addRange(range)
    appendToTail()
    await screen.findByText(`${TAIL}再补一句。`)
    expect(sel?.toString()).toBe('这是第 1 轮的回复。')
    sel?.removeAllRanges()

    pasteTextIntoComposer(screen.getByLabelText('输入消息'), '再拆一段')
    await user.click(btn('发送'))
    await waitFor(() => expect(screen.getAllByText('再拆一段')).toHaveLength(1))
    const foreign = turnOf({
      ordinal: 3,
      prompt: '再拆一段',
      promptId: 'other',
      status: 'running',
      steps: [],
    })
    mockChats.update(CID, ({ turns }) => ({ turns: [...turns, foreign] }))
    await waitFor(() => expect(screen.getAllByText('再拆一段')).toHaveLength(2))

    fail = true
    pasteTextIntoComposer(screen.getByLabelText('输入消息'), '失败还回')
    await user.click(btn('发送'))
    await waitFor(() => expect(screen.getByLabelText('输入消息')).toHaveTextContent('失败还回'))
  })

  it('修改上一条消息：取消清空、再点填回，转写更新时保留已输入内容', async () => {
    const user = userEvent.setup()
    await renderWithProviders(<ConversationRoute conversationId={CID} />)
    await screen.findByText(TAIL)
    const input = () => screen.getByLabelText('输入消息')
    await user.click(btn('修改', screen.getByLabelText('第 2 轮')))
    expect(screen.getByText('正在修改上一条消息')).toBeInTheDocument()
    await waitFor(() => expect(input()).toHaveTextContent('第 2 个问题'))
    pasteTextIntoComposer(input(), '先不发')
    await user.click(btn('取消'))
    expect(screen.queryByText('正在修改上一条消息')).toBeNull()
    expect(input()).not.toHaveTextContent('第 2 个问题')
    expect(input()).not.toHaveTextContent('先不发')

    await user.click(btn('修改', screen.getByLabelText('第 2 轮')))
    await waitFor(() => expect(input()).toHaveTextContent('第 2 个问题'))
    pasteTextIntoComposer(input(), '改成竖版')
    await waitFor(() => expect(input()).toHaveTextContent('改成竖版'))
    appendToTail()
    await screen.findByText(`${TAIL}再补一句。`)
    expect(input()).toHaveTextContent('改成竖版')
    expect(screen.getByText('正在修改上一条消息')).toBeInTheDocument()
  })

  it('最后一轮未完成时点「继续」发一条普通消息，不重新生成', async () => {
    const user = userEvent.setup()
    failLatestTurn()
    let sent: unknown = null
    let regenerated = false
    server.use(
      http.post(`*/api/conversations/${CID}/prompts`, async ({ request }) => {
        const body = (await request.json()) as { content: unknown; prompt_id: string }
        sent = body.content
        return HttpResponse.json({ createdAt: TS, promptId: body.prompt_id, status: 'running' })
      }),
      http.post(`*/api/conversations/${CID}/turns/*`, () => {
        regenerated = true
        return HttpResponse.json({ createdAt: TS, promptId: 'p1', status: 'running' })
      }),
    )
    await renderWithProviders(<ConversationRoute conversationId={CID} />)
    await screen.findByText(TAIL)
    await user.click(btn('继续', screen.getByLabelText('第 2 轮')))
    await waitFor(() => expect(sent).toEqual([{ text: '继续', type: 'text' }]))
    expect(regenerated).toBe(false)
  })

  it('反馈只在最新一轮：好评直接送出、补充一句聚焦输入框，选标签写说明按 Enter 提交', async () => {
    const user = userEvent.setup()
    const sent: { promptId: string; body: unknown }[] = []
    server.use(
      http.put(`*/api/conversations/${CID}/feedback/:promptId`, async ({ params, request }) => {
        sent.push({ body: await request.json(), promptId: String(params['promptId']) })
        return new HttpResponse(null, { status: 204 })
      }),
    )
    await renderWithProviders(
      <>
        <ConversationRoute conversationId={CID} />
        <Toaster />
      </>,
    )
    await screen.findByText(TAIL)
    const turn2 = screen.getByLabelText('第 2 轮')
    expect(qBtn('反馈', screen.getByLabelText('第 1 轮'))).toBeNull()

    await user.click(btn('反馈', turn2))
    expect(btn('反馈', turn2)).toHaveAttribute('aria-expanded', 'true')
    const field = within(turn2).getByRole('textbox', { name: '补充说明' })
    expect(btn('一键提交', turn2)).toBeDisabled()
    await user.type(field, '  {Enter}')
    expect(sent).toEqual([])

    await user.clear(field)
    await user.click(btn('效果很好', turn2))
    await waitFor(() =>
      expect(sent).toEqual([{ body: { tags: ['good'], turn: 2 }, promptId: 'p_t2' }]),
    )
    expect(await within(turn2).findByRole('button', { name: '已反馈' })).toBeVisible()
    expect(within(turn2).queryByRole('group', { name: '反馈' })).toBeNull()

    await user.click(await screen.findByRole('button', { name: '补充一句' }))
    const again = within(turn2).getByRole('textbox', { name: '补充说明' })
    await waitFor(() => expect(again).toHaveFocus())
    await user.click(btn('分镜不满意', turn2))
    await user.type(again, '第三镜节奏太快{Enter}')
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]?.body).toEqual({ comment: '第三镜节奏太快', tags: ['storyboard'], turn: 2 })
    expect(await screen.findByText('反馈已提交，感谢协助改进')).toBeVisible()
    expect(btn('已反馈', turn2)).toHaveAttribute('aria-expanded', 'false')
  })

  it('失败轮次的反馈入口在失败那一行，默认选「报错/卡顿」并带错误信息；提交失败保留已填内容', async () => {
    const user = userEvent.setup()
    failLatestTurn()
    let fail = true
    let sent: unknown = null
    server.use(
      http.put(`*/api/conversations/${CID}/feedback/:promptId`, async ({ request }) => {
        if (fail) return HttpResponse.json({ detail: '服务繁忙' }, { status: 503 })
        sent = await request.json()
        return new HttpResponse(null, { status: 204 })
      }),
    )
    await renderWithProviders(
      <>
        <ConversationRoute conversationId={CID} />
        <Toaster />
      </>,
    )
    await screen.findByText(TAIL)
    const turn2 = screen.getByLabelText('第 2 轮')
    expect(within(turn2).getAllByRole('button', { name: '反馈' })).toHaveLength(1)
    expect(btn('继续', turn2).parentElement).toContainElement(btn('反馈', turn2))

    await user.click(btn('反馈', turn2))
    expect(btn('报错/卡顿', turn2)).toHaveAttribute('aria-pressed', 'true')
    expect(qBtn('效果很好', turn2)).toBeNull()
    const field = within(turn2).getByRole('textbox', { name: '补充说明' })
    await user.type(field, '点了继续也不动')
    await user.click(btn('一键提交', turn2))
    expect(await screen.findByText(/反馈提交失败，请重试/)).toBeVisible()
    expect(within(turn2).getByRole('group', { name: '反馈' })).toBeVisible()
    expect(field).toHaveValue('点了继续也不动')
    expect(btn('报错/卡顿', turn2)).toHaveAttribute('aria-pressed', 'true')

    await user.keyboard('{Escape}')
    expect(within(turn2).queryByRole('group', { name: '反馈' })).toBeNull()
    expect(btn('反馈', turn2)).toHaveFocus()

    fail = false
    await user.click(btn('反馈', turn2))
    expect(within(turn2).getByRole('textbox', { name: '补充说明' })).toHaveValue('点了继续也不动')
    await user.click(btn('一键提交', turn2))
    await waitFor(() =>
      expect(sent).toEqual({
        comment: '点了继续也不动',
        error: '模型调用超时',
        tags: ['error'],
        turn: 2,
      }),
    )
    expect(await within(turn2).findByRole('button', { name: '已反馈' })).toBeVisible()
  })

  it('重新生成（409、运行禁用与 beforeSend 拦截）及审批浮层 409 与内嵌全周期', async () => {
    const user = userEvent.setup()
    let regenerated = ''
    let conflict = true
    server.use(
      http.post(`*/api/conversations/${CID}/turns/*`, ({ request }) => {
        if (conflict) return HttpResponse.json({ detail: '还在忙' }, { status: 409 })
        regenerated = decodeURIComponent(new URL(request.url).pathname.split('/').pop() ?? '')
        return HttpResponse.json({ createdAt: TS, promptId: 'p1', status: 'running' })
      }),
    )
    const v1 = await renderWithProviders(
      <>
        <ConversationRoute conversationId={CID} />
        <Toaster />
      </>,
    )
    await screen.findByText(TAIL)
    const turn2 = screen.getByLabelText('第 2 轮')
    await user.click(btn('重新生成', turn2))
    expect(await screen.findByText('重新生成失败：还在忙')).toBeInTheDocument()
    conflict = false
    await user.click(btn('重新生成', turn2))
    await waitFor(() => expect(regenerated).toBe('t2:regenerate'))
    addPrompt('pr', 'running', '第 2 个问题')
    await waitFor(() => expect(btn('重新生成', turn2)).toHaveAttribute('aria-disabled', 'true'))
    v1.unmount()
    mockChats.update(CID, () => ({ prompts: [] }))

    const v2 = await renderWithProviders(
      <>
        <ConversationTimeline
          beforeSend={() => Promise.reject(new UserFacingError('草稿保存失败'))}
          conversationId={CID}
        />
        <Toaster />
      </>,
    )
    await screen.findByText(TAIL)
    await user.click(btn('重新生成', screen.getByLabelText('第 2 轮')))
    expect(await screen.findByText('草稿保存失败')).toBeVisible()
    v2.unmount()

    stubIntersectionObserver({ inRange: true })
    markMockAwaitingApproval(CID)
    server.use(
      http.post(`*/api/conversations/${CID}/interactions/:id`, () =>
        HttpResponse.json({ detail: '已决定' }, { status: 409 }),
      ),
    )
    const ov = await renderWithProviders(
      <>
        <ConversationTimeline conversationId={CID} overlay={<p>轨迹</p>} />
        <Toaster />
      </>,
    )
    const ovCard = await screen.findByRole('region', { name: '等待审批' })
    expect(screen.getByTestId('chat-scroller')).not.toContainElement(ovCard)
    await user.click(btn(/同意/, ovCard))
    expect(await screen.findByText('该步骤已做出决定，无法再次提交')).toBeInTheDocument()
    ov.unmount()

    let decided: unknown = null
    server.use(
      http.post(`*/api/conversations/${CID}/interactions/:id`, async ({ request }) => {
        decided = await request.json()
        return new HttpResponse(null, { status: 204 })
      }),
    )
    await renderWithProviders(<ConversationRoute conversationId={CID} />)
    const card = await screen.findByRole('region', { name: '等待审批' })
    expect(screen.getByTestId('chat-scroller')).toContainElement(card)
    expect(screen.getAllByText('写入文件')).toHaveLength(1)
    addPrompt('pq', 'queued', '配音')
    expect(await screen.findByText('1 条消息等待发送')).toBeInTheDocument()
    expect(qBtn('立即发送')).toBeNull()
    await user.click(btn(/同意/, card))
    await waitFor(() => expect(decided).toEqual({ approved: true }))
    mockChats.updateTurn(CID, 'ta', approveCover)
    await waitFor(() => expect(screen.queryByRole('region', { name: '等待审批' })).toBeNull())
    expect(screen.getByText('已同意')).toBeInTheDocument()
  })

  it('治理者只读、防重分叉与已删态；合集标签随拓扑、标题重连竞态保留最新帧', async () => {
    const other = addMockUser('小王')
    loginAs(mockAuthUser, { permissions: [...mockAuthUser.permissions, 'users:manage'] })
    conversation.ownerUserId = other.id
    let [forkCalls, forkTurn] = [0, 0]
    const copy = addMockConversation('分叉副本')
    server.use(
      http.post(`*/api/conversations/${CID}:fork`, async ({ request }) => {
        forkCalls += 1
        forkTurn = ((await request.json()) as { turn: number }).turn
        return HttpResponse.json(
          { conversation: { ...copy, forkTurn, forkedFrom: crypto.randomUUID() } },
          { status: 201 },
        )
      }),
    )
    const forked = vi.fn()
    const user = userEvent.setup()
    const v1 = await renderWithProviders(
      <ConversationRoute conversationId={CID} onForked={forked} />,
    )
    expect(await screen.findByText('只读 · 小王 的任务')).toBeVisible()
    expect(screen.queryByLabelText('输入消息')).toBeNull()
    const forkBtns = await screen.findAllByRole('button', { name: '从此处另开任务' })
    expect(qBtn('反馈')).toBeNull()
    await user.dblClick(forkBtns[forkBtns.length - 1] as HTMLElement)
    await waitFor(() => expect(forked).toHaveBeenCalledWith(copy.id))
    expect([forkCalls, forkTurn]).toEqual([1, 2])
    addPrompt('pq', 'queued', '插队')
    expect(await screen.findByText('1 条消息等待发送')).toBeInTheDocument()
    expect(qBtn('撤回')).toBeNull()
    v1.unmount()

    conversation.deletedAt = '2026-09-04T00:00:00Z'
    const del = await renderWithProviders(<ConversationRoute conversationId={CID} />)
    expect(await screen.findByText('已删除 · 小王 的任务')).toBeVisible()
    expect(screen.getByRole('note', { name: '只读说明' })).toHaveTextContent('小王，已删除')
    del.unmount()

    const row = addMockConversation('夜景延时素材生成', undefined, undefined, ROW_ID)
    const col = addMockCollection('夏季亚麻系列')
    let release = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    let [staleReading, staleDone] = [false, false]
    server.use(
      http.get(`*/api/conversations/${ROW_ID}`, async () => {
        const conversation = { ...row }
        if (conversation.title === '旧补读名') {
          staleReading = true
          await gate
          staleDone = true
        }
        return HttpResponse.json({ conversation })
      }),
    )
    const { queryClient, socket } = await renderWithProviders(
      <ConversationRoute conversationId={ROW_ID} />,
    )
    expect(await screen.findByRole('heading', { name: '夜景延时素材生成' })).toBeVisible()
    const topo = (g: boolean): SidebarTopology => ({
      collections: [
        {
          conversationCount: g ? 1 : 0,
          id: col.id,
          name: col.name,
          page: { items: g ? [row] : [], nextCursor: null },
          updatedAt: col.updatedAt,
        },
      ],
      ungrouped: { items: g ? [] : [row], nextCursor: null },
      ungroupedCount: g ? 0 : 1,
    })
    act(() => {
      queryClient.setQueryData(conversationsQueryKeys.sidebar('all'), topo(true))
    })
    expect(screen.getByText('夏季亚麻系列')).toBeVisible()
    act(() => {
      queryClient.setQueryData(conversationsQueryKeys.sidebar('open'), topo(false), {
        updatedAt: Date.now() + 1000,
      })
    })
    expect(screen.queryByText('夏季亚麻系列')).toBeNull()

    row.title = '旧补读名'
    act(() => {
      socket.onclose?.()
    })
    await waitFor(() => expect(staleReading).toBe(true), { timeout: 3000 })
    row.title = '重连后最新名'
    const meta = {
      ...sessionEnvelope(ROW_ID),
      payload: { title: '重连后最新名' },
      session_id: ROW_ID,
      type: 'session.meta.updated',
    }
    act(() => {
      socket.deliver(meta)
    })
    expect(await screen.findByRole('heading', { name: '重连后最新名' })).toBeVisible()
    release()
    await waitFor(() => expect(staleDone).toBe(true))
    expect(screen.getByRole('heading', { name: '重连后最新名' })).toBeVisible()
  })
})
