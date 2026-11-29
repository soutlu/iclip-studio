import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLiveConversations } from '@/features/conversations'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { mockConversations, mockVideoProgress } from '@/testing/mocks/conversations'
import {
  addMockCollection,
  addMockConversation,
  loginAs,
  mockAuthUser,
} from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { stubSidebarViewport } from '@/testing/scroll-viewport'
import { SERVER_HELLO, sessionEnvelope } from '@/testing/ws'
import { SidebarConversations } from './-sidebar-conversations'

beforeEach(stubSidebarViewport)

afterEach(() => {
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

function LiveFrames() {
  useLiveConversations()
  return null
}

const seedConversations = (count: number, collectionId: string | null = null) =>
  Array.from({ length: count }, (_, index) => {
    const conversation = addMockConversation(
      `第${index}段`,
      new Date(Date.UTC(2026, 7, 29, 0, index)).toISOString(),
    )
    conversation.collectionId = collectionId
    return conversation
  })

const workFrame = (
  conversationId: string,
  payload: {
    busy: boolean
    last_turn_reason?: 'completed' | 'failed' | 'aborted'
    pending_interaction?: 'none' | 'approval' | 'question'
  },
) => ({
  ...sessionEnvelope(conversationId),
  type: 'event.session.work_changed',
  session_id: conversationId,
  payload: { pending_interaction: 'none', ...payload },
})

const workChanged = (
  conversationId: string,
  payload: {
    busy: boolean
    last_turn_reason?: 'completed' | 'failed' | 'aborted'
    pending_interaction?: 'none' | 'approval' | 'question'
  },
) => {
  const row = mockConversations.find((one) => one.id === conversationId)
  if (row !== undefined) {
    row.activity = {
      ...row.activity,
      busy: payload.busy,
      lastTurnReason: payload.last_turn_reason ?? row.activity.lastTurnReason,
      pendingInteraction: payload.pending_interaction ?? 'none',
    }
    if (payload.busy) row.completedAt = null
  }
  return workFrame(conversationId, payload)
}

const runStarted = (conversationId: string, runId: string) => {
  const row = mockConversations.find((one) => one.id === conversationId)
  if (row === undefined) throw new Error('没有这段对话')
  row.lastRunId = runId
  row.completedAt = null
  return {
    ...sessionEnvelope(conversationId),
    type: 'event.session.updated',
    session_id: conversationId,
    payload: { ...row },
  }
}

const rowUpdated = (row: (typeof mockConversations)[number]) => ({
  ...sessionEnvelope(row.id),
  type: 'event.session.updated',
  session_id: row.id,
  payload: { ...row },
})

const PROGRESS_REFRESH_TIMEOUT = { timeout: 3000 }

const render = async (initialPath = '/') => {
  loginAs(mockAuthUser)
  const user = userEvent.setup()
  const { router, socket } = await renderWithProviders(
    <>
      <LiveFrames />
      <SidebarConversations onStartInCollection={vi.fn()} />
    </>,
    { initialPath },
  )
  return { router, socket, user }
}

const countReads = (pathname: string) => {
  const reads = { count: 0 }
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'GET' && new URL(request.url).pathname === pathname) reads.count += 1
  })
  return reads
}

const renderWithAllPagesLoaded = async () => {
  const rows = seedConversations(50)
  stubIntersectionObserver({ inRange: true })
  const rendered = await render()
  await screen.findByText('第0段')
  expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(50)
  return { ...rendered, rows }
}

const pickFilter = async (user: ReturnType<typeof userEvent.setup>, option: string) => {
  const filter = await screen.findByRole('radiogroup', { name: '任务筛选' })
  await user.click(within(filter).getByRole('radio', { name: new RegExp(`^${option}`) }))
}

const markBusy = (conversation: (typeof mockConversations)[number]) => {
  conversation.activity = { ...conversation.activity, busy: true }
}

