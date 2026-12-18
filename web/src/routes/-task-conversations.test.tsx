import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useLiveConversations } from '@/features/conversations'
import { routeTree } from '@/routeTree.gen'
import { queryClient } from '@/shared/api/query-client'
import { TranscriptProvider } from '@/shared/transcript/transcript-provider'
import { toast, Toaster } from '@/shared/ui/toast'
import {
  ArtifactRegistry,
  WorkbenchOpenRequestProvider,
  WorkbenchRegistryProvider,
} from '@/shared/workbench'
import { mockVideoProgress } from '@/testing/mocks/conversations'
import {
  addMockConversation,
  addMockTask,
  loginAs,
  mockAuthUser,
  mockGovernor,
} from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockDelivery, mockTaskProduct, mockTaskUser } from '@/testing/mocks/tasks'
import { renderWithProviders, renderWithTooltip } from '@/testing/render'
import { FakeSocket, SERVER_HELLO, sessionEnvelope } from '@/testing/ws'
import { TaskRelatedConversations } from './-task-related-conversations'

function LiveFrames() {
  useLiveConversations()
  return null
}
const failJson = (detail: string, status = 503) => HttpResponse.json({ detail }, { status })
const renderRelated = async (taskId: string, who = mockAuthUser) => {
  loginAs(who)
  server.use(http.get('*/api/generations', () => HttpResponse.json({ items: [] })))
  return {
    ...(await renderWithProviders(
      <>
        <LiveFrames />
        <TaskRelatedConversations taskId={taskId} />
      </>,
    )),
    user: userEvent.setup({ delay: null }),
  }
}
const videoFrame = (id: string, kind: 'video' | 'image' = 'video') => ({
  ...sessionEnvelope(id),
  payload: {
    id: crypto.randomUUID(),
    kind,
    operation: 'generate',
    shot_index: 1,
    status: 'pending',
  },
  session_id: id,
  type: 'event.generation.changed',
})
afterEach(() => vi.useRealTimers())

describe('需求单关联任务与实时同步', () => {
  it('失败重试、普通用户与治理者可见范围', async () => {
    const task = addMockTask('夏季口播视频')
    const own = addMockConversation('我的创作')
    own.taskId = task.id
    const other = addMockConversation('同事创作', undefined, mockGovernor.id)
    other.taskId = task.id
    let fail = true
    server.use(
      http.get('*/api/conversations/by-task/:id', () => (fail ? failJson('失败') : undefined)),
    )

    const plain = await renderRelated(task.id)
    expect(await screen.findByRole('alert')).toHaveTextContent('关联任务加载失败')
    fail = false
    await plain.user.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('heading', { name: own.title })).toBeVisible()
    expect(
      screen.getByRole('link', { name: `打开任务：${own.title}（新标签页）` }),
    ).toHaveAttribute('href', `/c/${own.id}`)
    expect(screen.queryByRole('heading', { name: other.title })).toBeNull()
    plain.unmount()

    await renderRelated(task.id, mockGovernor)
    expect(await screen.findByRole('heading', { name: other.title })).toBeVisible()
    expect(screen.queryByText('仅我的任务')).toBeNull()
  })

  it.each([
    ['agent:read', '当前账号没有查看关联任务的权限'],
    ['generation:read', '当前账号没有查看视频的权限'],
  ])('缺少 %s 显示权限说明且不请求受限接口', async (perm, msg) => {
    const task = addMockTask('权限需求单')
    addMockConversation('权限对话').taskId = task.id
    const paths: string[] = []
    server.events.on('request:start', ({ request }) => {
      const p = new URL(request.url).pathname
      if (p.startsWith('/api/conversations') || p === '/api/generations') paths.push(p)
    })
    await renderRelated(task.id, {
      ...mockAuthUser,
      permissions: mockAuthUser.permissions.filter((i) => i !== perm),
    })
    expect(await screen.findByText(msg)).toBeVisible()
    if (perm === 'agent:read') expect(paths).toEqual([])
    else
      expect(new Set(paths)).toEqual(
        new Set([`/api/conversations/by-task/${task.id}`, '/api/conversations/video-progress']),
      )
  })

  it('实时帧同步：忽略无关/图片帧，视频帧刷进度，新挂对话与重连触发重拉', async () => {
    const task = addMockTask('实时需求单')
    const conv = addMockConversation('空闲尝试', undefined, mockAuthUser.id)
    conv.taskId = task.id
    const reads = { list: 0, progress: 0, row: 0 }
    server.events.on('request:start', ({ request }) => {
      const p = new URL(request.url).pathname
      if (p.startsWith('/api/conversations/by-task/')) reads.list += 1
      if (p === `/api/conversations/${conv.id}`) reads.row += 1
      if (p === '/api/conversations/video-progress') reads.progress += 1
    })
    const own = await renderRelated(task.id)
    const row = await screen.findByRole('region', { name: conv.title })
    const p0 = reads.progress
    act(() => own.socket.deliver(videoFrame(crypto.randomUUID())))
    act(() => own.socket.deliver(videoFrame(conv.id, 'image')))
    await act(() => new Promise((r) => setTimeout(r, 40)))
    expect(reads.row).toBe(0)

    mockVideoProgress.set(conv.id, 'queued')
    act(() => own.socket.deliver(videoFrame(conv.id)))
    expect(await within(row).findByText('排队中', undefined, { timeout: 3000 })).toBeVisible()
    expect([reads.progress, reads.list]).toEqual([p0 + 1, 1])

    const added = addMockConversation('新挂上的尝试', undefined, mockAuthUser.id)
    added.taskId = task.id
    act(() =>
      own.socket.deliver({
        ...sessionEnvelope(added.id),
        payload: { ...added },
        session_id: added.id,
        type: 'event.session.updated',
      }),
    )
    expect(await screen.findByRole('region', { name: '新挂上的尝试' })).toBeVisible()
    expect(reads.list).toBe(2)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    own.socket.onclose?.()
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    vi.useRealTimers()
    act(() => own.socket.deliver(SERVER_HELLO))
    await waitFor(() => expect(reads.list).toBe(3))
  })
})