describe('SidebarConversations 实时同步', () => {
  it('标了完成又开跑：角标随开跑帧收掉，不等这一轮跑完', async () => {
    const [conversation] = seedConversations(1)
    const { socket, user } = await render()

    await user.click(await screen.findByRole('button', { name: '第0段 的更多操作' }))
    await user.click(await screen.findByRole('menuitem', { name: '标记完成' }))
    expect(await screen.findByLabelText('已完成')).toBeVisible()

    socket.deliver(workChanged(conversation?.id ?? '', { busy: true }))

    expect(await screen.findByLabelText('进行中')).toBeVisible()
    await waitFor(() => expect(screen.queryByLabelText('已完成')).not.toBeInTheDocument())
  })

  it('服务端给对话起了名，侧栏那一行当场跟着改', async () => {
    const [conversation] = seedConversations(1)
    const { socket } = await render()
    await screen.findByText('第0段')

    socket.deliver({
      ...sessionEnvelope(conversation?.id ?? ''),
      type: 'session.meta.updated',
      session_id: conversation?.id ?? '',
      payload: { title: '夜景延时素材生成' },
    })

    expect(await screen.findByText('夜景延时素材生成')).toBeVisible()
    expect(screen.queryByText('第0段')).not.toBeInTheDocument()
  })

  it('视频进度里有这段对话就画角标；视频帧到了重拉视频进度，跑完角标收掉，与轮次角标互不干扰', async () => {
    const [conversation] = seedConversations(1)
    const id = conversation?.id ?? ''
    if (conversation !== undefined) {
      conversation.activity = { busy: true, lastTurnReason: null, pendingInteraction: 'none' }
    }
    mockVideoProgress.set(id, 'queued')
    const { socket } = await render()
    expect(await screen.findByLabelText('视频排队中')).toBeVisible()
    expect(screen.getByLabelText('进行中')).toBeVisible()

    if (conversation !== undefined) {
      conversation.activity = { ...conversation.activity, busy: false, lastTurnReason: 'completed' }
    }
    socket.deliver(workChanged(id, { busy: false, last_turn_reason: 'completed' }))
    await waitFor(() => expect(screen.queryByLabelText('进行中')).not.toBeInTheDocument())
    expect(screen.getByLabelText('视频排队中')).toBeVisible()

    mockVideoProgress.set(id, 'running')
    socket.deliver({
      ...sessionEnvelope(id),
      type: 'event.generation.changed',
      session_id: id,
      payload: {
        id: crypto.randomUUID(),
        kind: 'video',
        operation: 'generate',
        status: 'submitted',
      },
    })
    expect(
      await screen.findByLabelText('视频生成中', undefined, PROGRESS_REFRESH_TIMEOUT),
    ).toBeVisible()

    mockVideoProgress.delete(id)
    socket.deliver({
      ...sessionEnvelope(id),
      type: 'event.generation.changed',
      session_id: id,
      payload: {
        id: crypto.randomUUID(),
        kind: 'video',
        operation: 'generate',
        status: 'completed',
      },
    })
    await waitFor(
      () => expect(screen.queryByLabelText('视频生成中')).not.toBeInTheDocument(),
      PROGRESS_REFRESH_TIMEOUT,
    )
  })

  it('行尾状态跟着帧上的活儿换：跑起来转圈、等待审批、上次失败，跑完了什么都不画', async () => {
    const [conversation] = seedConversations(1)
    const id = conversation?.id ?? ''
    const { socket } = await render()
    await screen.findByText('第0段')

    expect(screen.queryByLabelText('进行中')).not.toBeInTheDocument()
    socket.deliver(workChanged(id, { busy: true }))
    expect(await screen.findByLabelText('进行中')).toBeVisible()

    socket.deliver(workChanged(id, { busy: true, pending_interaction: 'approval' }))
    expect(await screen.findByText('等待审批')).toBeVisible()
    expect(screen.queryByLabelText('进行中')).not.toBeInTheDocument()

    socket.deliver(workChanged(id, { busy: false, last_turn_reason: 'failed' }))
    expect(await screen.findByText('上次失败')).toBeVisible()

    if (conversation !== undefined) {
      conversation.activity = {
        busy: false,
        lastTurnReason: 'completed',
        pendingInteraction: 'none',
      }
    }
    socket.deliver(workChanged(id, { busy: false, last_turn_reason: 'completed' }))
    await waitFor(() => expect(screen.queryByText('上次失败')).not.toBeInTheDocument())
    expect(screen.queryByLabelText('进行中')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('有新回复')).not.toBeInTheDocument()
  })

  it('从没打开过的对话不画未读点：行上带的 completed 与收场帧都不算', async () => {
    const done = addMockConversation('跑完了')
    done.lastRunId = 'run-1'
    done.activity = { busy: false, lastTurnReason: 'completed', pendingInteraction: 'none' }
    const { socket } = await render()
    await screen.findByText('跑完了')

    expect(screen.queryByLabelText('有新回复')).not.toBeInTheDocument()

    socket.deliver(workChanged(done.id, { busy: false, last_turn_reason: 'completed' }))
    await waitFor(() => expect(screen.queryByLabelText('有新回复')).not.toBeInTheDocument())
  })

  it('看着它闲下来之后走开，它又跑完一次：那一行画点，打开或别的标签页看过就灭', async () => {
    const [conversation] = seedConversations(1)
    const id = conversation?.id ?? ''
    const { router, socket } = await render(`/c/${id}`)
    await screen.findByText('第0段')
    expect(screen.queryByLabelText('有新回复')).not.toBeInTheDocument()

    await act(() => router.navigate({ to: '/' }))
    socket.deliver(workChanged(id, { busy: true }))
    socket.deliver(runStarted(id, 'run-2'))
    socket.deliver(workChanged(id, { busy: false, last_turn_reason: 'completed' }))
    expect(await screen.findByLabelText('有新回复')).toBeVisible()

    window.localStorage.setItem('cue.conversations.seen-run', JSON.stringify({ [id]: 'run-2' }))
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'cue.conversations.seen-run' }))
    })
    await waitFor(() => expect(screen.queryByLabelText('有新回复')).not.toBeInTheDocument())

    socket.deliver(workChanged(id, { busy: true }))
    socket.deliver(runStarted(id, 'run-3'))
    socket.deliver(workChanged(id, { busy: false, last_turn_reason: 'completed' }))
    expect(await screen.findByLabelText('有新回复')).toBeVisible()

    await act(() => router.navigate({ params: { conversationId: id }, to: '/c/$conversationId' }))
    await waitFor(() => expect(screen.queryByLabelText('有新回复')).not.toBeInTheDocument())
  })

  it('打开着的对话在折叠的合集里、那一行没渲染出来，照样记得住：展开之后点在', async () => {
    const collection = addMockCollection('夏季亚麻系列')
    const [conversation] = seedConversations(1, collection.id)
    const id = conversation?.id ?? ''
    const { router, socket, user } = await render(`/c/${id}`)
    await screen.findByRole('button', { name: '夏季亚麻系列 (1)' })
    expect(screen.queryByText('第0段')).not.toBeInTheDocument()

    await act(() => router.navigate({ to: '/' }))
    socket.deliver(workChanged(id, { busy: true }))
    socket.deliver(runStarted(id, 'run-2'))
    socket.deliver(workChanged(id, { busy: false, last_turn_reason: 'completed' }))

    await user.click(screen.getByRole('button', { name: '夏季亚麻系列 (1)' }))
    expect(await screen.findByText('第0段')).toBeVisible()
    expect(await screen.findByLabelText('有新回复')).toBeVisible()
  })

  it('另一个窗口新建的对话当场出现，删掉的当场消失', async () => {
    seedConversations(1)
    const { socket } = await render()
    await screen.findByText('第0段')

    const created = addMockConversation('另一个窗口建的')
    socket.deliver({
      ...sessionEnvelope(created.id),
      type: 'event.session.created',
      session_id: created.id,
      payload: { ...created },
    })
    expect(await screen.findByRole('link', { name: '另一个窗口建的' })).toBeVisible()

    created.deletedAt = new Date().toISOString()
    socket.deliver({
      ...sessionEnvelope(created.id),
      type: 'event.session.deleted',
      session_id: created.id,
    })
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: '另一个窗口建的' })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('link', { name: '第0段' })).toBeVisible()
  })

  it('别人的对话跑完了：自己侧栏不重拉，已接上的分页也不收起', async () => {
    seedConversations(21)
    const theirs = addMockConversation('别人的', undefined, '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0009')
    const reads = { topology: 0 }
    server.events.on('request:start', ({ request }) => {
      if (new URL(request.url).pathname === '/api/conversations') reads.topology += 1
    })
    stubIntersectionObserver({ inRange: true })
    const { socket } = await render()
    await waitFor(() => expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(21))
    const before = reads.topology

    socket.deliver(workFrame(theirs.id, { busy: false, last_turn_reason: 'completed' }))
    socket.deliver({
      ...sessionEnvelope(theirs.id),
      type: 'event.generation.changed',
      session_id: theirs.id,
      payload: {
        id: crypto.randomUUID(),
        kind: 'video',
        operation: 'generate',
        status: 'submitted',
      },
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

    expect(reads.topology).toBe(before)
    expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(21)
  })

  it('滚动接上来的那一行收到帧也跟着转圈', async () => {
    const rows = seedConversations(21)
    stubIntersectionObserver({ inRange: true })
    const { socket } = await render()

    await waitFor(() => expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(21))

    socket.deliver(workChanged(rows[0]?.id ?? '', { busy: true }))

    expect(await screen.findByLabelText('进行中')).toBeVisible()
  })

  describe('已接上的分页在列表刷新后不收起', () => {
    it('「全部」下只换了收尾标记：不重拉任务区，行原样留着', async () => {
      const { rows, socket } = await renderWithAllPagesLoaded()
      const listReads = countReads('/api/conversations/ungrouped')
      const topologyReads = countReads('/api/conversations')
      const tail = rows[0]
      if (tail === undefined) throw new Error('没有对话')

      tail.completedAt = new Date().toISOString()
      socket.deliver(rowUpdated(tail))
      expect(await screen.findByLabelText('已完成')).toBeVisible()
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

      expect(listReads.count).toBe(0)
      expect(topologyReads.count).toBe(0)
      expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(50)
    })

    it('别处新建了一段：三页原位从头重拉，重拉期间行都在，原第一页末行挪到第二页仍可见', async () => {
      const { socket } = await renderWithAllPagesLoaded()
      let release: () => void = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const cursors: (string | null)[] = []
      server.use(
        http.get('*/api/conversations/ungrouped', async ({ request }) => {
          cursors.push(new URL(request.url).searchParams.get('cursor'))
          await gate
        }),
      )

      const created = addMockConversation('另一个窗口建的')
      socket.deliver({
        ...sessionEnvelope(created.id),
        type: 'event.session.created',
        session_id: created.id,
        payload: { ...created },
      })

      await waitFor(() => expect(cursors).toHaveLength(1))
      expect(cursors[0]).toBeNull()
      expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(50)
      expect(screen.getByRole('link', { name: '第30段' })).toBeVisible()

      release()
      expect(await screen.findByRole('link', { name: '另一个窗口建的' })).toBeVisible()
      expect(cursors).toHaveLength(3)
      expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(50)
      expect(screen.getByRole('link', { name: '第30段' })).toBeVisible()
    })

    it('接上来的一行被移进合集：重拉之后它离开任务区，其余行都在', async () => {
      const collection = addMockCollection('夏季亚麻系列')
      const { rows, socket } = await renderWithAllPagesLoaded()
      const tail = rows[0]
      if (tail === undefined) throw new Error('没有对话')

      tail.collectionId = collection.id
      socket.deliver(rowUpdated(tail))

      await waitFor(() =>
        expect(screen.queryByRole('link', { name: '第0段' })).not.toBeInTheDocument(),
      )
      expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(49)
      expect(await screen.findByRole('button', { name: '夏季亚麻系列 (1)' })).toBeVisible()
    })

    it('断线重连：任务区原位重拉三页，行都在', async () => {
      const { socket } = await renderWithAllPagesLoaded()
      const listReads = countReads('/api/conversations/ungrouped')
      const handshake = socket.onmessage

      socket.onclose?.()
      await waitFor(
        () => {
          expect(socket.onmessage).not.toBeNull()
          expect(socket.onmessage).not.toBe(handshake)
        },
        { timeout: 3000 },
      )
      socket.deliver(SERVER_HELLO)

      await waitFor(() => expect(listReads.count).toBe(3))
      await waitFor(() =>
        expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(50),
      )
    }, 10_000)

    it('筛「运行中」时接上来的一段跑完了：重拉之后它离开这一档，其余行都在', async () => {
      const rows = seedConversations(25)
      rows.forEach(markBusy)
      const ungroupedStates: (string | null)[] = []
      server.events.on('request:start', ({ request }) => {
        const url = new URL(request.url)
        if (url.pathname === '/api/conversations/ungrouped')
          ungroupedStates.push(url.searchParams.get('state'))
      })
      const viewport = stubIntersectionObserver({ inRange: true })
      const { socket, user } = await render()
      await pickFilter(user, '运行中')
      await waitFor(() =>
        expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(25),
      )
      expect(ungroupedStates.at(-1)).toBe('running')
      await viewport.scroll(false)
      const tail = rows[0]
      if (tail === undefined) throw new Error('没有对话')

      socket.deliver(workChanged(tail.id, { busy: false, last_turn_reason: 'completed' }))

      await waitFor(() =>
        expect(screen.queryByRole('link', { name: '第0段' })).not.toBeInTheDocument(),
      )
      expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(24)
    })
  })
})