describe('需求单开始创作：填进输入框，确认后再发送', () => {
  const renderAt = async (initialPath: string) => {
    const router = createRouter({
      history: createMemoryHistory({ initialEntries: [initialPath] }),
      routeTree,
    })
    await router.load()
    renderWithTooltip(
      <QueryClientProvider client={queryClient}>
        <TranscriptProvider createSocket={() => new FakeSocket() as unknown as WebSocket}>
          <WorkbenchRegistryProvider registry={new ArtifactRegistry()}>
            <WorkbenchOpenRequestProvider>
              <RouterProvider router={router} />
              <Toaster />
            </WorkbenchOpenRequestProvider>
          </WorkbenchRegistryProvider>
        </TranscriptProvider>
      </QueryClientProvider>,
    )
    return { router, user: userEvent.setup({ delay: null }) }
  }
  afterEach(() => {
    queryClient.clear()
    toast.dismiss()
    sessionStorage.clear()
  })

  type Sent = { method: string; path: string; body: Promise<unknown> }
  const recordRequests = () => {
    const sent: Sent[] = []
    server.events.on('request:start', ({ request }) => {
      sent.push({
        body: request
          .clone()
          .text()
          .then((text) => (text === '' ? null : (JSON.parse(text) as unknown))),
        method: request.method,
        path: new URL(request.url).pathname,
      })
    })
    return sent
  }
  const conversationWrites = (sent: readonly Sent[]) =>
    sent.filter((each) => each.method === 'POST' && each.path.startsWith('/api/conversations'))
  const startFromPanel = async (user: ReturnType<typeof userEvent.setup>) => {
    const panel = await screen.findByRole('region', { name: '需求详情' })
    await user.click(within(panel).getByRole('button', { name: '开始创作' }))
  }
  const composer = () => screen.getByLabelText('输入消息')
  const IMAGE = 'https://example.com/a.jpg'
  const V1 = {
    durationMs: null,
    fileName: '户外改版_V1.mp4',
    sizeBytes: 1024,
    url: 'https://example.com/v1.mp4',
  }

  it('不是待修改：到首页填完整消息，不读对话、发送前不建对话；发送时带上需求单与标题', async () => {
    loginAs(mockAuthUser)
    const task = addMockTask('夏季通勤', {
      description: '展示鞋面质感',
      products: [mockTaskProduct('SBLS2407M', 'Black', [IMAGE])],
    })
    const sent = recordRequests()
    const { router, user } = await renderAt(`/tasks?task=${task.id}`)
    await startFromPanel(user)

    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    await waitFor(() => expect(composer()).toHaveTextContent('创作要求展示鞋面质感视频规格'))
    expect(within(composer()).getByText('a.jpg')).toBeVisible()
    await waitFor(() => expect(router.state.location.search).toEqual({}))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(sent.some((each) => each.path.includes('/by-task/'))).toBe(false)
    expect(conversationWrites(sent)).toEqual([])

    await screen.findByRole('button', { name: '分镜 Agent' })
    await user.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/c\//))
    const [created, prompt] = conversationWrites(sent)
    expect(created?.path).toBe('/api/conversations')
    expect(await created?.body).toMatchObject({ taskId: task.id, title: '夏季通勤' })
    const { content } = (await prompt?.body) as { content: { type: string; text?: string }[] }
    expect(content.map((part) => part.type)).toEqual(['text', 'image'])
    expect(content[0]?.text).toMatch(
      /^请根据以下要求创作视频，用中文回复。\n\n创作要求\n展示鞋面质感\n/,
    )
    expect(content[0]?.text).toMatch(/\n\n产品（Black）\n$/)
  })

  it('待修改：选已有对话只填修改意见与上一版视频，选新开对话到首页填完整消息，都不发送', async () => {
    loginAs(mockAuthUser)
    const task = addMockTask('户外改版', {
      description: '展示鞋面质感',
      products: [mockTaskProduct('SBLS2407M', 'Black', [IMAGE])],
      deliveries: [
        mockDelivery({
          feedback: '换成户外场景',
          outcome: 'changes_requested',
          resolvedBy: mockTaskUser(mockGovernor),
          video: V1,
        }),
      ],
    })
    const conversation = addMockConversation('第一次尝试')
    conversation.taskId = task.id
    const sent = recordRequests()
    const { router, user } = await renderAt(`/tasks?task=${task.id}`)

    await startFromPanel(user)
    await user.click(await screen.findByRole('menuitem', { name: /第一次尝试/ }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/c/${conversation.id}`))
    await waitFor(() => expect(composer()).toHaveTextContent('修改意见换成户外场景上一版视频'))
    expect(within(composer()).getByText('户外改版_V1.mp4')).toBeVisible()
    expect(composer()).not.toHaveTextContent('原始创作要求')
    await waitFor(() => expect(router.state.location.search).toEqual({}))

    await router.navigate({ search: { task: task.id }, to: '/tasks' })
    await startFromPanel(user)
    await user.click(await screen.findByRole('menuitem', { name: '新开对话' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    await waitFor(() =>
      expect(composer()).toHaveTextContent(
        '修改意见换成户外场景上一版视频户外改版_V1.mp4原始创作要求展示鞋面质感',
      ),
    )
    expect(conversationWrites(sent)).toEqual([])
  })

  it('对话页带上已不是待修改的单时不填，只清掉参数', async () => {
    loginAs(mockAuthUser)
    const task = addMockTask('进行中的单', { description: '展示鞋面质感' })
    const conversation = addMockConversation('已有对话')
    const sent = recordRequests()
    const { router } = await renderAt(`/c/${conversation.id}?task=${task.id}`)
    await waitFor(() => expect(router.state.location.search).toEqual({}))
    await waitFor(() =>
      expect(sent.some((each) => each.path === `/api/tasks/${task.id}`)).toBe(true),
    )
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(composer()).not.toHaveTextContent(/创作|修改意见|鞋面/)
    expect(conversationWrites(sent)).toEqual([])
  })
})
